# Changelog — @moneypulse/node

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versions : [SemVer](https://semver.org/lang/fr/).

## 2.2.1 — 2026-12-10

Corrections après relecture de la 2.2.0 (jamais publiée seule : publiez directement la 2.2.1). Aucune méthode retirée.

### Corrigé
- Une coupure ou un délai dépassé **pendant la lecture de la réponse** est une `NetworkError` (relancée pour une lecture ou une écriture avec clé d'idempotence). Avant, la promesse se résolvait avec `null`, comme un succès.
- Un succès au corps vide rejette avec `invalid_response` au lieu de renvoyer `null`.
- Un identifiant vide, `.` ou `..` est refusé (`ValidationError`) sans appel : `URL()` retire ces segments et l'appel visait une autre route.
- `refunds.create()` sans `paymentId` renvoie une promesse rejetée (avant : exception immédiate, que `.catch()` ne recevait pas).
- `RateLimitError` (429) garde le code renvoyé par l'API (`errorCode`), `rate_limited` seulement à défaut.

## 2.2.0 — 2026-12-10

Aucune méthode retirée, aucune signature cassée. La 2.1.0 n'a jamais été publiée : son contenu est inclus ici.

### Sécurité
- **Pas de double remboursement** : une écriture (POST/PUT/DELETE) n'est plus relancée automatiquement après une erreur réseau ou 5xx, sauf si elle porte une clé d'idempotence (paiements et virements : clé générée automatiquement). Avant, `refunds.create`, `customers.create`, `billing.*`… pouvaient partir deux fois.
- Clé publique (`mp_…_pk_…`) refusée dès la construction du client (`AuthenticationError`, code `secret_key_required`) : ce client est réservé à la clé secrète, côté serveur.
- `baseUrl` doit être en HTTPS (http accepté seulement pour localhost).
- Redirections HTTP jamais suivies (l'en-tête `X-Api-Key` ne peut pas partir vers un autre hôte).
- `webhooks.verifySignature` : refuse un secret vide, un en-tête absent ou mal formé ; accepte un tableau d'en-têtes.

### Corrigé
- `npm run build` échouait : `tsconfig.cjs.json` manquait dans le dépôt.
- `refunds.create` envoyait `transactionId` alors que l'API lit `paymentId` : le remboursement échouait. `paymentId` est maintenant le champ envoyé ; `transactionId` reste accepté comme alias.
- Le code d'erreur renvoyé par l'API (`errorCode`, ex. `EMAIL_NOT_VERIFIED`) est conservé dans `error.code`.
- Réponse non JSON (ex. page 502 d'un proxy) : `MoneyPulseError` propre avec le statut HTTP, au lieu d'une `NetworkError` sans statut.
- Version envoyée dans `X-SDK` / `User-Agent` alignée sur la version du package.

### Ajouté
- `checkoutSessions.create()` : sessions de paiement hébergées (`POST /checkout-sessions`, clé secrète). L'adresse renvoyée ne contient que l'identifiant `cs_…`, le montant ne transite plus par le navigateur.
- `payouts.retrieve(id)` (`GET /payouts/:id/status`), `refunds.get(id)`.
- `webhooks.constructEvent()` : vérifie puis décode l'événement.
- `PermissionError` (403), option `retryDelayMs`, constante `SDK_VERSION`.
- Facturation récurrente `billing.{plans,customers,subscriptions,usage}` (prévu en 2.1.0).
- Tests automatiques (`npm test`, 16 tests, faux serveur, aucun appel réseau), fichier LICENSE.

## 2.0.3

Dernière version publiée avant celle-ci.
