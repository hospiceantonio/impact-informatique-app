/* =========================================================
   BIZZOO — réveiller le suivi de position qui s'est tu (4.11.0)

   Android arrête le service de position d'un livreur (application
   balayée, économie de batterie) : il reste « disponible », mais plus
   aucune position n'arrive. Toutes les deux minutes, la base appelle
   cette fonction (« reveiller_suivis », pg_cron). Elle demande à la
   base, avec la clé de SERVICE, quels téléphones réveiller
   (« suivis_a_reveiller » : au plus une fois toutes les 8 minutes par
   livreur), et leur envoie un message Firebase SILENCIEUX — des données
   seules, priorité haute. BIZZOO Admin le reçoit, relance son service
   de position, et n'affiche rien.

   RIEN NE VIENT DE L'APPEL : ni un livreur, ni un téléphone. Appeler
   cette adresse à la main ne fait que demander à la base ce qu'elle
   aurait demandé d'elle-même — et elle ne répond pas deux fois de suite.

   À part de « envoyer-push », exprès : une panne ici ne doit jamais
   toucher aux notifications des courses et des commandes.

     supabase functions deploy reveiller-suivi --no-verify-jwt
   Secrets : FIREBASE_COMPTE_SERVICE (le même que « envoyer-push »).
   ========================================================= */

import { envoyerAuJeton, jetonAcces, lireCompte } from "../_partage/fcm.ts";

const BASE = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const json = (corps: unknown, statut = 200) =>
  new Response(JSON.stringify(corps), { status: statut, headers: { "Content-Type": "application/json" } });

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

Deno.serve(async (requete) => {
  if (requete.method !== "POST") return json({ ok: false, message: "Méthode non permise" }, 405);
  if (!BASE || !SERVICE) return json({ ok: false, message: "Fonction mal réglée." }, 500);

  /* 1. LA BASE DIT QUI RÉVEILLER — et le note, pour ne pas le redire. */
  let jetons: string[];
  try {
    const r = await base("suivis_a_reveiller", {});
    jetons = Array.isArray(r) ? r.filter((j) => typeof j === "string" && j) as string[] : [];
  } catch (e) {
    console.error("reveiller-suivi : " + String(e));
    return json({ ok: false, message: "Base injoignable." }, 502);
  }
  if (!jetons.length) return json({ ok: true, reveilles: 0, sur: 0 });

  /* 2. FIREBASE. */
  const compte = lireCompte();
  const acces = compte ? await jetonAcces(compte) : null;
  if (!compte || !acces || !acces.ok) {
    console.error("reveiller-suivi : Firebase n'est pas réglé, ou refuse l'accès");
    return json({ ok: false, message: "Firebase indisponible." }, 500);
  }
  let reveilles = 0;
  for (const jeton of jetons) {
    /* Cinq minutes de vie : un réveil qui arrive plus tard ne sert à
       rien, le suivant est déjà parti. */
    const envoi = await envoyerAuJeton(compte, acces.jeton, jeton, { type: "reveil_suivi" }, 300);
    if (envoi.ok) { reveilles++; continue; }
    /* 3. UN TÉLÉPHONE QUI N'EXISTE PLUS : on l'oublie. */
    if (envoi.mort) {
      try { await base("jeton_push_mort", { jeton }); } catch (_) { /* il repartira à la prochaine */ }
    }
  }
  return json({ ok: true, reveilles, sur: jetons.length });
});
