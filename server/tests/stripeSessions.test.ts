// createCheckoutSession / createPortalSession: the user and the Stripe customer
// come from the verified token and the caller's own profile, never from the
// request body (audit 2026-09-18, item 4.4).
import type { Request, Response } from 'express';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  SUBSCRIPTION_PRICE_IDS,
  createCheckoutSession,
  createPortalSession,
  stripeWebhook,
} from '../src/controllers/stripeController';

// vi.mock is hoisted above the imports, and the controller builds its Stripe
// client while loading, so the fakes have to exist before anything else runs.
const fake = vi.hoisted(() => {
  const state = {
    users: {} as Record<string, Record<string, unknown>>,
  };
  // Like real Firestore, refuse undefined values instead of storing them.
  const update = async (id: string, data: Record<string, unknown>) => {
    const bad = Object.keys(data).find((key) => data[key] === undefined);
    if (bad) throw new Error(`Cannot use "undefined" as a Firestore value (field "${bad}")`);
    state.users[id] = { ...state.users[id], ...data };
  };
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => {
          const data = name === 'users' ? state.users[id] : undefined;
          return { exists: data !== undefined, data: () => data, id };
        },
      }),
      where: (field: string, _op: '==', value: unknown) => ({
        limit: () => ({
          get: async () => {
            const docs = Object.entries(state.users)
              .filter(([, data]) => data[field] === value)
              .slice(0, 1)
              .map(([id]) => ({
                id,
                ref: { update: (data: Record<string, unknown>) => update(id, data) },
              }));
            return { empty: docs.length === 0, docs };
          },
        }),
      }),
    }),
  };
  const checkoutCreate = vi.fn(async (_params: Record<string, unknown>) => ({ url: 'https://checkout.test/session' }));
  const portalCreate = vi.fn(async (_params: Record<string, unknown>) => ({ url: 'https://portal.test/session' }));
  // The test passes the event itself as the request body.
  const constructEvent = vi.fn((body: unknown) => body);
  return { state, db, checkoutCreate, portalCreate, constructEvent };
});

vi.mock('../src/services/firebase', () => ({
  getDb: () => fake.db,
}));

vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: { create: fake.checkoutCreate } };
    billingPortal = { sessions: { create: fake.portalCreate } };
    webhooks = { constructEvent: fake.constructEvent };
  },
}));

const call = async (
  handler: (req: Request, res: Response) => unknown,
  { uid, body, headers = {} }: { uid?: string; body?: unknown; headers?: Record<string, string> },
) => {
  const result = { status: 0, body: undefined as any };
  const res = {
    status(code: number) {
      result.status = code;
      return this;
    },
    json(payload: unknown) {
      result.body = payload;
      return this;
    },
    send(payload: unknown) {
      result.body = payload;
      return this;
    },
  } as unknown as Response;
  const req = { body, headers, ...(uid ? { user: { uid } } : {}) } as unknown as Request;
  await handler(req, res);
  return result;
};

const PRICE = SUBSCRIPTION_PRICE_IDS[0];

beforeEach(() => {
  fake.state.users = {};
  fake.checkoutCreate.mockClear();
  fake.portalCreate.mockClear();
});

test('checkout without a signed-in user is refused', async () => {
  const res = await call(createCheckoutSession, { body: { priceId: PRICE, userId: 'u1' } });

  expect(res.status).toBe(401);
  expect(fake.checkoutCreate).not.toHaveBeenCalled();
});

test('checkout for another user id is refused', async () => {
  const res = await call(createCheckoutSession, {
    uid: 'u1',
    body: { priceId: PRICE, userId: 'victim' },
  });

  expect(res.status).toBe(403);
  expect(fake.checkoutCreate).not.toHaveBeenCalled();
});

test('checkout with an unknown price is refused', async () => {
  const res = await call(createCheckoutSession, {
    uid: 'u1',
    body: { priceId: 'price_cheap_test' },
  });

  expect(res.status).toBe(400);
  expect(fake.checkoutCreate).not.toHaveBeenCalled();
});

test('checkout tags the session with the token uid', async () => {
  const res = await call(createCheckoutSession, { uid: 'u1', body: { priceId: PRICE } });

  expect(res.status).toBe(200);
  expect(res.body).toEqual({ url: 'https://checkout.test/session' });
  expect(fake.checkoutCreate).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: 'subscription',
      line_items: [{ price: PRICE, quantity: 1 }],
      metadata: { userId: 'u1' },
    }),
  );
});

test('checkout reuses the caller\'s existing Stripe customer', async () => {
  fake.state.users.u1 = { stripeCustomerId: 'cus_own' };

  const res = await call(createCheckoutSession, { uid: 'u1', body: { priceId: PRICE } });

  expect(res.status).toBe(200);
  expect(fake.checkoutCreate).toHaveBeenCalledWith(
    expect.objectContaining({ customer: 'cus_own', metadata: { userId: 'u1' } }),
  );
});

test('checkout for a first-time subscriber lets Stripe create the customer', async () => {
  fake.state.users.u1 = { firstName: 'Anna' };

  await call(createCheckoutSession, { uid: 'u1', body: { priceId: PRICE } });

  expect(fake.checkoutCreate.mock.calls[0]?.[0]).not.toHaveProperty('customer');
});

test('portal without a signed-in user is refused', async () => {
  const res = await call(createPortalSession, { body: { customerId: 'cus_victim' } });

  expect(res.status).toBe(401);
  expect(fake.portalCreate).not.toHaveBeenCalled();
});

test('portal for a profile with no Stripe customer is 404', async () => {
  fake.state.users.u1 = { firstName: 'Anna' };

  const res = await call(createPortalSession, { uid: 'u1', body: { customerId: 'cus_victim' } });

  expect(res.status).toBe(404);
  expect(fake.portalCreate).not.toHaveBeenCalled();
});

test("portal opens the caller's own customer, not the one in the body", async () => {
  fake.state.users.u1 = { stripeCustomerId: 'cus_own' };
  fake.state.users.victim = { stripeCustomerId: 'cus_victim' };

  const res = await call(createPortalSession, { uid: 'u1', body: { customerId: 'cus_victim' } });

  expect(res.status).toBe(200);
  expect(fake.portalCreate).toHaveBeenCalledTimes(1);
  expect(fake.portalCreate).toHaveBeenCalledWith(
    expect.objectContaining({ customer: 'cus_own' }),
  );
});

test('subscription update stores the period end from the subscription item', async () => {
  fake.state.users.u1 = { stripeCustomerId: 'cus_1', stripeSubscriptionStatus: 'active' };

  const res = await call(stripeWebhook, {
    headers: { 'stripe-signature': 'sig' },
    body: {
      type: 'customer.subscription.updated',
      data: {
        object: {
          customer: 'cus_1',
          status: 'past_due',
          items: { data: [{ price: { id: PRICE }, current_period_end: 1_800_000_000 }] },
        },
      },
    },
  });

  expect(res.status).toBe(200);
  expect(fake.state.users.u1).toMatchObject({
    stripePriceId: PRICE,
    stripeSubscriptionStatus: 'past_due',
    stripeCurrentPeriodEnd: 1_800_000_000,
  });
});

test('subscription deletion clears the subscription fields', async () => {
  fake.state.users.u1 = {
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: 'sub_1',
    stripePriceId: PRICE,
    stripeSubscriptionStatus: 'active',
    stripeCurrentPeriodEnd: 1_800_000_000,
  };

  const res = await call(stripeWebhook, {
    headers: { 'stripe-signature': 'sig' },
    body: { type: 'customer.subscription.deleted', data: { object: { customer: 'cus_1' } } },
  });

  expect(res.status).toBe(200);
  expect(fake.state.users.u1).toEqual({
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: null,
    stripePriceId: null,
    stripeSubscriptionStatus: 'canceled',
    stripeCurrentPeriodEnd: null,
  });
});

test('subscription event for an unknown customer is 404', async () => {
  const res = await call(stripeWebhook, {
    headers: { 'stripe-signature': 'sig' },
    body: {
      type: 'customer.subscription.updated',
      data: { object: { customer: 'cus_nobody', status: 'active', items: { data: [] } } },
    },
  });

  expect(res.status).toBe(404);
});
