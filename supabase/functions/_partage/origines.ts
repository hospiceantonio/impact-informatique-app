/* =========================================================
   BIZZOO — d'où une page a le droit d'appeler nos fonctions (4.9.0)

   Jusqu'ici, n'importe quel site ouvert dans un navigateur pouvait
   appeler ces fonctions (« * »). Désormais, seules les pages de
   BIZZOO : le site, l'application Android, l'application iPhone, la
   copie de secours, et l'ordinateur de celui qui développe.

   Une page d'ailleurs est refusée AVANT que la fonction ne travaille.
   Ce qui n'est pas une page — la base, FeexPay, une tâche programmée —
   n'annonce pas d'origine et passe comme avant : ces appels-là sont
   gardés par leurs clés, pas par cette liste.

   Pour ajouter une adresse sans toucher au code : le secret
   ORIGINES_ADMISES (adresses complètes, séparées par des virgules).
   ========================================================= */
const FIXES = [
  "https://www.bizzoomarket.com",
  "https://bizzoomarket.com",
  // L'application Android charge ses pages depuis cette adresse.
  "https://appassets.androidx.dev",
  // La copie de secours (GitHub Pages).
  "https://hospiceantonio.github.io",
];
// L'application iPhone lit ses pages dans ses propres fichiers : le
// navigateur annonce alors l'origine « null ».
const FICHIERS = "null";
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

function ajoutees(): string[] {
  try {
    return String(Deno.env.get("ORIGINES_ADMISES") || "").split(",")
      .map((x) => x.trim().replace(/\/+$/, "")).filter((x) => /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(x));
  } catch (_) {
    return [];
  }
}

/** L'origine à rendre au navigateur, ou null si elle n'est pas des nôtres. */
export function origineAdmise(origine: string | null | undefined): string | null {
  const o = String(origine || "").trim();
  if (!o) return null;
  if (o === FICHIERS || LOCAL.test(o)) return o;
  if (FIXES.includes(o) || ajoutees().includes(o)) return o;
  return null;
}

/**
 * Enveloppe une fonction : refuse la page d'ailleurs, et rend à la nôtre
 * SA propre origine au lieu de « * ». La réponse est reprise une à une :
 * deux appels simultanés ne se mélangent pas.
 */
export function sousOrigine(traiter: (requete: Request) => Response | Promise<Response>) {
  return async (requete: Request): Promise<Response> => {
    const annoncee = requete.headers.get("origin");
    const admise = origineAdmise(annoncee);
    if (annoncee && !admise) {
      return new Response(JSON.stringify({ erreur: "Origine refusée." }), {
        status: 403,
        headers: { "Content-Type": "application/json", "Vary": "Origin" },
      });
    }
    const reponse = await traiter(requete);
    const entetes = new Headers(reponse.headers);
    if (admise) entetes.set("Access-Control-Allow-Origin", admise);
    else entetes.delete("Access-Control-Allow-Origin");
    entetes.append("Vary", "Origin");
    return new Response(reponse.body, { status: reponse.status, statusText: reponse.statusText, headers: entetes });
  };
}
