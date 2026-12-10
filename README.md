# @moneypulse/node

SDK officiel Money-Pulse pour Node.js / TypeScript. Zéro dépendance runtime, dual ESM/CJS.

> **Serveur uniquement.** Ce client utilise votre clé **secrète** (`mp_live_sk_…` en production, `mp_test_sk_…` en test). Ne la mettez jamais dans un navigateur ni dans une application mobile. La clé publique (`mp_…_pk_…`) sert seulement à la page de paiement et est refusée ici.

## Installation

```bash
npm install @moneypulse/node
```

## Utilisation

```ts
import MoneyPulse from '@moneypulse/node';

const mp = new MoneyPulse({ apiKey: process.env.MONEYPULSE_SECRET_KEY! });

// Recommandé pour un site web : session de paiement hébergée.
// Le montant reste sur votre serveur, l'acheteur est redirigé vers session.url.
const session = await mp.checkoutSessions.create({
  amount: 5000,
  currency: 'XOF',
  reference: 'ORDER-1234',
  returnUrl: 'https://example.com/merci', // domaine déclaré dans votre application
});

// Initier un paiement
const payment = await mp.payments.initiate({
  amount: 5000,
  currency: 'XOF',
  country: 'CI',
  customer: { phone: '+2250700000000', email: 'client@example.com' },
  callbackUrl: 'https://example.com/api/webhook',
  returnUrl: 'https://example.com/merci',
  reference: 'ORDER-1234',
});

// Vérifier le statut
const status = await mp.payments.getStatus(payment.transactionId);

// Lister les méthodes pour un téléphone donné
const methods = await mp.methods.list({ restrictedPhone: '+2250700000000', currency: 'XOF' });

// Webhook entrant (Express) : corps BRUT obligatoire pour la signature
app.post('/webhooks/moneypulse', express.raw({ type: '*/*' }), (req, res) => {
  let event;
  try {
    event = mp.webhooks.constructEvent(req.body, req.header('X-MoneyPulse-Signature'), process.env.WEBHOOK_SECRET!);
  } catch {
    return res.status(401).end();
  }
  // Ignorez une livraison déjà traitée : req.header('X-MoneyPulse-Delivery-Id')
  if (event.event === 'payment.succeeded') {
    // vérifiez montant et devise par rapport à votre commande, puis livrez
  }
  res.json({ received: true });
});
```

## Ressources

- `mp.checkoutSessions.create`
- `mp.payments.initiate / getStatus / list / notify`
- `mp.payouts.initiate / retrieve / list / balance`
- `mp.methods.list`
- `mp.customers.list / create / get / update / delete`
- `mp.refunds.list / get / create` (`paymentId` = identifiant de la transaction)
- `mp.balances.summary`
- `mp.billing.plans / customers / subscriptions / usage`
- `mp.webhooks.verifySignature / constructEvent`

## Idempotence et nouvelles tentatives

Paiements et virements reçoivent automatiquement une clé `Idempotency-Key` (ou la vôtre via `idempotencyKey`), réutilisée à chaque nouvelle tentative : pas de double débit. Les lectures sont relancées sur erreur réseau ou 5xx. Les autres écritures (remboursements, clients, facturation) ne sont **jamais** relancées automatiquement.

## Erreurs typées

`MoneyPulseError` (`status`, `code`), `AuthenticationError` (401), `PermissionError` (403, ex. `code === 'EMAIL_NOT_VERIFIED'`), `ValidationError` (400), `RateLimitError` (429), `NetworkError`.

## Apparence de la page de paiement

Le SDK ne transporte aucune couleur : l'apparence de la page hébergée (bleu Money-Pulse et noir, ou la couleur de votre marque) se règle dans le tableau de bord.

## Développement

```bash
npm install
npm test   # construit puis lance les tests (aucun appel réseau)
```
