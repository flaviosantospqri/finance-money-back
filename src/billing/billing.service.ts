import { BadRequestException, ConflictException, Injectable, Logger, OnModuleInit, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { auth } from '../auth/auth.js';
import { DatabaseService } from '../database/database.service.js';

type PlanId = string;
type BillingCycle = 'monthly' | 'annual';
type PlanRow = { id: string; name: string; monthly_amount_cents: number; annual_discount_percent: number; features: string[] };
type SignupInput = {
  planId: PlanId; billingCycle: BillingCycle; name: string; document: string; phone: string;
  email: string; usageProfile: string; password?: string;
  address: { postalCode: string; street: string; number: string; complement?: string; neighborhood: string; city: string; state: string };
};
type SignupRow = { id: string; user_id: string | null; email: string; customer_name: string; document_number: string; plan_id: PlanId; billing_cycle: BillingCycle; status: string; tenant_id: string | null; mercadopago_preapproval_id: string | null; mercadopago_init_point?: string | null };
type ProviderSubscription = { id: string; status: string; external_reference?: string; init_point?: string; payer_email?: string };
type AuthorizedPayment = { id?: number | string; preapproval_id?: string; payment?: { id?: number | string; status?: string; transaction_amount?: number; currency_id?: string } };
type ProviderPayment = { id: string | number; status: string; transaction_amount: number; currency_id: string; external_reference?: string };

const createUser = (input: { body: { email: string; name: string; password: string; role: 'user'; data: Record<string, unknown> } }) => (auth.api as unknown as {
  createUser: (args: typeof input) => Promise<{ user: { id: string } }>;
}).createUser(input);

export function calculatePlanAmountCents(monthlyAmountCents: number, annualDiscountPercent: number, cycle: BillingCycle): number {
  if (!Number.isInteger(monthlyAmountCents) || monthlyAmountCents <= 0 || !Number.isInteger(annualDiscountPercent) || annualDiscountPercent < 0 || annualDiscountPercent > 80) throw new BadRequestException('Preço de plano inválido.');
  return cycle === 'annual' ? Math.round(monthlyAmountCents * 12 * (100 - annualDiscountPercent) / 100) : monthlyAmountCents;
}

export function verifyMercadoPagoSignature(signature: string | undefined, requestId: string | undefined, dataId: string | undefined, secret: string): boolean {
  if (!signature || !requestId || !dataId || !secret) return false;
  const values = Object.fromEntries(signature.split(',').map(part => {
    const index = part.indexOf('=');
    return index > 0 ? [part.slice(0, index).trim(), part.slice(index + 1).trim()] : ['', ''];
  }));
  const ts = values.ts;
  const v1 = values.v1;
  if (!ts || !v1 || !/^[a-f\d]{64}$/i.test(v1) || !/^\d+$/.test(ts)) return false;
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const expected = createHmac('sha256', secret).update(manifest).digest();
  const received = Buffer.from(v1, 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

@Injectable()
export class BillingService implements OnModuleInit {
  private readonly logger = new Logger(BillingService.name);
  private readonly accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN ?? '';
  private readonly webhookSecret = process.env.MERCADOPAGO_WEBHOOK_SECRET ?? '';
  private readonly testPayerEmail = process.env.MERCADOPAGO_TEST_PAYER_EMAIL ?? '';
  private readonly apiPublicUrl = process.env.API_PUBLIC_URL ?? '';
  private readonly frontendUrl = process.env.FRONTEND_URL ?? '';
  private unavailableReason: string | null = null;

  constructor(private readonly database: DatabaseService) {}

  onModuleInit() {
    const configured = [this.accessToken, this.webhookSecret, this.testPayerEmail, this.apiPublicUrl, this.frontendUrl].filter(Boolean).length;
    if (configured === 0) {
      this.unavailableReason = 'A contratação está desabilitada. Configure as credenciais de teste do Mercado Pago, o e-mail do comprador de teste e as URLs públicas.';
      this.logger.warn(this.unavailableReason);
      return;
    }
    if (configured !== 5) {
      this.unavailableReason = 'Configuração incompleta do Mercado Pago. Configure o Access Token da conta vendedora de teste, MERCADOPAGO_WEBHOOK_SECRET, MERCADOPAGO_TEST_PAYER_EMAIL (comprador de teste), API_PUBLIC_URL e FRONTEND_URL.';
      this.logger.error(this.unavailableReason);
      return;
    }
    if (!this.accessToken.startsWith('APP_USR-')) {
      this.unavailableReason = 'Contratação desabilitada: o Access Token precisa estar no formato APP_USR. Copie a credencial do ambiente de teste do Mercado Pago.';
      this.logger.error(this.unavailableReason);
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.testPayerEmail)) {
      this.unavailableReason = 'MERCADOPAGO_TEST_PAYER_EMAIL deve ser o e-mail de uma conta compradora de teste do Mercado Pago.';
      this.logger.error(this.unavailableReason);
      return;
    }
    for (const [name, value] of [['API_PUBLIC_URL', this.apiPublicUrl], ['FRONTEND_URL', this.frontendUrl]] as const) {
      let url: URL;
      try { url = new URL(value); } catch {
        this.unavailableReason = `${name} deve ser uma URL válida.`;
        this.logger.error(this.unavailableReason);
        return;
      }
      if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
        this.unavailableReason = `${name} deve usar HTTPS fora do ambiente local.`;
        this.logger.error(this.unavailableReason);
        return;
      }
    }
    this.logger.log('Billing habilitado com Access Token APP_USR e comprador de teste configurados.');
  }

  async listPlans() {
    const result = await this.database.query<PlanRow>('SELECT id,name,monthly_amount_cents,annual_discount_percent,features FROM billing_plans WHERE active=TRUE ORDER BY monthly_amount_cents,id');
    return result.rows.map(plan => ({ id: plan.id, name: plan.name, monthlyAmountCents: Number(plan.monthly_amount_cents), annualDiscountPercent: Number(plan.annual_discount_percent), annualAmountCents: calculatePlanAmountCents(Number(plan.monthly_amount_cents), Number(plan.annual_discount_percent), 'annual'), features: plan.features, currency: 'BRL' }));
  }

  /** Read-only check for platform operators. Never returns provider account data or secrets. */
  async providerHealth() {
    const configuration = {
      accessToken: Boolean(this.accessToken),
      webhookSecret: Boolean(this.webhookSecret),
      testPayerEmail: Boolean(this.testPayerEmail),
      apiPublicUrl: Boolean(this.apiPublicUrl),
      frontendUrl: Boolean(this.frontendUrl),
      billingEnabled: this.unavailableReason === null,
    };
    if (this.unavailableReason) return { status: 'configuration_incomplete', configuration };
    try {
      const response = await fetch('https://api.mercadopago.com/users/me', {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal: AbortSignal.timeout(12_000),
      });
      if (response.ok) return { status: 'connected', configuration };
      if (response.status === 401 || response.status === 403) return { status: 'credentials_rejected', configuration };
      if (response.status >= 500) return { status: 'provider_unavailable', configuration };
      return { status: 'provider_request_rejected', configuration };
    } catch {
      return { status: 'provider_unavailable', configuration };
    }
  }

  async createSignup(input: SignupInput, sessionUser?: { id: string; email: string; twoFactorEnabled?: boolean }) {
    this.assertConfigured();
    const normalized = this.validateSignup(input);
    const planResult = await this.database.query<PlanRow>('SELECT id,name,monthly_amount_cents,annual_discount_percent,features FROM billing_plans WHERE id=$1 AND active=TRUE LIMIT 1', [normalized.planId]);
    const selectedPlan = planResult.rows[0];
    if (!selectedPlan) throw new BadRequestException('O plano selecionado não está disponível. Atualize a página e tente novamente.');
    const found = await this.database.query<{ id: string; email: string; name: string }>('SELECT id,email,name FROM "user" WHERE LOWER(email)=LOWER($1) LIMIT 1', [normalized.email]);
    let userId = sessionUser?.id;
    if (found.rows[0]) {
      if (!sessionUser || found.rows[0].id !== sessionUser.id || found.rows[0].email.toLowerCase() !== normalized.email || !sessionUser.twoFactorEnabled) {
        throw new ConflictException({ code: 'identity_exists', message: 'Este e-mail já pertence a uma conta. Entre nela, conclua o MFA e retorne para continuar a contratação.' });
      }
      userId = found.rows[0].id;
    } else {
      if (!normalized.password) throw new BadRequestException('Informe uma senha para criar a conta.');
      this.validatePassword(normalized.password);
    }

    const pending = await this.database.query<SignupRow>(`SELECT id,user_id,email,customer_name,document_number,plan_id,billing_cycle,status,tenant_id,mercadopago_preapproval_id,mercadopago_init_point
      FROM billing_signups WHERE LOWER(email)=LOWER($1) AND status IN ('pending_payment','pending') ORDER BY created_at DESC LIMIT 1`, [normalized.email]);
    if (pending.rows[0]) {
      const existing = pending.rows[0];
      if (!sessionUser || existing.user_id !== sessionUser.id || !sessionUser.twoFactorEnabled) throw new ConflictException({ code: 'pending_signup_exists', message: 'Já existe uma adesão pendente para este e-mail. Entre na conta autenticada para retomar o checkout.' });
      const resumeToken = randomBytes(32).toString('hex');
      const existingPlanResult = await this.database.query<PlanRow>('SELECT id,name,monthly_amount_cents,annual_discount_percent,features FROM billing_plans WHERE id=$1 LIMIT 1', [existing.plan_id]);
      const existingPlan = existingPlanResult.rows[0];
      if (!existingPlan) throw new ServiceUnavailableException('O plano desta adesão pendente não está mais disponível.');
      const amountCents = calculatePlanAmountCents(Number(existingPlan.monthly_amount_cents), Number(existingPlan.annual_discount_percent), existing.billing_cycle);
      const checkoutUrl = existing.mercadopago_init_point ?? await this.createProviderSubscription(existing.id, existingPlan, existing.billing_cycle);
      await this.database.query('UPDATE billing_signups SET resume_token_hash=$2,updated_at=NOW() WHERE id=$1', [existing.id, createHash('sha256').update(resumeToken).digest('hex')]);
      return { signupId: existing.id, resumeToken, checkoutUrl, status: existing.status, amountCents, currency: 'BRL' };
    }

    const signupId = randomUUID();
    const resumeToken = randomBytes(32).toString('hex');
    const resumeHash = createHash('sha256').update(resumeToken).digest('hex');
    const doc = normalized.document.replace(/\D/g, '');
    if (!userId) {
      try {
        const created = await createUser({ body: { email: normalized.email, name: normalized.name, password: normalized.password!, role: 'user', data: {} } });
        userId = created.user.id;
      } catch {
        throw new ConflictException({ code: 'identity_exists', message: 'Este e-mail já pertence a uma conta. Entre nela para continuar a contratação.' });
      }
    }

    await this.database.query(`INSERT INTO billing_signups
      (id,resume_token_hash,plan_id,billing_cycle,customer_name,document_number,phone,email,usage_profile,address,user_id,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,'pending_payment')`,
    [signupId, resumeHash, normalized.planId, normalized.billingCycle, normalized.name, doc, normalized.phone.replace(/\D/g, ''), normalized.email, normalized.usageProfile, JSON.stringify(normalized.address), userId]);
    const totalCents = calculatePlanAmountCents(Number(selectedPlan.monthly_amount_cents), Number(selectedPlan.annual_discount_percent), normalized.billingCycle);
    const checkoutUrl = await this.createProviderSubscription(signupId, selectedPlan, normalized.billingCycle);
    return { signupId, resumeToken, checkoutUrl, status: 'pending', amountCents: totalCents, currency: 'BRL' };
  }

  private async createProviderSubscription(signupId: string, plan: PlanRow, cycle: BillingCycle) {
    const totalCents = calculatePlanAmountCents(Number(plan.monthly_amount_cents), Number(plan.annual_discount_percent), cycle);
    const backUrl = new URL('/contract/return', this.frontendUrl);
    backUrl.searchParams.set('signup', signupId);
    const provider = await this.providerRequest<ProviderSubscription>('/preapproval', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': signupId },
      body: JSON.stringify({
        reason: `${plan.name} - FllaMoney`,
        payer_email: this.testPayerEmail,
        external_reference: signupId,
        status: 'pending',
        back_url: backUrl.toString(),
        auto_recurring: { frequency: cycle === 'annual' ? 12 : 1, frequency_type: 'months', transaction_amount: totalCents / 100, currency_id: 'BRL' },
      }),
    });
    if (!provider.id || !provider.init_point) throw new ServiceUnavailableException('O Mercado Pago não retornou o endereço de checkout da assinatura.');
    await this.database.query(`UPDATE billing_signups SET mercadopago_preapproval_id=$2,mercadopago_init_point=$3,status='pending',updated_at=NOW() WHERE id=$1`, [signupId, provider.id, provider.init_point]);
    await this.database.query(`INSERT INTO billing_subscriptions (signup_id,provider_subscription_id,plan_id,billing_cycle,status)
      VALUES ($1,$2,$3,$4,'pending') ON CONFLICT(signup_id) DO UPDATE SET provider_subscription_id=EXCLUDED.provider_subscription_id,plan_id=EXCLUDED.plan_id,billing_cycle=EXCLUDED.billing_cycle,updated_at=NOW()`, [signupId, provider.id, plan.id, cycle]);
    return provider.init_point;
  }

  async status(signupId: string, resumeToken: string) {
    const signup = await this.getAuthorizedSignup(signupId, resumeToken);
    if (signup.status !== 'active' && signup.mercadopago_preapproval_id) await this.reconcileSubscription(signup);
    const latest = await this.database.query<SignupRow>('SELECT id,user_id,email,customer_name,plan_id,billing_cycle,status,tenant_id,mercadopago_preapproval_id FROM billing_signups WHERE id=$1', [signupId]);
    const row = latest.rows[0];
    if (!row) throw new UnauthorizedException('Adesão não encontrada.');
    return { status: row.status, tenantReady: row.status === 'active', planId: row.plan_id, billingCycle: row.billing_cycle };
  }

  async statusForUser(userId: string) {
    const result = await this.database.query<SignupRow>(`SELECT id,user_id,email,customer_name,plan_id,billing_cycle,status,tenant_id,mercadopago_preapproval_id
      FROM billing_signups WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [userId]);
    const signup = result.rows[0];
    if (!signup) return { status: 'none', tenantReady: false };
    let reconciliationAvailable = true;
    if (signup.status !== 'active' && signup.mercadopago_preapproval_id) {
      try { await this.reconcileSubscription(signup); }
      catch { reconciliationAvailable = false; }
    }
    const latest = await this.database.query<SignupRow>('SELECT id,user_id,email,customer_name,plan_id,billing_cycle,status,tenant_id,mercadopago_preapproval_id FROM billing_signups WHERE id=$1 LIMIT 1', [signup.id]);
    const row = latest.rows[0];
    return { status: row?.status ?? signup.status, tenantReady: row?.status === 'active' && Boolean(row.tenant_id), planId: signup.plan_id, billingCycle: signup.billing_cycle, reconciliationAvailable };
  }

  async handleWebhook(signature: string | undefined, requestId: string | undefined, dataId: string | undefined, body: Record<string, unknown>) {
    this.assertConfigured();
    if (!verifyMercadoPagoSignature(signature, requestId, dataId, this.webhookSecret)) throw new UnauthorizedException('Assinatura do webhook do Mercado Pago inválida.');
    const typeValue = body.type ?? body.topic;
    const type = typeof typeValue === 'string' ? typeValue : 'unknown';
    const resourceId = String(dataId ?? '');
    if (!resourceId || !['subscription_preapproval', 'subscription_authorized_payment', 'payment'].includes(type)) return { received: true, ignored: true };
    const action = typeof body.action === 'string' ? body.action : '';
    const eventKey = `${type}:${resourceId}:${action}`;
    await this.database.query(`INSERT INTO billing_subscription_events(event_key,event_type,resource_id)
      VALUES ($1,$2,$3) ON CONFLICT (event_key) DO NOTHING`, [eventKey, type, resourceId]);
    try {
      const signupId = type === 'subscription_authorized_payment'
        ? await this.reconcileAuthorizedPayment(resourceId)
        : type === 'payment'
          ? await this.reconcileDirectPayment(resourceId)
          : await this.reconcilePreapproval(resourceId);
      await this.database.query("UPDATE billing_subscription_events SET signup_id=$2,outcome='processed',processed_at=NOW() WHERE event_key=$1", [eventKey, signupId]);
      return { received: true };
    } catch (error) {
      await this.database.query("UPDATE billing_subscription_events SET outcome='failed' WHERE event_key=$1", [eventKey]).catch(() => undefined);
      throw error;
    }
  }

  private async reconcileSubscription(signup: SignupRow) {
    if (!signup.mercadopago_preapproval_id) return;
    const subscription = await this.providerRequest<ProviderSubscription>(`/preapproval/${encodeURIComponent(signup.mercadopago_preapproval_id)}`);
    if (subscription.external_reference !== signup.id) throw new UnauthorizedException('A assinatura consultada não corresponde à adesão.');
    if (subscription.status === 'cancelled') {
      await this.database.query("UPDATE billing_signups SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status <> 'active'", [signup.id]);
      await this.database.query("UPDATE billing_subscriptions SET status='cancelled',updated_at=NOW() WHERE signup_id=$1", [signup.id]);
    }
    if (subscription.status === 'authorized') {
      const search = await this.providerRequest<{ results?: Array<{ id: string | number; payment?: { id?: string | number } }> }>(`/authorized_payments/search?preapproval_id=${encodeURIComponent(subscription.id)}&limit=20`);
      for (const item of search.results ?? []) if (item.id) await this.reconcileAuthorizedPayment(String(item.id));
    }
  }

  private async reconcilePreapproval(id: string): Promise<string | null> {
    const provider = await this.providerRequest<ProviderSubscription>(`/preapproval/${encodeURIComponent(id)}`);
    const signup = await this.findSignupByPreapproval(id);
    if (!signup || provider.external_reference !== signup.id) return null;
    if (provider.status === 'cancelled') {
      await this.database.query("UPDATE billing_signups SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status <> 'active'", [signup.id]);
      await this.database.query("UPDATE billing_subscriptions SET status='cancelled',updated_at=NOW() WHERE signup_id=$1", [signup.id]);
    }
    // An authorized preapproval is not proof that the initial charge was approved.
    if (provider.status === 'authorized') {
      const search = await this.providerRequest<{ results?: Array<{ id: string | number }> }>(`/authorized_payments/search?preapproval_id=${encodeURIComponent(id)}&limit=20`);
      for (const item of search.results ?? []) await this.reconcileAuthorizedPayment(String(item.id));
    }
    return signup.id;
  }

  private async reconcileAuthorizedPayment(id: string): Promise<string | null> {
    const authorized = await this.providerRequest<AuthorizedPayment>(`/authorized_payments/${encodeURIComponent(id)}`);
    if (!authorized.preapproval_id || !authorized.payment?.id) return null;
    const signup = await this.findSignupByPreapproval(authorized.preapproval_id);
    if (!signup) return null;
    const payment = await this.providerRequest<ProviderPayment>(`/v1/payments/${encodeURIComponent(String(authorized.payment.id))}`);
    await this.confirmPayment(signup, payment, authorized.preapproval_id);
    return signup.id;
  }

  private async reconcileDirectPayment(id: string): Promise<string | null> {
    const payment = await this.providerRequest<ProviderPayment>(`/v1/payments/${encodeURIComponent(id)}`);
    const signup = payment.external_reference ? await this.findSignup(payment.external_reference) : null;
    if (!signup || !signup.mercadopago_preapproval_id) return null;
    await this.confirmPayment(signup, payment, signup.mercadopago_preapproval_id);
    return signup.id;
  }

  private async confirmPayment(signup: SignupRow, payment: ProviderPayment, preapprovalId: string) {
    if (signup.mercadopago_preapproval_id !== preapprovalId || payment.currency_id !== 'BRL') return;
    const plan = await this.database.query<PlanRow>('SELECT id,name,monthly_amount_cents,annual_discount_percent,features FROM billing_plans WHERE id=$1 LIMIT 1', [signup.plan_id]);
    if (!plan.rows[0]) return;
    const expectedCents = calculatePlanAmountCents(Number(plan.rows[0].monthly_amount_cents), Number(plan.rows[0].annual_discount_percent), signup.billing_cycle);
    if (!Number.isFinite(payment.transaction_amount)) return;
    const actualCents = Math.round(payment.transaction_amount * 100);
    await this.database.query(`INSERT INTO billing_payments(signup_id,provider_payment_id,provider_status,amount_cents,currency,details)
      VALUES ($1,$2,$3,$4,'BRL',jsonb_build_object('statusDetail',$5))
      ON CONFLICT(provider_payment_id) DO UPDATE SET provider_status=EXCLUDED.provider_status,amount_cents=EXCLUDED.amount_cents,details=EXCLUDED.details`, [signup.id, String(payment.id), payment.status, actualCents, payment.status]);
    if (payment.status !== 'approved' || actualCents !== expectedCents) {
      if (signup.status !== 'active' && ['rejected', 'cancelled'].includes(payment.status)) {
        await this.database.query("UPDATE billing_signups SET status=$2,updated_at=NOW() WHERE id=$1 AND status <> 'active'", [signup.id, payment.status === 'cancelled' ? 'cancelled' : 'rejected']);
        await this.database.query("UPDATE billing_subscriptions SET status=$2,updated_at=NOW() WHERE signup_id=$1", [signup.id, payment.status]);
      }
      return;
    }
    await this.database.transaction(async client => {
      const locked = await client.query<SignupRow>(`SELECT id,user_id,email,customer_name,plan_id,billing_cycle,status,tenant_id,mercadopago_preapproval_id
        ,document_number FROM billing_signups WHERE id=$1 FOR UPDATE`, [signup.id]);
      const current = locked.rows[0];
      if (!current || !current.user_id || current.status === 'active') return;
      const tenantId = randomUUID();
      const slugBase = current.customer_name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 74) || 'fllamoney';
      const cnpj = current.document_number.length === 14 ? current.document_number : null;
      await client.query('INSERT INTO tenants(id,name,legal_name,cnpj,slug) VALUES ($1,$2,$2,$3,$4)', [tenantId, current.customer_name, cnpj, `${slugBase}-${tenantId.slice(0, 8)}`]);
      await client.query(`INSERT INTO tenant_roles(tenant_id,id,name,description,is_system) VALUES
        ($1,'tenant_admin','Administrador','Administra usuários e dados deste tenant.',TRUE),
        ($1,'tenant_user','Usuário','Acesso financeiro conforme permissões concedidas.',TRUE)`, [tenantId]);
      await client.query(`INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_id)
        SELECT $1,CASE role_id WHEN 'admin' THEN 'tenant_admin' ELSE 'tenant_user' END,permission_id
        FROM rbac_role_permissions WHERE role_id IN ('admin','user') ON CONFLICT DO NOTHING`, [tenantId]);
      await client.query(`INSERT INTO tenant_memberships(tenant_id,user_id,display_name,role_id,status,revoked_at)
        VALUES ($1,$2,$3,'tenant_admin','active',NULL)`, [tenantId, current.user_id, current.customer_name]);
      await client.query(`INSERT INTO tenant_audit_log(actor_id,tenant_id,action,outcome,details)
        VALUES (NULL,$1,'billing.tenant_provisioned','success',jsonb_build_object('signupId',$2,'provider','mercadopago'))`, [tenantId, current.id]);
      await client.query(`INSERT INTO billing_subscriptions(signup_id,tenant_id,provider_subscription_id,plan_id,billing_cycle,status)
        VALUES ($1,$2,$3,$4,$5,'authorized') ON CONFLICT(signup_id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id,status='authorized',updated_at=NOW()`, [current.id, tenantId, preapprovalId, current.plan_id, current.billing_cycle]);
      await client.query("UPDATE billing_signups SET status='active',tenant_id=$2,updated_at=NOW() WHERE id=$1", [current.id, tenantId]);
    });
  }

  private async getAuthorizedSignup(id: string, token: string): Promise<SignupRow> {
    if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[a-f0-9]{64}$/i.test(token)) throw new UnauthorizedException('Token de adesão inválido.');
    const result = await this.database.query<SignupRow & { resume_token_hash: string }>(`SELECT id,user_id,email,customer_name,plan_id,billing_cycle,status,tenant_id,mercadopago_preapproval_id,resume_token_hash FROM billing_signups WHERE id=$1 LIMIT 1`, [id]);
    const row = result.rows[0];
    if (!row) throw new UnauthorizedException('Adesão não encontrada.');
    const expected = Buffer.from(row.resume_token_hash, 'hex');
    const actual = createHash('sha256').update(token).digest();
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new UnauthorizedException('Token de adesão inválido.');
    return row;
  }

  private async findSignup(id: string) { return (await this.database.query<SignupRow>('SELECT id,user_id,email,customer_name,plan_id,billing_cycle,status,tenant_id,mercadopago_preapproval_id FROM billing_signups WHERE id=$1 LIMIT 1', [id])).rows[0] ?? null; }
  private async findSignupByPreapproval(id: string) { return (await this.database.query<SignupRow>('SELECT id,user_id,email,customer_name,plan_id,billing_cycle,status,tenant_id,mercadopago_preapproval_id FROM billing_signups WHERE mercadopago_preapproval_id=$1 LIMIT 1', [id])).rows[0] ?? null; }

  private async providerRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.accessToken}`);
    headers.set('Content-Type', 'application/json');
    const response = await fetch(`https://api.mercadopago.com${path}`, { ...init, headers, signal: AbortSignal.timeout(12_000) });
    if (!response.ok) {
      const providerError = await response.json().catch(() => ({})) as { message?: string };
      throw new ServiceUnavailableException(response.status >= 500 ? 'Mercado Pago temporariamente indisponível.' : `Mercado Pago recusou a solicitação${providerError.message ? `: ${providerError.message}` : '.'}`);
    }
    return await response.json() as T;
  }

  private assertConfigured() {
    if (this.unavailableReason) throw new ServiceUnavailableException(this.unavailableReason);
  }

  private validateSignup(input: SignupInput): SignupInput & { name: string; email: string; document: string; phone: string } {
    if (!input || typeof input.planId !== 'string' || !/^[a-z0-9_-]{2,40}$/i.test(input.planId) || !['monthly', 'annual'].includes(input.billingCycle)) throw new BadRequestException('Selecione um plano e ciclo válidos.');
    const name = String(input.name ?? '').trim();
    const email = String(input.email ?? '').trim().toLowerCase();
    const document = String(input.document ?? '').replace(/\D/g, '');
    const phone = String(input.phone ?? '').replace(/\D/g, '');
    if (name.length < 2 || name.length > 160) throw new BadRequestException('Informe um nome ou razão social válido.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new BadRequestException('Informe um e-mail válido.');
    if (![11, 14].includes(document.length) || !this.isValidBrazilianDocument(document)) throw new BadRequestException('Informe um CPF ou CNPJ válido.');
    if (phone.length < 10 || phone.length > 13) throw new BadRequestException('Informe um WhatsApp com DDD.');
    if (!['pessoal', 'empresa', 'contador'].includes(input.usageProfile)) throw new BadRequestException('Selecione como pretende usar o FllaMoney.');
    const address = input.address;
    if (!address || [address.postalCode, address.street, address.number, address.complement ?? '', address.neighborhood, address.city, address.state].some(value => typeof value !== 'string')) throw new BadRequestException('Complete os campos obrigatórios do endereço para correspondência.');
    if (address.postalCode.replace(/\D/g, '').length !== 8 || address.street.trim().length < 2 || address.street.length > 160 || !address.number.trim() || address.number.length > 20 || address.neighborhood.trim().length < 2 || address.neighborhood.length > 100 || address.city.trim().length < 2 || address.city.length > 100 || !/^[A-Za-z]{2}$/.test(address.state)) throw new BadRequestException('Complete os campos obrigatórios do endereço para correspondência.');
    return { ...input, name, email, document, phone, address: { ...address, postalCode: address.postalCode.replace(/\D/g, ''), state: address.state.toUpperCase() } };
  }

  private validatePassword(password: string) {
    if (typeof password !== 'string' || password.length < 8 || password.length > 128 || !/[A-Za-zÀ-ÖØ-öø-ÿ]/.test(password) || !/\d/.test(password) || !/[^A-Za-zÀ-ÖØ-öø-ÿ\d\s]/.test(password)) throw new BadRequestException('A senha precisa ter 8 caracteres, letras, números e símbolos.');
  }

  private isValidBrazilianDocument(document: string) {
    if (/^(\d)\1+$/.test(document)) return false;
    const digits = document.split('').map(Number);
    const check = (length: number, weights: number[]) => {
      const sum = digits.slice(0, length).reduce((total, digit, index) => total + digit * weights[index], 0);
      const remainder = sum % 11;
      return (remainder < 2 ? 0 : 11 - remainder) === digits[length];
    };
    if (document.length === 11) return check(9, [10,9,8,7,6,5,4,3,2]) && check(10, [11,10,9,8,7,6,5,4,3,2]);
    return check(12, [5,4,3,2,9,8,7,6,5,4,3,2]) && check(13, [6,5,4,3,2,9,8,7,6,5,4,3,2]);
  }
}
