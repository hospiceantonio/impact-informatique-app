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
    if (nom === "relances_a_envoyer") return monde.sansRappels ? reponse({}, 404) : reponse(monde.rappels);
    if (nom === "campagnes_a_envoyer") return monde.sansCampagnes ? reponse({}, 404) : reponse(monde.campagnes);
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
  Object.assign(monde, { base: [], fcm: [], web: [], retours, enPanne: !!o.enPanne,
    rappels: o.rappels || [], sansRappels: !!o.sansRappels,
    campagnes: o.campagnes || [], sansCampagnes: !!o.sansCampagnes });
  secrets = { ...REGLES, ...(o.secrets || {}) };
  const r = await porte(new Request("https://x/", { method: o.methode || "POST",
    body: o.methode === "GET" ? undefined : JSON.stringify({ produit: "forge", adresse: "https://pirate.bj" }) }));
  return { statut: r.status, corps: await r.json() };
}
/* Le lien, sans le numéro de suivi ; et ce numéro. */
const page = (l) => l.split("?n=")[0];
const numero = (l) => l.split("?n=")[1] || "";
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
ok(page(m.lien) === "#/produit/prod%2F%C3%A91", "le toucher ouvre le produit");
ok(monde.fcm.find((x) => x.token === "jeton-c").data.titre === "Back in stock", "en anglais pour qui l'a choisi");
r = await jouer([R(1, "web", WEB + "mort"), R(2, "web", WEB + "panne"), R(3, "android", "jeton-mort"), R(4, "web", WEB + "bon")]);
ok(r.corps.envoyees === 1, "un échec ne bloque pas les autres");
ok(appel("visiteur_mort").map((x) => x.corps.l_adresse).sort().join() === [WEB + "mort", "jeton-mort"].sort().join(), "les appareils disparus sont oubliés");
ok(JSON.stringify(appel("retours_rates").map((x) => x.corps.les_ids)) === "[[2]]", "le raté repartira, lui seul");
r = await jouer([R(1, "web", WEB + "a"), R(2, "android", "jeton-b")], { secrets: { VAPID_PRIVEE: "", FIREBASE_COMPTE_SERVICE: "" } });
ok(r.corps.envoyees === 0 && appel("retours_rates")[0].corps.les_ids.length === 2, "rien de réglé : aucune demande perdue");
r = await jouer([], { enPanne: true });
ok(r.statut === 502, "base injoignable : c'est dit");

/* ---------- Les rappels (4.16.0) ---------- */
const G = (id, genre, plus) => R(id, "android", "jeton-" + id, { genre, devise: "FCFA", ...plus });
r = await jouer([R(1, "android", "jeton-retour")], { rappels: [
  G(11, "panier", { combien: 3, quoi: "0" }), G(12, "panier", { combien: 1, quoi: "1" }),
  G(13, "baisse", { prix: 1250000, prix_avant: 1500000 }), G(14, "recherche", { quoi: "ecran gamer" }),
  G(15, "baisse", { prix: 900, prix_avant: 1000, langue: "en" })] });
const lu = (j) => monde.fcm.find((x) => x.token === j).data;
ok(r.corps.envoyees === 6, "retours en stock et rappels partent ensemble");
ok(lu("jeton-11").corps === "Clavier et 2 autres articles sont toujours disponibles." && page(lu("jeton-11").lien) === "#/panier", "panier oublié : ce qu'il contient, et le toucher l'ouvre");
ok(lu("jeton-12").corps === "Clavier est toujours disponible. C'est notre dernier rappel.", "le second dit que c'est le dernier");
ok(lu("jeton-13").corps === "Clavier : 1 250 000 FCFA au lieu de 1 500 000 FCFA." && page(lu("jeton-13").lien) === "#/produit/prod%2F%C3%A91", "baisse : les deux prix");
ok(lu("jeton-14").corps === "Vous cherchiez « ecran gamer » : Clavier est disponible.", "recherche : ses mots, et le produit");
ok(lu("jeton-15").titre === "Price drop" && lu("jeton-15").corps === "Clavier: 900 FCFA instead of 1 000 FCFA.", "en anglais aussi");
r = await jouer([R(7, "web", WEB + "panne")], { rappels: [{ ...R(7, "web", WEB + "panne"), genre: "panier", quoi: "0" }] });
ok(appel("retours_rates")[0].corps.les_ids.join() === "7" && appel("relances_ratees")[0].corps.les_ids.join() === "7", "deux ratés de même numéro : chacun dans sa liste");
r = await jouer([R(1, "android", "jeton-retour")], { sansRappels: true });
ok(r.corps.envoyees === 1, "rappels en panne : les retours en stock partent quand même");

/* ---------- Les campagnes (4.17.0) ---------- */
const C = (id, ouvre, ouvre_id = "") => ({ id, genre: "campagne", campagne: 5, titre: "Rentrée", corps: "Tout le rayon", ouvre, ouvre_id,
  canal: "android", adresse: "jeton-" + id, p256dh: "", auth: "", langue: "fr" });
r = await jouer([R(1, "web", WEB + "mort"), R(2, "android", "jeton-retour")], { campagnes: [
  C(21, "accueil"), C(22, "promos"), C(23, "categorie", "c/1"), C(24, "produit", "p1"), C(25, "javascript:", "x")] });
ok(r.corps.envoyees === 6, "les campagnes partent avec le reste");
ok(lu("jeton-21").titre === "Rentrée" && lu("jeton-21").corps === "Tout le rayon" && lu("jeton-21").genre === "campagne", "son titre et son message, tels quels");
ok([21, 22, 23, 24, 25].map((n) => page(lu("jeton-" + n).lien)).join() === "#/,#/promos,#/categorie/c%2F1,#/produit/p1,#/",
  "elle ouvre la page choisie, et jamais autre chose qu'une page de BIZZOO");
const notes = appel("noter_envois").flatMap((x) => x.corps.les);
ok(notes.length === 6 && new Set(notes.map((x) => x.jeton)).size === 6, "ce qui est parti est noté, et pas l'appareil disparu");
ok(notes.find((x) => x.jeton === numero(lu("jeton-23").lien)).campagne === 5 &&
   notes.find((x) => x.jeton === numero(lu("jeton-retour").lien)).genre === "retour", "chaque lien porte son numéro");
ok(/^[0-9a-f-]{36}$/.test(numero(lu("jeton-21").lien)) && !JSON.stringify(notes).includes("jeton-2"), "… tiré au hasard, sans l'appareil");
ok(monde.fcm.every((x) => /^#\/[A-Za-z0-9_/\-.:?=&%]{0,200}$/.test(x.data.lien)), "l'application Android accepte ces liens");
r = await jouer([], { campagnes: [{ ...C(31, "accueil"), canal: "web", adresse: WEB + "panne" }] });
ok(appel("relances_ratees")[0].corps.les_ids.join() === "31" && !appel("noter_envois").length, "ratée : elle repartira, et n'est pas comptée");
r = await jouer([R(1, "android", "jeton-retour")], { sansCampagnes: true });
ok(r.corps.envoyees === 1, "base d'avant : le reste part quand même");
dire(echecs ? "\n" + echecs + " échec(s)" : "\nTout passe.");
process.exit(echecs ? 1 : 0);
