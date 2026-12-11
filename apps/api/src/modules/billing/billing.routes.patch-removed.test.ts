/**
 * Phase 1A — member-facing `PATCH /api/billing` is removed.
 *
 * That route wrote `plan_type` / `status` / `billing_cycle` from the request body onto the
 * caller's active subscription row, guarded only by authentication. Any signed-in member could
 * send `{ "plan_type": "pro" }` and receive THRIVE entitlements without paying.
 *
 * These tests mount the REAL `billingRoutes` and REAL services on a bare Fastify instance. Only the
 * edges are faked: Prisma (an in-memory mock), the Stripe SDK client (jest fns, so no network call
 * is ever made), the email transport, and the auth decorators. They prove:
 *   - every PATCH on the billing root answers 404 and never reaches the database;
 *   - plan and status cannot be changed through it, and entitlements stay identical;
 *   - the legitimate billing routes (read, checkout, portal, cancel, webhook, admin) still resolve.
 */

const mockPrisma = {
  subscriptions: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
  },
  profiles: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  stripe_webhook_events: {
    create: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  $transaction: jest.fn(),
};

jest.mock('../../lib/prisma', () => ({
  __esModule: true,
  default: mockPrisma,
}));

const mockStripe = {
  checkout: { sessions: { create: jest.fn(), retrieve: jest.fn(), list: jest.fn() } },
  billingPortal: { sessions: { create: jest.fn() } },
  customers: { create: jest.fn() },
  subscriptions: { retrieve: jest.fn(), update: jest.fn(), list: jest.fn() },
  invoices: { retrieve: jest.fn(), update: jest.fn(), list: jest.fn() },
  webhooks: { constructEvent: jest.fn() },
};

jest.mock('../../config/stripe', () => ({ stripe: mockStripe }));

jest.mock('../email/email.service', () => ({
  emailService: { sendEmail: jest.fn() },
}));

import Fastify, { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { billingRoutes } from './billing.routes';
import * as billingBarrel from './index';
import { invalidateUserSubscriptionCache } from './services/subscription.service';
import { getMembershipEntitlements } from '../entitlements';

const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
const FAR_FUTURE = new Date('2099-01-01T00:00:00.000Z');

type TestUser = { sub: string; email: string; role: string };
let currentUser: TestUser | null;

function memberUser(): TestUser {
  return { sub: MEMBER_ID, email: 'member@example.test', role: 'user' };
}

function trialRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'local-trial-row',
    user_id: MEMBER_ID,
    org_id: null,
    stripe_sub_id: null,
    plan_type: 'trial',
    status: 'active',
    billing_cycle: 'monthly',
    amount: null,
    payment_method: null,
    start_date: new Date('2026-12-01T00:00:00.000Z'),
    end_date: FAR_FUTURE,
    next_billing_at: null,
    stripe_synced_at: null,
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  };
}

const memberProfile = {
  id: MEMBER_ID,
  stripe_customer_id: 'cus_test_member',
  credits: 30,
  credits_seconds: 1800,
  purchased_credits: 0,
  purchased_credits_seconds: 0,
};

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.decorateRequest('user', null);
  app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!currentUser) return reply.code(401).send({ error: 'Unauthorized' });
    (request as any).user = currentUser;
  });
  app.decorate('authorize', (allowedRoles: string[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const role = (request as any).user?.role;
      if (!allowedRoles.includes(role)) return reply.code(403).send({ error: 'Forbidden' });
    };
  });

  await app.register(billingRoutes, { prefix: '/api/billing' });
  await app.ready();
  return app;
}

let app: FastifyInstance;
const ORIGINAL_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;

beforeAll(async () => {
  // A fake value so the real webhook handler gets past its "secret missing" guard and reaches
  // signature validation. It is never used to verify anything real.
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_phase1a_placeholder';
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  if (ORIGINAL_WEBHOOK_SECRET === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
});

beforeEach(() => {
  jest.clearAllMocks();
  invalidateUserSubscriptionCache(MEMBER_ID);
  currentUser = memberUser();
  mockPrisma.subscriptions.findFirst.mockResolvedValue(trialRow());
  mockPrisma.subscriptions.findMany.mockResolvedValue([]);
  mockPrisma.profiles.findUnique.mockResolvedValue(memberProfile);
});

function expectNoSubscriptionWrites() {
  expect(mockPrisma.subscriptions.update).not.toHaveBeenCalled();
  expect(mockPrisma.subscriptions.updateMany).not.toHaveBeenCalled();
  expect(mockPrisma.subscriptions.create).not.toHaveBeenCalled();
  expect(mockPrisma.subscriptions.upsert).not.toHaveBeenCalled();
  expect(mockPrisma.subscriptions.delete).not.toHaveBeenCalled();
  expect(mockPrisma.profiles.update).not.toHaveBeenCalled();
  expect(mockPrisma.$transaction).not.toHaveBeenCalled();
}

describe('PATCH /api/billing is removed', () => {
  it('is not registered on the billing root (with or without a trailing slash)', () => {
    expect(app.hasRoute({ method: 'PATCH', url: '/api/billing' })).toBe(false);
    expect(app.hasRoute({ method: 'PATCH', url: '/api/billing/' })).toBe(false);
  });

  it.each(['/api/billing', '/api/billing/'])('answers 404 for an authenticated member at %s', async (url) => {
    const res = await app.inject({ method: 'PATCH', url, payload: { plan_type: 'pro' } });

    expect(res.statusCode).toBe(404);
    expectNoSubscriptionWrites();
  });

  it('does not let a member self-upgrade with plan_type=pro', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/billing',
      payload: { plan_type: 'pro', billing_cycle: 'yearly' },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).not.toHaveProperty('plan_type');
    expectNoSubscriptionWrites();
  });

  it.each([
    { status: 'active' },
    { status: 'cancelled' },
    { status: 'expired' },
    { plan_type: 'core', status: 'active' },
  ])('does not let a member change status through the removed route: %o', async (payload) => {
    const res = await app.inject({ method: 'PATCH', url: '/api/billing', payload });

    expect(res.statusCode).toBe(404);
    expectNoSubscriptionWrites();
  });

  it('answers 404 even for an unauthenticated caller (the route does not exist at all)', async () => {
    currentUser = null;
    const res = await app.inject({ method: 'PATCH', url: '/api/billing', payload: { plan_type: 'pro' } });

    expect(res.statusCode).toBe(404);
    expectNoSubscriptionWrites();
  });

  it('leaves membership entitlements identical after rejected upgrade attempts', async () => {
    // A fixed clock, so the comparison covers every entitlement field including `resolvedAt`.
    const now = new Date('2026-12-11T00:00:00.000Z');
    const before = await getMembershipEntitlements(MEMBER_ID, { skipOverride: true, now });
    expect(before.membership).toBe('DISCOVER');

    for (const payload of [
      { plan_type: 'pro' },
      { plan_type: 'core', status: 'active' },
      { status: 'active', billing_cycle: 'yearly' },
    ]) {
      const res = await app.inject({ method: 'PATCH', url: '/api/billing', payload });
      expect(res.statusCode).toBe(404);
    }

    invalidateUserSubscriptionCache(MEMBER_ID);
    const after = await getMembershipEntitlements(MEMBER_ID, { skipOverride: true, now });

    expect(after.membership).toBe('DISCOVER');
    expect(after).toEqual(before);
    expectNoSubscriptionWrites();
  });

  it('no longer exports a member subscription-update service from the billing barrel', () => {
    expect((billingBarrel as Record<string, unknown>).updateSubscription).toBeUndefined();
    // The admin-only helper is a separate, unrouted function and is intentionally kept.
    expect(typeof billingBarrel.updateSubscriptionById).toBe('function');
  });
});

describe('legitimate billing routes still work', () => {
  it('GET /api/billing returns the member subscription', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/billing' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ plan_type: 'trial', status: 'active', user_id: MEMBER_ID });
    expectNoSubscriptionWrites();
  });

  it('POST /api/billing still starts a paid Checkout session (Stripe mocked, no network)', async () => {
    mockPrisma.subscriptions.create.mockResolvedValue(trialRow({ id: 'pending-row', plan_type: 'core', status: 'incomplete' }));
    mockStripe.checkout.sessions.create.mockResolvedValue({ url: 'https://checkout.stripe.test/session' });

    const res = await app.inject({ method: 'POST', url: '/api/billing', payload: { plan_type: 'core' } });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ checkoutUrl: 'https://checkout.stripe.test/session' });
    expect(mockStripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(mockStripe.checkout.sessions.create.mock.calls[0][0]).toMatchObject({
      customer: 'cus_test_member',
      mode: 'subscription',
      metadata: { userId: MEMBER_ID, planType: 'core' },
    });
  });

  it('POST /api/billing/portal still creates a portal session', async () => {
    mockStripe.billingPortal.sessions.create.mockResolvedValue({ url: 'https://billing.stripe.test/portal' });

    const res = await app.inject({ method: 'POST', url: '/api/billing/portal' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ portalUrl: 'https://billing.stripe.test/portal' });
    expect(mockStripe.billingPortal.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_test_member' })
    );
  });

  it('POST /api/billing/cancel is still routed to the cancellation service', async () => {
    mockPrisma.subscriptions.findFirst.mockResolvedValue(trialRow({ plan_type: 'core', status: 'active' }));
    mockPrisma.subscriptions.update.mockResolvedValue(trialRow({ plan_type: 'core', status: 'canceled' }));

    const res = await app.inject({ method: 'POST', url: '/api/billing/cancel' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ message: 'Subscription cancelled' });
    expect(mockPrisma.subscriptions.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'canceled' }) })
    );
  });

  it('POST /api/billing/webhook is still registered and still verifies signatures', async () => {
    expect(app.hasRoute({ method: 'POST', url: '/api/billing/webhook' })).toBe(true);

    const res = await app.inject({ method: 'POST', url: '/api/billing/webhook', payload: { id: 'evt_unsigned' } });

    expect(res.statusCode).toBe(400);
    expect(mockStripe.webhooks.constructEvent).not.toHaveBeenCalled();
    expect(mockPrisma.stripe_webhook_events.create).not.toHaveBeenCalled();
    expectNoSubscriptionWrites();
  });

  it('admin billing routes still require an admin role', async () => {
    const denied = await app.inject({ method: 'GET', url: '/api/billing/admin/subscriptions' });
    expect(denied.statusCode).toBe(403);

    currentUser = { sub: 'admin-user', email: 'admin@example.test', role: 'super_admin' };
    const allowed = await app.inject({ method: 'GET', url: '/api/billing/admin/subscriptions' });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toEqual([]);
  });

  it('keeps every other member-facing billing route registered', () => {
    for (const [method, url] of [
      ['GET', '/api/billing'],
      ['POST', '/api/billing'],
      ['POST', '/api/billing/guest-checkout'],
      ['POST', '/api/billing/credits'],
      ['POST', '/api/billing/sync-credits'],
      ['POST', '/api/billing/portal'],
      ['POST', '/api/billing/cancel'],
      ['GET', '/api/billing/history'],
      ['GET', '/api/billing/invoices'],
      ['POST', '/api/billing/sync'],
    ] as const) {
      expect(app.hasRoute({ method, url })).toBe(true);
    }
  });
});
