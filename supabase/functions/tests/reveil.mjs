/* =========================================================
   BIZZOO — le banc du réveil du suivi de position (4.11.0)

   CE QU'ON DÉFEND ICI.
     1. La base dit qui réveiller, avec la clé de SERVICE ; rien ne vient
        de l'appel.
     2. Le message est SILENCIEUX : des données seules (« reveil_suivi »),
        priorité haute, cinq minutes de vie. Rien ne s'affiche.
     3. Personne à réveiller : Firebase n'est pas appelé.
     4. Un téléphone qui n'existe plus est oublié.
     5. Sans Firebase, ou base injoignable : c'est dit, rien ne part.

   Firebase et la base sont des DOUBLURES : aucun appel ne sort.
   Usage :  tools/eprouver-reveil.sh
   ========================================================= */
import { generateKeyPairSync } from "node:crypto";

const dire = console.log.bind(console);
const rouge = (s) => "\x1b[31m" + s + "\x1b[0m";
const vert = (s) => "\x1b[32m" + s + "\x1b[0m";
const gris = (s) => "\x1b[90m" + s + "\x1b[0m";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const COMPTE = {
  type: "service_account",
  project_id: "bizzoo-essai",
  client_email: "notifications@bizzoo-essai.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  token_uri: "https://oauth2.googleapis.com/token",
};
const SECRETS = {
  SUPABASE_URL: "https://base.essai",
  SUPABASE_SERVICE_ROLE_KEY: "cle-de-service-qui-ne-sort-jamais",
  FIREBASE_COMPTE_SERVICE: JSON.stringify(COMPTE),
};
const portes = [];
globalThis.Deno = { env: { get: (n) => SECRETS[n] }, serve: (h) => portes.push(h) };
const journal = [];
for (const voie of ["log", "error", "warn"]) console[voie] = (...a) => journal.push(a.map(String).join(" "));

const monde = {};
const reponse = (corps, statut = 200) => new Response(
  typeof corps === "string" ? corps : JSON.stringify(corps),
  { status: statut, headers: { "Content-Type": "application/json" } });

globalThis.fetch = async (url, o = {}) => {
  const a = String(url);
  if (a === SECRETS.SUPABASE_URL + "/rest/v1/rpc/suivis_a_reveiller") {
    monde.reveils.push({ cle: o.headers.Authorization, corps: JSON.parse(o.body) });
    return monde.a_reveiller();
  }
  if (a === SECRETS.SUPABASE_URL + "/rest/v1/rpc/jeton_push_mort") {
    monde.morts.push({ cle: o.headers.Authorization, corps: JSON.parse(o.body) });
    return reponse("", 204);
  }
  if (a === COMPTE.token_uri) {
    monde.google.push(1);
    return reponse({ access_token: "acces-google", expires_in: 3599 });
  }
  if (a === "https://fcm.googleapis.com/v1/projects/bizzoo-essai/messages:send") {
    const corps = JSON.parse(o.body);
    monde.fcm.push({ jeton: o.headers.Authorization, corps });
    return monde.fcm_reponse(corps.message.token);
  }
  throw new Error("adresse inattendue : " + a);
};

function decor(r = {}) {
  monde.reveils = []; monde.morts = []; monde.google = []; monde.fcm = [];
  monde.a_reveiller = r.a_reveiller ?? (() => reponse([]));
  monde.fcm_reponse = r.fcm ?? (() => reponse({ name: "projects/bizzoo-essai/messages/7" }));
  journal.length = 0;
}

let echecs = 0;
const verifie = (v, q) => { if (v) dire("  " + gris("ok") + "    " + q); else { echecs++; dire("  " + rouge("ÉCHEC") + " " + q); } };
const titre = (q) => { dire(""); dire("== " + q); };

await import("../reveiller-suivi/index.ts");
const porte = portes.pop();
async function appeler(corps, methode = "POST") {
  const r = await porte(new Request("https://fonction.essai/reveiller-suivi", {
    method: methode, body: methode === "POST" ? JSON.stringify(corps) : undefined }));
  return { statut: r.status, d: await r.json().catch(() => null) };
}
let r;

titre("1. La base dit qui réveiller ; le message est silencieux");
decor({ a_reveiller: () => reponse(["jeton-livreur-muet-aaaaaaaa", "jeton-livreur-muet-bbbbbbbb"]) });
r = await appeler({ livreur: "n'importe qui", jetons: ["jeton-pirate"] });
verifie(r.statut === 200 && r.d.reveilles === 2 && r.d.sur === 2, "deux téléphones réveillés");
verifie(monde.reveils.length === 1 && monde.reveils[0].cle === "Bearer " + SECRETS.SUPABASE_SERVICE_ROLE_KEY
  && Object.keys(monde.reveils[0].corps).length === 0,
  "la base dit qui réveiller, avec la clé de service ; rien ne vient de l'appel");
verifie(monde.fcm.every((f) => f.corps.message.token !== "jeton-pirate"), "un téléphone nommé dans l'appel n'est pas réveillé");
const mr = (monde.fcm[0] || {}).corps?.message || {};
verifie(monde.fcm.length === 2 && mr.token === "jeton-livreur-muet-aaaaaaaa" && mr.data && mr.data.type === "reveil_suivi"
  && Object.keys(mr.data).length === 1 && !mr.notification, "un message de données seul : rien ne s'affiche sur le téléphone");
verifie(mr.android && mr.android.priority === "HIGH" && mr.android.ttl === "300s",
  "prioritaire (Android le laisse relancer le suivi), cinq minutes de vie");

titre("2. Personne à réveiller");
decor({ a_reveiller: () => reponse([]) });
r = await appeler({});
verifie(r.statut === 200 && r.d.reveilles === 0 && !monde.fcm.length && !monde.google.length, "Firebase n'est même pas appelé");
r = await appeler(null, "GET");
verifie(r.statut === 405 && monde.reveils.length === 1, "une autre méthode que POST : refusée, la base n'est pas demandée");

titre("3. Un téléphone qui n'existe plus est oublié");
decor({ a_reveiller: () => reponse(["jeton-livreur-parti-cccccccc", "jeton-livreur-muet-aaaaaaaa"]),
  fcm: (jeton) => jeton === "jeton-livreur-parti-cccccccc"
    ? reponse({ error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND",
        details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }] } }, 404)
    : reponse({ name: "projects/bizzoo-essai/messages/8" }) });
r = await appeler({});
verifie(r.d.reveilles === 1 && r.d.sur === 2 && monde.morts.length === 1
  && monde.morts[0].corps.jeton === "jeton-livreur-parti-cccccccc", "l'un est oublié en base, l'autre est réveillé");
decor({ a_reveiller: () => reponse(["jeton-x-dddddddddddddddd"]), fcm: () => reponse({ error: { code: 500, message: "Internal error" } }, 500) });
r = await appeler({});
verifie(r.d.reveilles === 0 && !monde.morts.length, "une panne de Firebase n'efface aucun téléphone");

titre("4. Sans Firebase, ou base injoignable");
const garde = SECRETS.FIREBASE_COMPTE_SERVICE;
SECRETS.FIREBASE_COMPTE_SERVICE = "";
decor({ a_reveiller: () => reponse(["jeton-x-dddddddddddddddd"]) });
r = await appeler({});
verifie(r.statut === 500 && /Firebase/.test(r.d.message) && !monde.fcm.length, "sans compte de service : rien ne part, et c'est dit");
SECRETS.FIREBASE_COMPTE_SERVICE = garde;
decor({ a_reveiller: () => reponse({ message: "panne" }, 500) });
r = await appeler({});
verifie(r.statut === 502 && !monde.fcm.length, "base injoignable : rien ne part");
verifie(!journal.some((l) => l.includes(SECRETS.SUPABASE_SERVICE_ROLE_KEY)), "la clé de service n'apparaît dans aucun journal");

dire("");
if (echecs) { dire(rouge(echecs + " constat(s) en échec ✘")); process.exit(1); }
dire(vert("Le réveil du suivi ne part que vers ceux que la base désigne, en silence ✔"));
