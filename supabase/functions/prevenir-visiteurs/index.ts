/* =========================================================
   BIZZOO — « Le produit que vous attendiez est revenu » (4.15.0)

   Un visiteur, même SANS COMPTE, a touché « Me prévenir » sur un produit
   épuisé. Toutes les cinq minutes en journée, la base regarde si un
   produit attendu est revenu (« prevenir_retours », pg_cron) et, s'il y
   en a un, appelle cette fonction. Elle demande à la base, avec la clé de
   SERVICE, qui prévenir (« retours_a_envoyer » : marqué au passage, donc
   jamais deux fois), et envoie :
     - à un navigateur, par Web Push ;
     - à un téléphone Android, par Firebase.

   RIEN NE VIENT DE L'APPEL : ni un produit, ni un appareil, ni un texte.
   Appeler cette adresse à la main ne fait que demander à la base ce
   qu'elle aurait demandé d'elle-même. La nuit (20 h – 8 h), elle ne rend
   rien.

   À part de « envoyer-push », exprès : une panne ici ne doit jamais
   toucher aux notifications des courses et des commandes.

     supabase functions deploy prevenir-visiteurs --no-verify-jwt
   Secrets : ceux de « envoyer-push » (FIREBASE_COMPTE_SERVICE,
   VAPID_PUBLIQUE, VAPID_PRIVEE, VAPID_SUJET).
   ========================================================= */

import { envoyerAuJeton, jetonAcces, lireCompte } from "../_partage/fcm.ts";
import { envoyerWebPush, lireClesVapid } from "../_partage/webpush.ts";

const BASE = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

/** Une journée : un téléphone éteint l'apprend en se rallumant. */
const VIE = 24 * 3600;
const ENSEMBLE = 10;

const json = (corps: unknown, statut = 200) =>
  new Response(JSON.stringify(corps), { status: statut, headers: { "Content-Type": "application/json" } });

type Retour = {
  id: number; produit_id: string; nom: string; canal: string; adresse: string;
  p256dh: string; auth: string; langue: string;
};
type Envoi = { ok: boolean; mort?: boolean; message?: string };

async function base(fonction: string, corps: unknown): Promise<unknown> {
  const r = await fetch(BASE + "/rest/v1/rpc/" + fonction, {
    method: "POST",
    headers: { "apikey": SERVICE, "Authorization": "Bearer " + SERVICE, "Content-Type": "application/json" },
    body: JSON.stringify(corps),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(fonction + " : HTTP " + r.status);
  return await r.json().catch(() => null);
}

const textes = (r: Retour) => r.langue === "en"
  ? { titre: "Back in stock", corps: r.nom + " is available again on BIZZOO." }
  : { titre: "De retour en stock", corps: r.nom + " est de nouveau disponible sur BIZZOO." };

Deno.serve(async (requete) => {
  if (requete.method !== "POST") return json({ ok: false, message: "Méthode non permise" }, 405);
  if (!BASE || !SERVICE) return json({ ok: false, message: "Fonction mal réglée." }, 500);

  /* 1. LA BASE DIT QUI PRÉVENIR — et le note, pour ne pas le redire. */
  let retours: Retour[];
  try {
    const r = await base("retours_a_envoyer", {});
    retours = Array.isArray(r) ? r.filter((x) => x && x.id && x.adresse && x.produit_id) as Retour[] : [];
  } catch (e) {
    console.error("prevenir-visiteurs : " + String(e));
    return json({ ok: false, message: "Base injoignable." }, 502);
  }
  if (!retours.length) return json({ ok: true, envoyees: 0, sur: 0 });

  /* 2. CE QU'IL FAUT POUR ENVOYER. Un service pas réglé ne perd pas les
     demandes : elles repartent au passage suivant. */
  const cles = lireClesVapid();
  let compte = retours.some((r) => r.canal === "android") ? lireCompte() : null;
  let acces = "";
  if (compte) {
    const a = await jetonAcces(compte);
    if (a.ok) acces = a.jeton; else compte = null;
  }

  const envoyer = async (r: Retour): Promise<Envoi> => {
    const { titre, corps } = textes(r);
    const lien = "#/produit/" + encodeURIComponent(r.produit_id);
    const id = "retour-" + r.produit_id;
    if (r.canal === "android") {
      if (!compte) return { ok: false, message: "Firebase indisponible" };
      return await envoyerAuJeton(compte, acces, r.adresse, {
        type: "notification", genre: "retour_stock", canal: "client", id, titre, corps, lien, commande: "",
      }, VIE);
    }
    if (!cles) return { ok: false, message: "Web Push n'est pas réglé" };
    return await envoyerWebPush(cles, { endpoint: r.adresse, p256dh: r.p256dh, auth: r.auth },
      { id, type: "retour_stock", titre, corps, lien, commande: "" }, VIE);
  };

  let envoyees = 0;
  const rates: number[] = [];
  const messages = new Set<string>();
  for (let i = 0; i < retours.length; i += ENSEMBLE) {
    await Promise.all(retours.slice(i, i + ENSEMBLE).map(async (r) => {
      let envoi: Envoi;
      try { envoi = await envoyer(r); } catch (e) { envoi = { ok: false, message: String(e) }; }
      if (envoi.ok) { envoyees++; return; }
      /* 3. UN APPAREIL QUI N'EXISTE PLUS : oublié. Le reste repartira. */
      if (envoi.mort) {
        try { await base("visiteur_mort", { l_adresse: r.adresse }); } catch (_) { /* à la prochaine */ }
        return;
      }
      rates.push(r.id);
      if (envoi.message) messages.add(envoi.message);
    }));
  }
  if (rates.length) {
    console.error("prevenir-visiteurs : " + rates.length + " raté(s) — " + [...messages].join(" | "));
    try { await base("retours_rates", { les_ids: rates }); } catch (_) { /* perdus : rien de plus à faire */ }
  }
  return json({ ok: true, envoyees, sur: retours.length, rates: rates.length });
});
