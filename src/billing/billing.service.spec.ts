import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/auth.js', () => ({ auth: { api: { createUser: vi.fn() } } }));

import { calculatePlanAmountCents, BillingService } from './billing.service.js';
import { billingSignupsSchema } from '../database/migrations/023-billing-signups.js';

describe('billing plan amounts and Mercado Pago webhooks', () => {
  beforeEach(() => {
    vi.stubEnv('MERCADOPAGO_ACCESS_TOKEN', 'APP_USR-unit-test-token');
    vi.stubEnv('MERCADOPAGO_WEBHOOK_SECRET', 'unit-test-webhook-secret');
    vi.stubEnv('MERCADOPAGO_TEST_PAYER_EMAIL', 'buyer@testuser.com');
    vi.stubEnv('API_PUBLIC_URL', 'https://api.test.example');
    vi.stubEnv('FRONTEND_URL', 'https://front.test.example');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('uses server owned monthly amounts and the annual discount', () => {
    expect(calculatePlanAmountCents(3900, 20, 'monthly')).toBe(3900);
    expect(calculatePlanAmountCents(3900, 20, 'annual')).toBe(37440);
    expect(calculatePlanAmountCents(7900, 20, 'annual')).toBe(75840);
    expect(calculatePlanAmountCents(15900, 20, 'annual')).toBe(152640);
  });

  it('keeps the API available but disables checkout when the Mercado Pago token is invalid', async () => {
    vi.stubEnv('MERCADOPAGO_ACCESS_TOKEN', 'invalid-token');
    const query = vi.fn();
    const service = new BillingService({ query, transaction: vi.fn() } as never);
    expect(() => service.onModuleInit()).not.toThrow();
    await expect(service.createSignup({} as never)).rejects.toMatchObject({ status: 503 });
    expect(query).not.toHaveBeenCalled();
  });

  it('accepts the APP_USR format used by Mercado Pago test credentials', async () => {
    const query = vi.fn();
    const service = new BillingService({ query, transaction: vi.fn() } as never);
    expect(() => service.onModuleInit()).not.toThrow();
    await expect(service.createSignup({} as never)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it('creates hosted checkout for the configured test buyer, not the FllaMoney account email', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const service = new BillingService({ query, transaction: vi.fn() } as never);
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(typeof init?.body).toBe('string');
      const body = JSON.parse(init?.body as string) as { payer_email: string };
      expect(body.payer_email).toBe('buyer@testuser.com');
      return { ok: true, status: 200, json: async () => ({ id: 'subscription-1', init_point: 'https://www.mercadopago.com/checkout/test' }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    const create = (service as unknown as { createProviderSubscription: (id: string, plan: { id: string; name: string; monthly_amount_cents: number; annual_discount_percent: number; features: string[] }, cycle: 'monthly' | 'annual') => Promise<string> }).createProviderSubscription.bind(service);
    await expect(create('signup-1', { id: 'essencial', name: 'Essencial', monthly_amount_cents: 3900, annual_discount_percent: 20, features: [] }, 'monthly')).resolves.toBe('https://www.mercadopago.com/checkout/test');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('does not provision access from an authorized subscription with an unapproved first charge', async () => {
    const signup = { id: '11111111-1111-4111-8111-111111111111', user_id: 'user-1', email: 'owner@example.test', customer_name: 'Empresa Teste', document_number: '11222333000181', plan_id: 'essencial', billing_cycle: 'monthly', status: 'pending', tenant_id: null, mercadopago_preapproval_id: 'subscription-1' };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM billing_signups WHERE mercadopago_preapproval_id')) return { rows: [signup] };
      if (sql.includes('FROM billing_plans')) return { rows: [{ id: 'essencial', name: 'Essencial', monthly_amount_cents: 3900, annual_discount_percent: 20, features: [] }] };
      return { rows: [] };
    });
    const transaction = vi.fn();
    const database = { query, transaction } as never;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      const path = String(url);
      const data = path.endsWith('/authorized_payments/charge-1')
        ? { preapproval_id: 'subscription-1', payment: { id: 'payment-1', status: 'pending' } }
        : { id: 'payment-1', status: 'pending', transaction_amount: 39, currency_id: 'BRL' };
      return { ok: true, status: 200, json: async () => data };
    }));
    const service = new BillingService(database);
    const requestId = 'request-1';
    const dataId = 'charge-1';
    const ts = '1730000000000';
    const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
    const signature = `ts=${ts},v1=${createHmac('sha256', 'unit-test-webhook-secret').update(manifest).digest('hex')}`;
    await service.handleWebhook(signature, requestId, dataId, { type: 'subscription_authorized_payment', action: 'updated' });
    expect(transaction).not.toHaveBeenCalled();
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO tenants'))).toBe(false);
  });

  it('processes a repeated approved webhook without provisioning a second tenant', async () => {
    const signup = { id: '11111111-1111-4111-8111-111111111111', user_id: 'user-1', email: 'owner@example.test', customer_name: 'Empresa Teste', document_number: '11222333000181', plan_id: 'essencial', billing_cycle: 'monthly', status: 'pending', tenant_id: null, mercadopago_preapproval_id: 'subscription-1' };
    let currentStatus = 'pending';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM billing_signups WHERE mercadopago_preapproval_id')) return { rows: [{ ...signup, status: currentStatus }] };
      if (sql.includes('FROM billing_plans')) return { rows: [{ id: 'essencial', name: 'Essencial', monthly_amount_cents: 3900, annual_discount_percent: 20, features: [] }] };
      return { rows: [] };
    });
    const tenantInserts: string[] = [];
    const transactionQuery = vi.fn(async (sql: string) => {
      if (sql.includes('FROM billing_signups WHERE id=$1 FOR UPDATE')) return { rows: [{ ...signup, status: currentStatus }] };
      if (sql.includes('INSERT INTO tenants')) tenantInserts.push(sql);
      if (sql.includes("UPDATE billing_signups SET status='active'")) currentStatus = 'active';
      return { rows: [] };
    });
    const transaction = vi.fn(async (work: (client: { query: typeof transactionQuery }) => Promise<unknown>) => work({ query: transactionQuery }));
    const service = new BillingService({ query, transaction } as never);
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      const path = String(url);
      const data = path.endsWith('/authorized_payments/charge-1')
        ? { preapproval_id: 'subscription-1', payment: { id: 'payment-1' } }
        : { id: 'payment-1', status: 'approved', transaction_amount: 39, currency_id: 'BRL' };
      return { ok: true, status: 200, json: async () => data };
    }));
    const requestId = 'request-1';
    const dataId = 'charge-1';
    const ts = '1730000000001';
    const signature = `ts=${ts},v1=${createHmac('sha256', 'unit-test-webhook-secret').update(`id:${dataId};request-id:${requestId};ts:${ts};`).digest('hex')}`;
    await service.handleWebhook(signature, requestId, dataId, { type: 'subscription_authorized_payment', action: 'updated' });
    await service.handleWebhook(signature, requestId, dataId, { type: 'subscription_authorized_payment', action: 'updated' });
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(tenantInserts).toHaveLength(1);
    expect(query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO billing_subscription_events')).length).toBe(2);
  });

  it('persists webhook delivery idempotency and provider payment uniqueness at the database boundary', () => {
    expect(billingSignupsSchema).toContain('event_key TEXT PRIMARY KEY');
    expect(billingSignupsSchema).toContain('provider_payment_id TEXT NOT NULL UNIQUE');
  });
});
