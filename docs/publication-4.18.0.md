# Publier BIZZOO 4.18.0 sur Google Play (et l'App Store)

Pour la personne qui a publié les applications sur le compte **WINNER MARKET LIFE**.

## Pourquoi

Les applications installées depuis Google Play sont plus anciennes que la 4.11.0. À partir de la 4.11.0, l'application Android reçoit ses nouveaux écrans du site toute seule. Tant qu'une version récente n'est pas sur Google Play, les clients restent sur les anciens écrans. Les fichiers APK du site ne peuvent pas les mettre à jour : leur signature est différente.

| | BIZZOO | BIZZOO Admin |
|---|---|---|
| Package | `com.impactinformatique.client` | `com.impactinformatique.admin` |
| Version | 4.18.0 | 4.18.0 |
| versionCode | 153 | 153 |

Le `versionCode` 153 doit être plus grand que celui déjà publié : à vérifier dans la Play Console.

## 1. Construire

Il faut Java 17, le SDK Android 36, Node.js et la **clé d'envoi utilisée pour la version déjà publiée**.

```sh
git clone -b main https://github.com/hospiceantonio/impact-informatique-app
cd impact-informatique-app
python3 tools/construire-play.py
```

La clé se lit dans `~/.config/bizzoo/android/play-signing.json` ou dans les quatre variables `BIZZOO_PLAY_*`. Elle ne va jamais dans le dépôt, ni dans une conversation.

Les deux bundles sortent dans :

- `android/app/build/outputs/bundle/clientPlay/`
- `android/app/build/outputs/bundle/adminPlay/`

## 2. Envoyer

Pour chaque application, dans la Play Console : **Production → Créer une version**, ajouter le fichier `.aab`, puis coller les notes.

BIZZOO :

> Ouverture plus rapide, livraison de colis d’un quartier à un autre, alerte de retour en stock, notifications au choix, et corrections.

BIZZOO Admin :

> Suivi des courses plus fiable, adresse du vendeur dans l'alerte du livreur, annonce des lives TikTok, et corrections.

**Commencer par BIZZOO**, sans attendre Admin : sa revue est plus simple.

## 3. Ce que Google peut demander

- **BIZZOO Admin, position en arrière-plan.** L'application déclare `ACCESS_BACKGROUND_LOCATION` et un service de premier plan de type « location ». La Play Console demande une déclaration, et en général une courte vidéo. Raison à donner : pendant une course, la position du livreur disponible est suivie pour attribuer la livraison et informer le client.
- **BIZZOO Admin, batterie.** Elle déclare aussi `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, que Google encadre. Raison à donner : sans cela, le suivi d'une course s'arrête sur certains téléphones.
- **Sécurité des données, les deux applications.** À relire : notifications, produits regardés et recherches gardés 90 jours au plus avec l'accord du client, position des livreurs. La politique de confidentialité a été complétée le 25 décembre 2026 ; vérifier que l'adresse déclarée montre bien cette version.

## 4. Vérifier avant d'ouvrir à tous

1. Publier d'abord en **test interne**, et installer depuis Google Play par-dessus la version actuelle.
2. Vérifier que le compte et le panier sont toujours là, qu'une commande s'ouvre, et qu'une notification arrive.
3. Passer en production.

## 5. iPhone

L'application de l'App Store suit le même principe et demande elle aussi une nouvelle version, construite sur un Mac : `python3 tools/preparer-ios.py`, puis archive des deux applications dans Xcode. Version 4.18.0, build 153. Identifiants : BIZZOO `6817267737`, BIZZOO Admin `6817268373`.

## Ce qui n'a pas été essayé

Le dépôt compile les APK et le projet iPhone (simulateur), et tous les essais passent. La construction signée pour Google Play n'a pas été lancée : elle demande la clé privée.
