/* =========================================================
   BIZZOO — le banc de « Me prévenir » : le retour en stock (4.15.0)

   CE QU'ON DÉFEND ICI.
     1. La base dit qui prévenir, avec la clé de SERVICE ; rien ne vient
        de l'appel.
     2. Navigateur : Web Push chiffré ; Android : Firebase, sur le canal
        du client ; le toucher ouvre le produit.
     3. Un appareil mort est oublié ; un raté repart, sans bloquer les autres.
     4. Service pas réglé, base injoignable : rien n'est perdu, c'est dit.

   Firebase, les navigateurs et la base sont des DOUBLURES.
   Usage :  tools/eprouver-prevenir-visiteurs.sh
   ========================================================= */
import { generateKeyPairSync, webcrypto } from "node:crypto";

const dire = console.log.bind(console);
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; dire((v ? "  ok     " : "  ÉCHEC  ") + q); };
const b64 = (o) => Buffer.from(o).toString("base64url");

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const COMPTE = { type: "service_account", project_id: "bizzoo-essai", client_email: "n@bizzoo-essai.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }), token_uri: "https://oauth2.googleapis.com/token" };
const vapid = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const nav = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const P256DH = b64(await webcrypto.subtle.exportKey("raw", nav.publicKey));
const REGLES = {
  SUPABASE_URL: "https://base.essai", SUPABASE_SERVICE_ROLE_KEY: "cle-de-service",
  FIREBASE_COMPTE_SERVICE: JSON.stringify(COMPTE),
  VAPID_PUBLIQUE: b64(await webcrypto.subtle.exportKey("raw", vapid.publicKey)),
  VAPID_PRIVEE: (await webcrypto.subtle.exportKey("jwk", vapid.privateKey)).d,
  VAPID_SUJET: "mailto:essai@exemple.bj",
};
let secrets = { ...REGLES };
let porte;
globalThis.Deno = { env: { get: (n) => secrets[n] }, serve: (h) => { porte = h; } };
for (const voie of ["log", "error", "warn"]) console[voie] = () => {};

const monde = {};
const reponse = (c, s = 200) => new Response(s === 204 ? null : JSON.stringify(c), { status: s });
globalThis.fetch = async (url, o = {}) => {
  const a = String(url);
  if (a.startsWith("https://base.essai/rest/v1/rpc/")) {
    const nom = a.split("/").pop();
    monde.base.push({ nom, corps: JSON.parse(o.body), cle: o.headers.Authorization });
    if (nom === "retours_a_envoyer") return monde.enPanne ? reponse({}, 500) : reponse(monde.retours);
    return reponse(null, 204);
  }
  if (a === COMPTE.token_uri) return reponse({ access_token: "acces", expires_in: 3599 });
  if (a.startsWith("https://fcm.googleapis.com/v1/")) {
    const m = JSON.parse(o.body).message; monde.fcm.push(m);
    return m.token.includes("mort")
      ? reponse({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }, 404)
      : reponse({ name: "ok" });
  }
  if (a.startsWith("https://fcm.googleapis.com/fcm/send/")) {
    monde.web.push({ a, o });
    return new Response(null, { status: a.endsWith("mort") ? 410 : a.endsWith("panne") ? 503 : 201 });
  }
  throw new Error("adresse inattendue : " + a);
};
await import("../prevenir-visiteurs/index.ts");
const R = (id, canal, adresse, plus = {}) => ({ id, canal, adresse, produit_id: "prod/é1", nom: "Clavier",
  p256dh: canal === "web" ? P256DH : "", auth: canal === "web" ? b64(new Uint8Array(16)) : "", langue: "fr", ...plus });
async function jouer(retours, o = {}) {
  Object.assign(monde, { base: [], fcm: [], web: [], retours, enPanne: !!o.enPanne });
  secrets = { ...REGLES, ...(o.secrets || {}) };
  const r = await porte(new Request("https://x/", { method: o.methode || "POST",
    body: o.methode === "GET" ? undefined : JSON.stringify({ produit: "forge", adresse: "https://pirate.bj" }) }));
  return { statut: r.status, corps: await r.json() };
}
const appel = (nom) => monde.base.filter((x) => x.nom === nom);
const WEB = "https://fcm.googleapis.com/fcm/send/";

let r = await jouer([], { methode: "GET" });
ok(r.statut === 405, "GET est refusé");
r = await jouer([]);
ok(r.corps.envoyees === 0 && !monde.fcm.length && !monde.web.length, "personne à prévenir : rien ne part");
ok(appel("retours_a_envoyer")[0].cle === "Bearer cle-de-service" && JSON.stringify(appel("retours_a_envoyer")[0].corps) === "{}",
  "la base est interrogée avec la clé de service, et rien de l'appel ne lui parvient");
r = await jouer([R(1, "web", WEB + "a"), R(2, "android", "jeton-b"), R(3, "android", "jeton-c", { langue: "en" })]);
ok(r.corps.envoyees === 3 && r.corps.rates === 0, "navigateur et téléphones : trois envois");
ok(monde.web[0].o.headers["Content-Encoding"] === "aes128gcm" && !Buffer.from(monde.web[0].o.body).includes("Clavier"), "Web Push : chiffré");
const m = monde.fcm.find((x) => x.token === "jeton-b").data;
ok(m.type === "notification" && m.canal === "client" && m.titre === "De retour en stock" &&
   m.corps === "Clavier est de nouveau disponible sur BIZZOO.", "Android : une notification de client, avec le nom du produit");
ok(m.lien === "#/produit/prod%2F%C3%A91", "le toucher ouvre le produit");
ok(monde.fcm.find((x) => x.token === "jeton-c").data.titre === "Back in stock", "en anglais pour qui l'a choisi");
r = await jouer([R(1, "web", WEB + "mort"), R(2, "web", WEB + "panne"), R(3, "android", "jeton-mort"), R(4, "web", WEB + "bon")]);
ok(r.corps.envoyees === 1, "un échec ne bloque pas les autres");
ok(appel("visiteur_mort").map((x) => x.corps.l_adresse).sort().join() === [WEB + "mort", "jeton-mort"].sort().join(), "les appareils disparus sont oubliés");
ok(JSON.stringify(appel("retours_rates").map((x) => x.corps.les_ids)) === "[[2]]", "le raté repartira, lui seul");
r = await jouer([R(1, "web", WEB + "a"), R(2, "android", "jeton-b")], { secrets: { VAPID_PRIVEE: "", FIREBASE_COMPTE_SERVICE: "" } });
ok(r.corps.envoyees === 0 && appel("retours_rates")[0].corps.les_ids.length === 2, "rien de réglé : aucune demande perdue");
r = await jouer([], { enPanne: true });
ok(r.statut === 502, "base injoignable : c'est dit");
dire(echecs ? "\n" + echecs + " échec(s)" : "\nTout passe.");
process.exit(echecs ? 1 : 0);
