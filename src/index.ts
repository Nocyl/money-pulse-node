/**
 * @moneypulse/node — Official Money-Pulse SDK
 * Zero runtime deps — uses native fetch (Node 18+).
 *
 * Serveur uniquement : ce client s'authentifie avec votre clé SECRÈTE
 * (mp_live_sk_… / mp_test_sk_…). Ne l'utilisez jamais dans un navigateur ni
 * dans une application mobile. Pour encaisser depuis une page web, créez une
 * session de paiement côté serveur (`checkoutSessions.create`) et redirigez
 * l'acheteur vers `session.url`.
 */
import * as crypto from 'node:crypto';

export const SDK_VERSION = '2.2.1';

export type Environment = 'sandbox' | 'production';

export interface MoneyPulseConfig {
  apiKey: string;
  environment?: Environment;
  baseUrl?: string;
  timeoutMs?: number;
  /** Nouvelles tentatives sur erreur réseau ou 5xx (lectures, et écritures portant une clé d'idempotence). */
  maxRetries?: number;
  /** Délai de base entre deux tentatives, doublé à chaque essai (défaut 2000 ms, plafonné à 10 s). */
  retryDelayMs?: number;
}

export class MoneyPulseError extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: string,
    public raw?: unknown
  ) {
    super(message);
    this.name = 'MoneyPulseError';
  }
}

export class AuthenticationError extends MoneyPulseError {
  constructor(m: string, r?: unknown, code: string = 'authentication_error') { super(m, 401, code, r); this.name = 'AuthenticationError'; }
}

export class ValidationError extends MoneyPulseError {
  constructor(m: string, r?: unknown, code: string = 'validation_error') { super(m, 400, code, r); this.name = 'ValidationError'; }
}

export class RateLimitError extends MoneyPulseError {
  constructor(m: string, r?: unknown, code?: string) { super(m, 429, code ?? 'rate_limited', r); this.name = 'RateLimitError'; }
}

export class PermissionError extends MoneyPulseError {
  constructor(m: string, code?: string, r?: unknown) { super(m, 403, code ?? 'permission_denied', r); this.name = 'PermissionError'; }
}

export class NetworkError extends MoneyPulseError {
  constructor(m: string, r?: unknown) { super(m, undefined, 'network_error', r); this.name = 'NetworkError'; }
}

export interface PaymentInitiateInput {
  amount: number;
  currency: string;
  country?: string;
  customer: {
    phone?: string;
    email?: string;
    firstName?: string;
    lastName?: string;
  };
  methodCode?: string;
  method?: string;
  description?: string;
  callbackUrl?: string;
  returnUrl?: string;
  reference?: string;
  metadata?: Record<string, unknown>;
  /**
   * Clé unique identifiant cette requête. Générée automatiquement si
   * omise. Fournissez la vôtre pour regrouper plusieurs tentatives d'une
   * même opération logique sous une seule clé de déduplication.
   */
  idempotencyKey?: string;
}

export interface PayoutInitiateInput {
  amount: number;
  currency: string;
  country?: string;
  recipient: {
    phone?: string;
    email?: string;
    firstName?: string;
    lastName?: string;
    accountNumber?: string;
    bankCode?: string;
  };
  methodCode?: string;
  method?: string;
  reference?: string;
  description?: string;
  metadata?: Record<string, unknown>;
  /**
   * Clé unique identifiant cette requête. Générée automatiquement si
   * omise.
   */
  idempotencyKey?: string;
}

/**
 * Moteur de facturation récurrente (abonnements + usage). Un "billing
 * customer" représente un UTILISATEUR FINAL de votre propre application
 * (ex. un vendeur qui utilise votre plateforme) -- pas un client de
 * Money-Pulse. Voir la documentation `/billing` de l'API.
 */
export interface BillingPlanInput {
  code: string;
  name: string;
  description?: string;
  priceAmount: number;
  priceCurrency: string;
  billingInterval: 'monthly' | 'yearly';
  trialDays?: number;
  usageFeePercent?: number;
}

export interface BillingCustomerInput {
  externalCustomerId: string;
  email?: string;
  phone?: string;
  name?: string;
  country: string;
}

export interface BillingUsageInput {
  billingCustomerId: string;
  subscriptionId?: string;
  quantity: number;
  unitAmount: number;
  currency: string;
  description?: string;
}

export interface RefundCreateInput {
  /** Identifiant de la transaction à rembourser (champ lu par l'API). */
  paymentId?: string;
  /** @deprecated Alias de `paymentId`, conservé pour compatibilité. */
  transactionId?: string;
  amount?: number;
  reason?: string;
}

/**
 * Session de paiement hébergée (POST /checkout-sessions, clé secrète). Le
 * montant, la devise et la référence restent sur le serveur : l'adresse
 * renvoyée ne contient que l'identifiant `cs_…`.
 */
export interface CheckoutSessionInput {
  amount: number;
  currency: string;
  country?: string;
  reference?: string;
  description?: string;
  customer?: { email?: string; phone?: string };
  merchantName?: string;
  /** Logo https hébergé sur un domaine déclaré de l'application. */
  merchantLogo?: string;
  /** Doit appartenir aux domaines déclarés de l'application. */
  returnUrl?: string;
  /** 5 à 60 minutes (30 par défaut). */
  expiresInMinutes?: number;
}

export interface CheckoutSession {
  id: string;
  url: string;
  expiresAt: string;
  environment: string;
}

export interface WebhookEvent<T = any> {
  event: string;
  created: number;
  data: T;
}

export class MoneyPulse {
  readonly apiKey: string;
  readonly environment: Environment;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryDelayMs: number;

  checkoutSessions: CheckoutSessionsResource;
  payments: PaymentsResource;
  payouts: PayoutsResource;
  methods: MethodsResource;
  customers: CustomersResource;
  refunds: RefundsResource;
  balances: BalancesResource;
  billing: BillingResource;
  webhooks: WebhooksHelper;

  constructor(cfg: MoneyPulseConfig) {
    if (!cfg || !cfg.apiKey) throw new AuthenticationError('apiKey is required');
    // La clé publique (mp_…_pk_…) ne sert qu'à la page de paiement ; l'API la refuse sur
    // toutes les autres routes. On le dit tout de suite plutôt qu'au premier appel.
    if (/^mp_(live|test)_pk_/.test(cfg.apiKey)) {
      throw new AuthenticationError('This client needs your SECRET key (mp_live_sk_… or mp_test_sk_…). The public key is only for the hosted checkout page.', undefined, 'secret_key_required');
    }
    this.apiKey = cfg.apiKey;
    this.environment = cfg.environment ?? (cfg.apiKey.startsWith('mp_live_') ? 'production' : 'sandbox');
    this.baseUrl = assertSafeBaseUrl(cfg.baseUrl ?? 'https://api.money-pulse.org/api/v1');
    this.timeoutMs = cfg.timeoutMs ?? 15_000;
    this.maxRetries = Math.max(0, cfg.maxRetries ?? 3);
    this.retryDelayMs = Math.max(0, cfg.retryDelayMs ?? 2_000);

    this.checkoutSessions = new CheckoutSessionsResource(this);

    this.payments = new PaymentsResource(this);
    this.payouts = new PayoutsResource(this);
    this.methods = new MethodsResource(this);
    this.customers = new CustomersResource(this);
    this.refunds = new RefundsResource(this);
    this.balances = new BalancesResource(this);
    this.billing = new BillingResource(this);
    this.webhooks = new WebhooksHelper();
  }

  async request<T = any>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, unknown>,
    idempotencyKey?: string
  ): Promise<T> {
    // Un identifiant vide, « . » ou « .. » ferait viser une autre route : URL() retire ces segments.
    if (path.split('/').slice(1).some((s) => s === '' || s === '.' || s === '..')) {
      throw new ValidationError('Invalid identifier in request path');
    }
    const url = new URL(this.baseUrl.replace(/\/+$/, '') + path);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    const verb = method.toUpperCase();
    // Une écriture n'est relancée automatiquement que si elle porte une clé d'idempotence :
    // sinon une 2e tentative après une coupure peut créer un 2e remboursement, un 2e client…
    const retryable = verb === 'GET' || verb === 'HEAD' || !!idempotencyKey;
    const maxAttempts = retryable ? this.maxRetries : 0;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Api-Key': this.apiKey,
      'X-SDK': `@moneypulse/node@${SDK_VERSION}`,
      'User-Agent': `@moneypulse/node/${SDK_VERSION}`,
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let lastErr: MoneyPulseError | undefined;
    for (let attempt = 0; attempt <= maxAttempts; attempt++) {
      if (attempt > 0) await sleep(backoff(attempt - 1, this.retryDelayMs));
      let res: Response;
      try {
        res = await fetch(url, {
          method: verb,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
          // Jamais de redirection : l'en-tête X-Api-Key partirait vers l'hôte de destination.
          redirect: 'error',
        });
      } catch (err) {
        const name = (err as any)?.name;
        lastErr = new NetworkError(name === 'TimeoutError' ? `Request timed out after ${this.timeoutMs} ms` : 'Network error while calling Money-Pulse');
        continue;
      }

      // Une coupure ou le délai dépassé PENDANT la lecture du corps est une erreur réseau :
      // relancée si la requête peut l'être, jamais transformée en succès vide.
      let text: string;
      try {
        text = await res.text();
      } catch (err) {
        const name = (err as any)?.name;
        lastErr = new NetworkError(name === 'TimeoutError' ? `Request timed out after ${this.timeoutMs} ms` : 'Network error while reading the Money-Pulse response');
        continue;
      }
      const json = text ? safeJson(text) : null;

      if (res.ok) {
        // Corps vide ou non JSON sur un succès : la ressource attendue est absente.
        if (json === null) throw new MoneyPulseError('Invalid JSON response from Money-Pulse', res.status, 'invalid_response');
        return (json?.data ?? json) as T;
      }

      const msg = errorMessage(json) || `HTTP ${res.status}`;
      const code: string | undefined = json?.errorCode ?? json?.code ?? (typeof json?.error === 'object' ? json.error?.code : undefined);
      if (res.status >= 500) {
        lastErr = new MoneyPulseError(msg, res.status, code ?? (json === null ? 'invalid_response' : 'server_error'), json);
        continue;
      }
      if (res.status === 401) throw new AuthenticationError(msg, json, code ?? 'authentication_error');
      if (res.status === 403) throw new PermissionError(msg, code, json);
      if (res.status === 400) throw new ValidationError(msg, json, code);
      if (res.status === 429) throw new RateLimitError(msg, json, code);
      throw new MoneyPulseError(msg, res.status, code, json);
    }
    throw lastErr ?? new NetworkError('Request failed');
  }
}

class CheckoutSessionsResource {
  constructor(private mp: MoneyPulse) {}

  /**
   * Crée une session de paiement hébergée (clé secrète, serveur uniquement).
   * Redirigez l'acheteur vers `session.url`, ou passez `session.id` à
   * `MoneyPulseCheckout.open({ sessionId })` de @money-pulse/checkout.
   * Pas de nouvelle tentative automatique : en cas d'échec, créez une nouvelle session.
   */
  create(input: CheckoutSessionInput) {
    return this.mp.request<CheckoutSession>('POST', '/checkout-sessions', input);
  }
}

class PaymentsResource {
  constructor(private mp: MoneyPulse) {}

  /** Une clé d'idempotence est générée automatiquement si non fournie via input.idempotencyKey. */
  initiate(input: PaymentInitiateInput) {
    const { idempotencyKey, ...body } = input;
    return this.mp.request('POST', '/payments/initiate', body, undefined, idempotencyKey || crypto.randomUUID());
  }
  getStatus(transactionId: string) {
    return this.mp.request('GET', `/payments/${encodeURIComponent(transactionId)}/status`);
  }
  list(query?: { page?: number; limit?: number; status?: string }) {
    return this.mp.request('GET', '/payments', undefined, query);
  }
  notify(input: { transactionId: string; email: string }) {
    return this.mp.request('POST', '/payments/notify', input);
  }
}

class PayoutsResource {
  constructor(private mp: MoneyPulse) {}

  /** Une clé d'idempotence est générée automatiquement si non fournie via input.idempotencyKey. */
  initiate(input: PayoutInitiateInput) {
    const { idempotencyKey, ...body } = input;
    return this.mp.request('POST', '/payments/payouts/initiate', body, undefined, idempotencyKey || crypto.randomUUID());
  }
  list(query?: { page?: number; limit?: number; status?: string }) {
    return this.mp.request('GET', '/payouts', undefined, query);
  }
  /** Statut d'un virement par son identifiant (GET /payouts/:id/status). */
  retrieve(payoutId: string) {
    return this.mp.request('GET', `/payouts/${encodeURIComponent(payoutId)}/status`);
  }
  balance() {
    return this.mp.request('GET', '/payouts/balance');
  }
}

class MethodsResource {
  constructor(private mp: MoneyPulse) {}

  list(query?: { country?: string; currency?: string; restrictedPhone?: string; restrictCountryCode?: string; type?: string }) {
    return this.mp.request('GET', '/utils/payment/methods', undefined, {
      country: query?.country,
      currency: query?.currency,
      restricted_phone: query?.restrictedPhone,
      restrict_country_code: query?.restrictCountryCode,
      type: query?.type,
    });
  }
}

class CustomersResource {
  constructor(private mp: MoneyPulse) {}

  list(query?: { page?: number; limit?: number; search?: string }) {
    return this.mp.request('GET', '/customers', undefined, query);
  }
  create(input: { firstName?: string; lastName?: string; email?: string; phone?: string }) {
    return this.mp.request('POST', '/customers', input);
  }
  get(id: string) {
    return this.mp.request('GET', `/customers/${encodeURIComponent(id)}`);
  }
  update(id: string, input: Partial<{ firstName: string; lastName: string; email: string; phone: string }>) {
    return this.mp.request('PUT', `/customers/${encodeURIComponent(id)}`, input);
  }
  delete(id: string) {
    return this.mp.request('DELETE', `/customers/${encodeURIComponent(id)}`);
  }
}

class RefundsResource {
  constructor(private mp: MoneyPulse) {}

  list() {
    return this.mp.request('GET', '/refunds');
  }
  get(id: string) {
    return this.mp.request('GET', `/refunds/${encodeURIComponent(id)}`);
  }
  /**
   * Rembourse tout ou partie d'une transaction. Jamais relancé automatiquement
   * (l'API n'a pas d'idempotence sur cette route) : vérifiez avec `list()`
   * avant de réessayer après une erreur réseau.
   */
  async create(input: RefundCreateInput) {
    const { transactionId, paymentId, ...rest } = input;
    const id = paymentId ?? transactionId;
    if (!id) throw new ValidationError('paymentId is required');
    return this.mp.request('POST', '/refunds', { paymentId: id, ...rest });
  }
}

class BalancesResource {
  constructor(private mp: MoneyPulse) {}

  summary() {
    return this.mp.request('GET', '/balances/summary');
  }
}

class BillingPlansResource {
  constructor(private mp: MoneyPulse) {}

  create(input: BillingPlanInput) {
    return this.mp.request('POST', '/billing/plans', input);
  }
  list(query?: { includeInactive?: boolean }) {
    return this.mp.request('GET', '/billing/plans', undefined, query ? { includeInactive: query.includeInactive } : undefined);
  }
  deactivate(id: string) {
    return this.mp.request('DELETE', `/billing/plans/${encodeURIComponent(id)}`);
  }
}

class BillingCustomersResource {
  constructor(private mp: MoneyPulse) {}

  upsert(input: BillingCustomerInput) {
    return this.mp.request('POST', '/billing/customers', input);
  }
}

class BillingSubscriptionsResource {
  constructor(private mp: MoneyPulse) {}

  /** Retourne { subscription, invoice, checkoutUrl } -- checkoutUrl est le lien de paiement hébergé à présenter à l'utilisateur final (aucun débit automatique n'existe côté Money-Pulse). */
  create(input: { billingCustomerId: string; planCode: string }) {
    return this.mp.request('POST', '/billing/subscriptions', input);
  }
  /** atPeriodEnd (défaut true) : l'abonnement reste actif jusqu'à la fin de la période en cours plutôt que d'être coupé immédiatement. */
  cancel(id: string, opts?: { atPeriodEnd?: boolean; reason?: string }) {
    return this.mp.request('POST', `/billing/subscriptions/${encodeURIComponent(id)}/cancel`, opts ?? {});
  }
}

class BillingUsageResource {
  constructor(private mp: MoneyPulse) {}

  /** Enregistre un relevé d'usage (ex. commission sur une vente) qui sera agrégé à la prochaine facture de l'abonnement concerné. */
  record(input: BillingUsageInput) {
    return this.mp.request('POST', '/billing/usage', input);
  }
}

/** Facturation récurrente : abonnements + usage pour les utilisateurs finaux de votre application. */
class BillingResource {
  plans: BillingPlansResource;
  customers: BillingCustomersResource;
  subscriptions: BillingSubscriptionsResource;
  usage: BillingUsageResource;

  constructor(mp: MoneyPulse) {
    this.plans = new BillingPlansResource(mp);
    this.customers = new BillingCustomersResource(mp);
    this.subscriptions = new BillingSubscriptionsResource(mp);
    this.usage = new BillingUsageResource(mp);
  }
}

export class WebhooksHelper {
  /**
   * Vérifie la signature d'un webhook Money-Pulse.
   * En-tête : X-MoneyPulse-Signature = hex HMAC-SHA256(secret, corps brut).
   * Passez le corps BRUT reçu (Buffer ou chaîne), jamais un objet re-sérialisé.
   * Conseil : ignorez une livraison déjà traitée (en-tête X-MoneyPulse-Delivery-Id).
   */
  verifySignature(rawBody: string | Buffer | Uint8Array, signatureHeader: string | string[] | undefined | null, secret: string): boolean {
    if (!secret || !signatureHeader) return false;
    const header = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
    if (typeof header !== 'string' || !/^[0-9a-f]{64}$/i.test(header.trim())) return false;
    const computed = crypto.createHmac('sha256', secret).update(rawBody).digest();
    return crypto.timingSafeEqual(computed, Buffer.from(header.trim(), 'hex'));
  }

  /** Vérifie la signature puis renvoie l'événement décodé ; lève MoneyPulseError (code invalid_signature) sinon. */
  constructEvent<T = any>(rawBody: string | Buffer | Uint8Array, signatureHeader: string | string[] | undefined | null, secret: string): WebhookEvent<T> {
    if (!this.verifySignature(rawBody, signatureHeader, secret)) {
      throw new MoneyPulseError('Invalid webhook signature', 400, 'invalid_signature');
    }
    const text = typeof rawBody === 'string' ? rawBody : Buffer.from(rawBody).toString('utf8');
    const event = safeJson(text);
    if (!event || typeof event !== 'object') throw new MoneyPulseError('Invalid webhook payload', 400, 'invalid_payload');
    return event as WebhookEvent<T>;
  }
}

function assertSafeBaseUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new MoneyPulseError('baseUrl is not a valid URL', undefined, 'invalid_base_url'); }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new MoneyPulseError('baseUrl must use https (http is only allowed for localhost)', undefined, 'invalid_base_url');
  }
  return raw;
}
function errorMessage(json: any): string | undefined {
  if (!json || typeof json !== 'object') return undefined;
  if (typeof json.error === 'string') return json.error;
  if (json.error && typeof json.error.message === 'string') return json.error.message;
  if (typeof json.message === 'string') return json.message;
  return undefined;
}
function safeJson(t: string): any {
  try { return JSON.parse(t); } catch { return null; }
}
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
function backoff(attempt: number, base: number): number {
  return Math.min(base * Math.pow(2, attempt), 10_000);
}

export default MoneyPulse;
