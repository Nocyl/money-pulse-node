// Tests du SDK @moneypulse/node contre un faux `fetch` (aucun appel réseau réel).
// Lancés sur le code compilé (dist/) : `npm test` construit d'abord le package.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import MoneyPulse, { MoneyPulseError, AuthenticationError, NetworkError } from '../dist/index.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const SK = 'mp_test_sk_' + 'a'.repeat(64);
const PK = 'mp_test_pk_' + 'b'.repeat(64);

let calls;
let replies;
const realFetch = globalThis.fetch;

function reply(status, body, contentType = 'application/json') {
  return () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': contentType } });
}

beforeEach(() => {
  calls = [];
  replies = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const next = replies.shift();
    if (!next) throw new Error('no reply queued');
    return next();
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const client = (extra = {}) => new MoneyPulse({ apiKey: SK, maxRetries: 2, retryDelayMs: 0, ...extra });

test('le build produit ESM, CommonJS et types', () => {
  for (const f of ['index.js', 'index.cjs', 'index.d.ts']) assert.ok(existsSync(new URL(`../dist/${f}`, import.meta.url)), f);
  const require = createRequire(import.meta.url);
  const cjs = require('../dist/index.cjs');
  assert.equal(typeof cjs.MoneyPulse, 'function');
});

test('une clé publique est refusée tout de suite (clé secrète serveur uniquement)', () => {
  assert.throws(() => new MoneyPulse({ apiKey: PK }), (e) => e instanceof AuthenticationError && e.code === 'secret_key_required');
});

test('une adresse de base non HTTPS est refusée (sauf localhost)', () => {
  assert.throws(() => new MoneyPulse({ apiKey: SK, baseUrl: 'http://api.example.com/api/v1' }), MoneyPulseError);
  assert.doesNotThrow(() => new MoneyPulse({ apiKey: SK, baseUrl: 'http://localhost:3000/api/v1' }));
});

test('les redirections ne sont jamais suivies (la clé ne part pas vers un autre hôte)', async () => {
  replies.push(reply(200, { success: true, data: [] }));
  await client().payments.list();
  assert.equal(calls[0].init.redirect, 'error');
});

test('en-têtes : clé, version du SDK alignée sur package.json', async () => {
  replies.push(reply(200, { success: true, data: {} }));
  await client().balances.summary();
  assert.equal(calls[0].headers['X-Api-Key'], SK);
  assert.equal(calls[0].headers['X-SDK'], `@moneypulse/node@${pkg.version}`);
});

test('paiement : clé d\'idempotence générée et réutilisée à chaque nouvelle tentative', async () => {
  replies.push(reply(502, '<html>Bad gateway</html>', 'text/html'), reply(201, { success: true, data: { transactionId: 'tx_1' } }));
  const r = await client().payments.initiate({ amount: 1000, currency: 'XOF', customer: { phone: '+2250700000000' } });
  assert.equal(r.transactionId, 'tx_1');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].headers['Idempotency-Key']);
  assert.equal(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
});

test('remboursement : jamais relancé automatiquement (pas de double remboursement)', async () => {
  replies.push(reply(500, { success: false, error: 'Internal error.' }), reply(201, { success: true, data: {} }));
  await assert.rejects(client().refunds.create({ paymentId: 'tx_1', amount: 500 }), (e) => e instanceof MoneyPulseError && e.status === 500);
  assert.equal(calls.length, 1);
});

test('remboursement : le champ envoyé est paymentId (transactionId accepté comme alias)', async () => {
  replies.push(reply(201, { success: true, data: { id: 'rf_1' } }), reply(201, { success: true, data: { id: 'rf_2' } }));
  await client().refunds.create({ paymentId: 'tx_1' });
  await client().refunds.create({ transactionId: 'tx_2', reason: 'doublon' });
  assert.equal(calls[0].body.paymentId, 'tx_1');
  assert.equal(calls[1].body.paymentId, 'tx_2');
  assert.equal(calls[1].body.transactionId, undefined);
});

test('lecture : relancée sur 5xx puis réussie', async () => {
  replies.push(reply(503, { success: false, error: 'down' }), reply(200, { success: true, data: { status: 'completed' } }));
  const r = await client().payments.getStatus('tx_1');
  assert.equal(r.status, 'completed');
  assert.equal(calls.length, 2);
});

test('erreurs : le code renvoyé par l\'API (errorCode) est conservé', async () => {
  replies.push(reply(403, { success: false, error: 'Account email is not verified.', errorCode: 'EMAIL_NOT_VERIFIED' }));
  await assert.rejects(client().balances.summary(), (e) => e.status === 403 && e.code === 'EMAIL_NOT_VERIFIED');
});

test('réponse non JSON : erreur propre, pas de plantage, statut gardé', async () => {
  replies.push(reply(502, '<html>x</html>', 'text/html'), reply(502, '<html>x</html>', 'text/html'), reply(502, '<html>x</html>', 'text/html'));
  await assert.rejects(client().balances.summary(), (e) => e instanceof MoneyPulseError && e.status === 502);
});

test('erreur réseau : NetworkError sans la clé dans le message', async () => {
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(client({ maxRetries: 0 }).balances.summary(), (e) => e instanceof NetworkError && !e.message.includes(SK));
});

test('sessions de paiement : POST /checkout-sessions', async () => {
  replies.push(reply(201, { success: true, data: { id: 'cs_' + 'a'.repeat(24), url: 'https://checkout.money-pulse.org/?session=cs_x', expiresAt: 'x', environment: 'sandbox' } }));
  const s = await client().checkoutSessions.create({ amount: 1000, currency: 'XOF', reference: 'CMD-1' });
  assert.ok(calls[0].url.endsWith('/api/v1/checkout-sessions'));
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].body.amount, 1000);
  assert.ok(s.id.startsWith('cs_'));
});

test('virement : statut par identifiant (GET /payouts/:id/status)', async () => {
  replies.push(reply(200, { success: true, data: { status: 'completed' } }));
  await client().payouts.retrieve('po 1');
  assert.ok(calls[0].url.endsWith('/api/v1/payouts/po%201/status'));
});

test('remboursement : lecture par identifiant', async () => {
  replies.push(reply(200, { success: true, data: { id: 'rf_1' } }));
  await client().refunds.get('rf_1');
  assert.ok(calls[0].url.endsWith('/api/v1/refunds/rf_1'));
});

test('webhooks : signature vérifiée à temps constant, événement décodé', () => {
  const mp = client();
  const body = JSON.stringify({ event: 'payment.succeeded', created: 1, data: { transactionId: 'tx_1' } });
  const sig = createHmac('sha256', 'whsec').update(body).digest('hex');
  assert.equal(mp.webhooks.verifySignature(body, sig, 'whsec'), true);
  assert.equal(mp.webhooks.verifySignature(body, sig, 'autre'), false);
  assert.equal(mp.webhooks.verifySignature(body, 'zz', 'whsec'), false);
  assert.equal(mp.webhooks.verifySignature(body, sig, ''), false);
  assert.equal(mp.webhooks.constructEvent(Buffer.from(body), sig, 'whsec').data.transactionId, 'tx_1');
  assert.throws(() => mp.webhooks.constructEvent(body, 'bad', 'whsec'), (e) => e.code === 'invalid_signature');
});

const brokenBody = () => () => new Response(new ReadableStream({ start(c) { c.error(new Error('socket hang up')); } }), { status: 200, headers: { 'content-type': 'application/json' } });

test('coupure pendant la lecture du corps : lecture relancée, jamais un succès vide', async () => {
  replies.push(brokenBody(), reply(200, { success: true, data: { status: 'completed' } }));
  const r = await client().payments.getStatus('tx_1');
  assert.equal(r.status, 'completed');
  assert.equal(calls.length, 2);
});

test('coupure pendant la lecture du corps d\'un remboursement : NetworkError, pas de 2e envoi', async () => {
  replies.push(brokenBody());
  await assert.rejects(client().refunds.create({ paymentId: 'tx_1', amount: 100 }), (e) => e instanceof NetworkError);
  assert.equal(calls.length, 1);
});

test('réponse 200 vide : invalid_response (pas null)', async () => {
  replies.push(reply(200, ''));
  await assert.rejects(client({ maxRetries: 0 }).payouts.retrieve('po_1'), (e) => e instanceof MoneyPulseError && e.code === 'invalid_response');
});

test('remboursement sans paymentId : promesse rejetée (pas d\'exception synchrone)', async () => {
  let p;
  assert.doesNotThrow(() => { p = client().refunds.create({ amount: 100 }); });
  await assert.rejects(p, (e) => e instanceof MoneyPulseError && e.code === 'validation_error');
  assert.equal(calls.length, 0);
});

test('429 : le code renvoyé par l\'API est conservé', async () => {
  replies.push(reply(429, { success: false, error: 'Quota', errorCode: 'quota_exceeded' }));
  await assert.rejects(client().payments.getStatus('tx_1'), (e) => e.status === 429 && e.code === 'quota_exceeded' && e.name === 'RateLimitError');
});

test('identifiant « . » ou « .. » refusé (l\'adresse viserait une autre route)', async () => {
  for (const bad of ['.', '..', '']) {
    await assert.rejects(client().customers.get(bad), (e) => e instanceof MoneyPulseError && e.code === 'validation_error', JSON.stringify(bad));
  }
  assert.equal(calls.length, 0);
});
