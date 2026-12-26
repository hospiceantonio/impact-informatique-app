/* =========================================================
   BIZZOO — rembourser les clients d'un lot par FeexPay (4.18.3)

   Même envoi que « rh-reversement » (le « payout » de l'API V2), et les
   mêmes règles, qui ne se discutent pas :

   - LE DROIT se vérifie dans la base, avec le jeton du
     superadministrateur (remb_preparer). UN client par appel.
   - LE MONTANT ET LE NUMÉRO viennent de la base, jamais de la requête.
   - « PAYÉ » NE S'ÉCRIT QUE SUR LA PAROLE DE FEEXPAY, montant compris.
   - UN DÉLAI DÉPASSÉ OU UNE PANNE N'EST PAS UN ÉCHEC : « incertain »,
     qui ne repart pas tout seul. On paierait deux fois.
   - UN REFUS (4xx) EST SÛR : rien n'est parti, on peut réessayer.
   - LE JETON fp_ ne sort ni vers l'écran, ni dans le journal.

   Secrets (déjà posés) : FEEXPAY_TOKEN, FEEXPAY_SHOP.
   Déploiement : supabase functions deploy rembourser-lot --no-verify-jwt
   (pg_cron n'a pas de jeton ; l'envoi, lui, exige celui du
   superadministrateur, que la base vérifie.)

   FeexPay peut n'accepter les envois que depuis des adresses IP
   déclarées ; les fonctions de Supabase n'en ont pas de fixe.
   ========================================================= */

const JETON = Deno.env.get("FEEXPAY_TOKEN") ?? "";
const BOUTIQUE = Deno.env.get("FEEXPAY_SHOP") ?? "";
const BASE = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

/* Les adresses de leur documentation V2, section « Payout (Retrait) ».
   MTN et Moov passent par la même adresse, le réseau en champ ; Celtiis
   a la sienne. Le statut se lit sur une troisième. */
const FEEX = "https://api-v2.feexpay.me/api/payouts";
const ENVOI: Record<string, { url: string; network: string }> = {
  mtn: { url: FEEX + "/public/transfer/global", network: "MTN" },
  moov: { url: FEEX + "/public/transfer/global", network: "MOOV" },
  celtiis: { url: FEEX + "/public/celtiis_bj", network: "CELTIIS BJ" },
};
const STATUT = FEEX + "/status/public/";
const DELAI_MS = 30000;

import { sousOrigine } from "../_partage/origines.ts";

const CORS = {
  // (4.9.0) L'origine est posée appel par appel (_partage/origines.ts) :
  // la page de BIZZOO reçoit la sienne, une autre est refusée.
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const repondre = (corps: Record<string, unknown>, statut = 200) =>
  new Response(JSON.stringify(corps), { status: statut, headers: { ...CORS, "Content-Type": "application/json" } });

/** Un appel à la base, avec le jeton de l'appelant ou les droits du service. */
async function rpc(nom: string, parametres: Record<string, unknown>, jeton?: string): Promise<unknown> {
  const r = await fetch(BASE + "/rest/v1/rpc/" + nom, {
    method: "POST",
    headers: {
      apikey: jeton ? ANON : SERVICE,
      Authorization: "Bearer " + (jeton ?? SERVICE),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(parametres),
  });
  const texte = await r.text();
  if (!r.ok) {
    let message = texte.slice(0, 300);
    try { message = JSON.parse(texte).message || message; } catch (_) { /* texte brut */ }
    throw new Error(message);
  }
  try { return JSON.parse(texte); } catch (_) { return null; }
}

const noter = (envoi: string, issue: string, reference: string, trace: Record<string, unknown>, message = "") =>
  rpc("remb_resultat", { envoi, issue, reference, message, trace });

function champ(objet: Record<string, unknown>, noms: string[]): string {
  for (const nom of noms) {
    const v = objet[nom];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return "";
}

/** Lettres, chiffres, espaces : ce que leurs passerelles acceptent. */
function sansFioriture(texte: string): string {
  return texte.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9 ]/g, "").replace(/\s+/g, " ").trim();
}

/* =========================================================
   Constater chez FeexPay
   ========================================================= */
async function verifier(item: { id: string; reference: string; montant: number }): Promise<string> {
  let r: Response;
  try {
    r = await fetch(STATUT + encodeURIComponent(item.reference), { headers: { Authorization: "Bearer " + JETON } });
  } catch (_) {
    return "injoignable";
  }
  const texte = await r.text().catch(() => "");
  console.log("rembourser-lot ← statut", r.status, item.reference, texte.slice(0, 300));
  if (!r.ok) return "illisible";
  let d: Record<string, unknown> = {};
  try { d = JSON.parse(texte); } catch (_) { return "illisible"; }
  const etat = champ(d, ["status", "state"]).toUpperCase();
  const trace = { verification: r.status, status: etat, amount: d["amount"] ?? null, reason: d["reason"] ?? null };
  if (etat === "SUCCESSFUL" || etat === "SUCCESS") {
    /* Le montant de LEUR réponse doit être celui du retrait : un succès
       sans montant, ou d'un autre montant, ne s'écrit pas « payé ». */
    const montant = Math.round(Number(champ(d, ["amount", "montant"])));
    if (!montant || montant !== Number(item.montant)) return "montant à confirmer";
    await noter(item.id, "paye", "", trace);
    return "paye";
  }
  if (etat === "FAILED") {
    await noter(item.id, "echoue", "", trace, champ(d, ["reason", "message"]) || "FeexPay répond : échoué");
    return "echoue";
  }
  return "en cours";
}

async function enCours(): Promise<{ id: string; reference: string; montant: number }[]> {
  return (await rpc("remb_a_verifier", {}) as { id: string; reference: string; montant: number }[]) || [];
}

/* =========================================================
   Envoyer à UN client
   ========================================================= */
async function envoyer(envoi: string, jeton: string): Promise<Response> {
  if (!JETON || !BOUTIQUE) return repondre({ erreur: "FeexPay n'est pas configuré." }, 503);
  let prep: Record<string, unknown>;
  try {
    prep = await rpc("remb_preparer", { envoi }, jeton) as Record<string, unknown>;
  } catch (err) {
    return repondre({ erreur: (err as Error).message }, 403);
  }
  const cible = ENVOI[String(prep.reseau || "")];
  if (!cible) {
    await noter(envoi, "a_envoyer", "", { reseau: prep.reseau });
    return repondre({ erreur: "Réseau inconnu." }, 400);
  }
  const corps = {
    shop: BOUTIQUE,
    amount: Number(prep.montant),
    phoneNumber: "229" + String(prep.telephone),
    network: cible.network,
    // 30 caractères au plus, sans caractère spécial.
    motif: ("Remboursement " + sansFioriture(String(prep.numero))).slice(0, 30),
    callback_info: "remb-" + envoi,
  };
  console.log("rembourser-lot → envoi", cible.url, JSON.stringify(corps));

  const minuterie = new AbortController();
  const arret = setTimeout(() => minuterie.abort(), DELAI_MS);
  let r: Response;
  let texte = "";
  try {
    r = await fetch(cible.url, {
      method: "POST",
      headers: { Authorization: "Bearer " + JETON, "Content-Type": "application/json" },
      body: JSON.stringify(corps),
      signal: minuterie.signal,
    });
    texte = await r.text();
  } catch (err) {
    /* On ne sait pas si FeexPay l'a reçu : surtout pas « échoué ». */
    clearTimeout(arret);
    const message = "FeexPay n'a pas répondu à temps : regardez leur tableau de bord avant de trancher.";
    await noter(envoi, "incertain", "", { envoi: corps, erreur: String((err as Error).message || err) }, message);
    return repondre({ statut: "incertain", message });
  }
  clearTimeout(arret);
  console.log("rembourser-lot ← envoi", r.status, texte.slice(0, 500));
  let d: Record<string, unknown> = {};
  try { d = JSON.parse(texte) || {}; } catch (_) { /* réponse non JSON */ }
  const trace = { envoi: corps, statut: r.status, reponse: texte.slice(0, 500) };

  if (r.status === 429) {
    await noter(envoi, "a_envoyer", "", trace);
    return repondre({ erreur: "FeexPay reçoit trop de demandes : réessayez dans une minute. Rien n'est parti pour ce client." }, 429);
  }
  if (champ(d, ["code"]) === "PAYOUTS_DISABLED") {
    /* (4.18.4) Un 503, mais sans doute possible : FeexPay a fermé ses
       envois, rien n'est parti. Le client reste à rembourser. */
    const message = "FeexPay a désactivé les envois d'argent pour le moment. Rien n'est parti : demandez-leur de les réactiver, puis réessayez.";
    await noter(envoi, "a_envoyer", "", trace, message);
    return repondre({ erreur: message }, 503);
  }
  const reference = champ(d, ["reference", "transref"]).replace(/[^A-Za-z0-9_-]/g, "");
  if (r.status >= 400 && r.status < 500 && r.status !== 408) {
    const message = "Refusé par FeexPay : " + (champ(d, ["message", "error", "detail"]) || "sans explication");
    await noter(envoi, "echoue", "", trace, message);
    return repondre({ statut: "echoue", message });
  }
  if (!r.ok || !reference) {
    /* Une panne chez eux, ou une réponse sans référence : on ne sait pas. */
    const message = "La réponse de FeexPay ne dit pas si l'argent est parti : regardez leur tableau de bord.";
    await noter(envoi, "incertain", reference, trace, message);
    return repondre({ statut: "incertain", message });
  }
  await noter(envoi, "envoye", reference, trace);
  const issue = await verifier({ id: envoi, reference, montant: Number(prep.montant) }).catch(() => "en cours");
  return repondre({ statut: issue === "paye" || issue === "echoue" ? issue : "envoye", reference });
}

Deno.serve(sousOrigine(async (requete: Request): Promise<Response> => {
  if (requete.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (requete.method !== "POST") return repondre({ erreur: "POST seulement" }, 405);
  if (!BASE || !SERVICE) return repondre({ erreur: "fonction mal configurée" }, 500);
  let corps: Record<string, unknown> = {};
  try { corps = await requete.json(); } catch (_) { /* corps vide */ }
  const action = String(corps.action || "");
  try {
    if (action === "envoyer") {
      const jeton = (requete.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (!jeton || jeton === ANON) return repondre({ erreur: "Connectez-vous." }, 401);
      return await envoyer(String(corps.envoi || ""), jeton);
    }
    if (action === "verifier_tout") {
      if (!JETON) return repondre({ erreur: "FeexPay n'est pas configuré" }, 503);
      const liste = await enCours();
      const issues: Record<string, string> = {};
      // Dix à la fois : un lot entier tient dans le temps d'une fonction.
      for (let i = 0; i < liste.length; i += 10) {
        await Promise.all(liste.slice(i, i + 10).map(async (x) => {
          issues[x.id] = await verifier(x).catch(() => "illisible");
        }));
      }
      return repondre({ ok: true, vus: Object.keys(issues).length });
    }
    return repondre({ erreur: "action inconnue" }, 400);
  } catch (err) {
    console.error("rembourser-lot", err);
    return repondre({ erreur: String((err as Error).message || err) }, 500);
  }
}));
