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

   (4.16.0) ELLE PORTE AUSSI LES RAPPELS, pour qui les a acceptés : panier
   oublié, baisse de prix, recherche sans résultat (« relances_a_envoyer »).
   Les limites — un par jour, trois par semaine — sont tenues par la base.

   (4.17.0) ET LES CAMPAGNES (« campagnes_a_envoyer »). Chaque notification
   porte un numéro tiré au hasard, « ?n=… » : la boutique le rend quand on
   l'ouvre. La base ne sait pas de quel appareil il vient.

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
  // Un rappel, pas un retour en stock :
  genre?: string; quoi?: string; prix?: number; prix_avant?: number; combien?: number; devise?: string;
  // Une campagne :
  campagne?: number; titre?: string; corps?: string; ouvre?: string; ouvre_id?: string;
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

const montant = (n: unknown, devise = "FCFA") =>
  String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " " + devise;

type Texte = { titre: string; corps: string; lien: string; id: string; type: string };

/** Ce qui se lit, et où mène le toucher. */
export function textes(r: Retour): Texte {
  const en = r.langue === "en";
  const produit = "#/produit/" + encodeURIComponent(r.produit_id);
  const autres = Math.max(0, (Number(r.combien) || 1) - 1);
  if (r.genre === "campagne") {
    const cible = encodeURIComponent(r.ouvre_id || "");
    return {
      id: "campagne-" + r.campagne, type: "campagne", titre: String(r.titre || ""), corps: String(r.corps || ""),
      lien: r.ouvre === "promos" ? "#/promos"
        : cible && ["categorie", "produit", "boutique"].includes(r.ouvre || "") ? "#/" + r.ouvre + "/" + cible : "#/",
    };
  }
  if (r.genre === "panier") {
    const dernier = r.quoi === "1";
    return {
      id: "panier", type: "panier_oublie", lien: "#/panier",
      titre: en ? "Your cart is waiting" : "Votre panier vous attend",
      corps: (en
        ? r.nom + (autres ? " and " + autres + " more item" + (autres > 1 ? "s are" : " is") : " is") + " still available."
        : r.nom + (autres ? " et " + autres + " autre" + (autres > 1 ? "s articles sont" : " article sont") : " est") +
          " toujours disponible" + (autres ? "s." : ".")) +
        (dernier ? (en ? " This is our last reminder." : " C'est notre dernier rappel.") : ""),
    };
  }
  if (r.genre === "baisse") {
    const [neuf, avant] = [montant(r.prix, r.devise), montant(r.prix_avant, r.devise)];
    return {
      id: "baisse-" + r.produit_id, type: "baisse_prix", lien: produit,
      titre: en ? "Price drop" : "Le prix a baissé",
      corps: r.nom + (en ? ": " + neuf + " instead of " + avant + "." : " : " + neuf + " au lieu de " + avant + "."),
    };
  }
  if (r.genre === "recherche") {
    return {
      id: "recherche-" + r.produit_id, type: "recherche_trouvee", lien: produit,
      titre: en ? "It has arrived on BIZZOO" : "C'est arrivé sur BIZZOO",
      corps: en ? "You were looking for “" + r.quoi + "”: " + r.nom + " is available."
        : "Vous cherchiez « " + r.quoi + " » : " + r.nom + " est disponible.",
    };
  }
  return {
    id: "retour-" + r.produit_id, type: "retour_stock", lien: produit,
    titre: en ? "Back in stock" : "De retour en stock",
    corps: r.nom + (en ? " is available again on BIZZOO." : " est de nouveau disponible sur BIZZOO."),
  };
}

const valables = (r: unknown) =>
  (Array.isArray(r) ? r.filter((x) => x && x.id && x.adresse && (x.produit_id || x.genre === "campagne")) : []) as Retour[];

Deno.serve(async (requete) => {
  if (requete.method !== "POST") return json({ ok: false, message: "Méthode non permise" }, 405);
  if (!BASE || !SERVICE) return json({ ok: false, message: "Fonction mal réglée." }, 500);

  /* 1. LA BASE DIT QUI PRÉVENIR — et le note, pour ne pas le redire. */
  let retours: Retour[];
  try {
    retours = valables(await base("retours_a_envoyer", {}));
  } catch (e) {
    console.error("prevenir-visiteurs : " + String(e));
    return json({ ok: false, message: "Base injoignable." }, 502);
  }
  /* Les rappels ensuite. Une panne ici ne retient pas les retours en stock,
     que des gens ont demandés. */
  for (const source of ["relances_a_envoyer", "campagnes_a_envoyer"]) {
    try {
      retours = retours.concat(valables(await base(source, {})));
    } catch (e) {
      console.error("prevenir-visiteurs : " + String(e));
    }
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

  const envoyer = async (r: Retour, jeton: string): Promise<Envoi> => {
    const { titre, corps, lien: page, id, type } = textes(r);
    const lien = page + "?n=" + jeton;
    if (r.canal === "android") {
      if (!compte) return { ok: false, message: "Firebase indisponible" };
      return await envoyerAuJeton(compte, acces, r.adresse, {
        type: "notification", genre: type, canal: "client", id, titre, corps, lien, commande: "",
      }, VIE);
    }
    if (!cles) return { ok: false, message: "Web Push n'est pas réglé" };
    return await envoyerWebPush(cles, { endpoint: r.adresse, p256dh: r.p256dh, auth: r.auth },
      { id, type, titre, corps, lien, commande: "" }, VIE);
  };

  let envoyees = 0;
  const rates: Retour[] = [];
  const messages = new Set<string>();
  for (let i = 0; i < retours.length; i += ENSEMBLE) {
    const partis: { jeton: string; genre: string; campagne: number | null }[] = [];
    await Promise.all(retours.slice(i, i + ENSEMBLE).map(async (r) => {
      const jeton = crypto.randomUUID();
      let envoi: Envoi;
      try { envoi = await envoyer(r, jeton); } catch (e) { envoi = { ok: false, message: String(e) }; }
      if (envoi.ok) {
        envoyees++;
        partis.push({ jeton, genre: r.genre || "retour", campagne: r.campagne ?? null });
        return;
      }
      /* 3. UN APPAREIL QUI N'EXISTE PLUS : oublié. Le reste repartira. */
      if (envoi.mort) {
        try { await base("visiteur_mort", { l_adresse: r.adresse }); } catch (_) { /* à la prochaine */ }
        return;
      }
      rates.push(r);
      if (envoi.message) messages.add(envoi.message);
    }));
    /* Ce qui est vraiment parti. Une panne ici ne fausse que les chiffres. */
    if (partis.length) {
      try { await base("noter_envois", { les: partis }); } catch (e) { console.error("prevenir-visiteurs : " + String(e)); }
    }
  }
  if (rates.length) {
    console.error("prevenir-visiteurs : " + rates.length + " raté(s) — " + [...messages].join(" | "));
    /* Deux listes, deux numérotations : ne pas les mélanger. */
    for (const [nom, lot] of [["retours_rates", rates.filter((r) => !r.genre)],
                              ["relances_ratees", rates.filter((r) => r.genre)]] as [string, Retour[]][]) {
      if (!lot.length) continue;
      try { await base(nom, { les_ids: lot.map((r) => r.id) }); } catch (_) { /* perdus : rien de plus à faire */ }
    }
  }
  return json({ ok: true, envoyees, sur: retours.length, rates: rates.length });
});
