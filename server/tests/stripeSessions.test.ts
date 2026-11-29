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
        set: async (data: Record<string, unknown>, options?: { merge?: boolean }) => {
          const bad = Object.keys(data).find((key) => data[key] === undefined);
          if (bad) throw new Error(`Cannot use "undefined" as a Firestore value (field "${bad}")`);
          state.users[id] = options?.merge ? { ...state.users[id], ...data } : data;
        },
      }),
      where: (field: string, _op: '==', value: unknown) => ({
        limit: () => ({
          get: async () => {
            const docs = Object.entries(state.users)
              .filter(([, data]) => data[field] === value)
              .slice(0, 1)
              .map(([id, data]) => ({
                id,
                data: () => data,
                ref: { update: (patch: Record<string, unknown>) => update(id, patch) },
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
  const subscriptionsRetrieve = vi.fn(async (_id: string): Promise<Record<string, unknown>> => ({}));
  return { state, db, checkoutCreate, portalCreate, constructEvent, subscriptionsRetrieve };
});

vi.mock('../src/services/firebase', () => ({
  getDb: () => fake.db,
}));

vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: { create: fake.checkoutCreate } };
    billingPortal = { sessions: { create: fake.portalCreate } };
    webhooks = { constructEvent: fake.constructEvent };
    subscriptions = { retrieve: fake.subscriptionsRetrieve };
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
  fake.constructEvent.mockReset();
  fake.constructEvent.mockImplementation((body: unknown) => body);
  fake.subscriptionsRetrieve.mockReset();
  fake.subscriptionsRetrieve.mockImplementation(async () => ({}));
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
  fake.state.users.u1 = {
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: 'sub_1',
    stripeSubscriptionStatus: 'active',
  };

  const res = await call(stripeWebhook, {
    headers: { 'stripe-signature': 'sig' },
    body: {
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_1',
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
    body: { type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', customer: 'cus_1' } } },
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

// --- Webhook: only our content subscription touches users/{uid} -----------

const webhook = (event: unknown) =>
  call(stripeWebhook, { headers: { 'stripe-signature': 'sig' }, body: event });

const snapshot = () => structuredClone(fake.state.users);

// A reader with a content subscription, on customer cus_1.
const seedSubscriber = () => {
  fake.state.users.u1 = {
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: 'sub_content',
    stripePriceId: PRICE,
    stripeSubscriptionStatus: 'active',
    stripeCurrentPeriodEnd: 1_800_000_000,
  };
};

const donationSubscription = {
  id: 'sub_donation',
  customer: 'cus_1',
  status: 'active',
  metadata: { kind: 'donation' },
  items: { data: [{ price: { id: 'price_donation_monthly' }, current_period_end: 1_900_000_000 }] },
};

test('a bad signature is the only 400', async () => {
  fake.constructEvent.mockImplementation(() => {
    throw new Error('No signatures found matching the expected signature');
  });

  const res = await webhook({ type: 'checkout.session.completed' });

  expect(res.status).toBe(400);
});

test('an event type we do not handle gets 200', async () => {
  seedSubscriber();
  const before = snapshot();

  const res = await webhook({ type: 'charge.refunded', data: { object: { id: 'ch_1' } } });

  expect(res.status).toBe(200);
  expect(fake.state.users).toEqual(before);
});

test('a one-off checkout session (ticket sale, one-off donation) gets 200 and writes nothing', async () => {
  seedSubscriber();
  const before = snapshot();

  const res = await webhook({
    type: 'checkout.session.completed',
    data: {
      object: { id: 'cs_1', mode: 'payment', customer: 'cus_1', subscription: null, metadata: { userId: 'u1' } },
    },
  });

  expect(res.status).toBe(200);
  expect(fake.state.users).toEqual(before);
  expect(fake.subscriptionsRetrieve).not.toHaveBeenCalled();
});

test('a subscription checkout without our userId gets 200 and writes nothing', async () => {
  const res = await webhook({
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_2', mode: 'subscription', customer: 'cus_x', subscription: 'sub_x', metadata: {} } },
  });

  expect(res.status).toBe(200);
  expect(fake.state.users).toEqual({});
});

test('a monthly donation checkout gets 200 and never touches the profile', async () => {
  seedSubscriber();
  const before = snapshot();
  fake.subscriptionsRetrieve.mockImplementation(async () => donationSubscription);

  // Marked on the session…
  const marked = await webhook({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_3', mode: 'subscription', customer: 'cus_1', subscription: 'sub_donation',
        metadata: { kind: 'donation', userId: 'u1' },
      },
    },
  });
  // …or only on the subscription (subscription_data.metadata).
  const subscriptionOnly = await webhook({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_4', mode: 'subscription', customer: 'cus_1', subscription: 'sub_donation',
        metadata: { userId: 'u1' },
      },
    },
  });

  expect(marked.status).toBe(200);
  expect(subscriptionOnly.status).toBe(200);
  expect(fake.state.users).toEqual(before);
});

test('a content subscription checkout still writes the profile', async () => {
  fake.state.users.u1 = { firstName: 'Anna' };
  fake.subscriptionsRetrieve.mockImplementation(async () => ({
    id: 'sub_content',
    status: 'active',
    metadata: {},
    items: { data: [{ price: { id: PRICE }, current_period_end: 1_800_000_000 }] },
  }));

  const res = await webhook({
    type: 'checkout.session.completed',
    data: {
      object: { id: 'cs_5', mode: 'subscription', customer: 'cus_1', subscription: 'sub_content', metadata: { userId: 'u1' } },
    },
  });

  expect(res.status).toBe(200);
  expect(fake.subscriptionsRetrieve).toHaveBeenCalledWith('sub_content');
  expect(fake.state.users.u1).toEqual({
    firstName: 'Anna',
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: 'sub_content',
    stripePriceId: PRICE,
    stripeSubscriptionStatus: 'active',
    stripeCurrentPeriodEnd: 1_800_000_000,
  });
});

test('a donation subscription update on the same customer leaves the content fields alone', async () => {
  seedSubscriber();
  const before = snapshot();

  const res = await webhook({
    type: 'customer.subscription.updated',
    data: { object: { ...donationSubscription, status: 'past_due' } },
  });

  expect(res.status).toBe(200);
  expect(fake.state.users).toEqual(before);
});

test('a donation subscription ending on the same customer leaves the content fields alone', async () => {
  seedSubscriber();
  const before = snapshot();

  const res = await webhook({
    type: 'customer.subscription.deleted',
    data: { object: { ...donationSubscription, status: 'canceled' } },
  });

  expect(res.status).toBe(200);
  expect(fake.state.users).toEqual(before);
});

test('a subscription event for a customer we do not know gets 200', async () => {
  seedSubscriber();
  const before = snapshot();

  const updated = await webhook({
    type: 'customer.subscription.updated',
    data: { object: { id: 'sub_wp', customer: 'cus_nobody', status: 'active', metadata: {}, items: { data: [] } } },
  });
  const deleted = await webhook({
    type: 'customer.subscription.deleted',
    data: { object: { id: 'sub_wp', customer: 'cus_nobody', metadata: {} } },
  });

  expect(updated.status).toBe(200);
  expect(deleted.status).toBe(200);
  expect(fake.state.users).toEqual(before);
});

test('another subscription of the same customer gets 200 and leaves the profile alone', async () => {
  seedSubscriber();
  const before = snapshot();
  // Same customer as the content subscription, no donation marker.
  const other = {
    id: 'sub_other',
    customer: 'cus_1',
    status: 'past_due',
    metadata: {},
    items: { data: [{ price: { id: 'price_other' }, current_period_end: 1_900_000_000 }] },
  };

  const updated = await webhook({ type: 'customer.subscription.updated', data: { object: other } });
  const deleted = await webhook({
    type: 'customer.subscription.deleted',
    data: { object: { ...other, status: 'canceled' } },
  });

  expect(updated.status).toBe(200);
  expect(deleted.status).toBe(200);
  expect(fake.state.users).toEqual(before);
});

test('the content subscription itself still updates the profile', async () => {
  seedSubscriber();

  const res = await webhook({
    type: 'customer.subscription.updated',
    data: {
      object: {
        id: 'sub_content',
        customer: 'cus_1',
        status: 'past_due',
        metadata: {},
        items: { data: [{ price: { id: PRICE }, current_period_end: 1_900_000_000 }] },
      },
    },
  });

  expect(res.status).toBe(200);
  expect(fake.state.users.u1).toMatchObject({
    stripeSubscriptionId: 'sub_content',
    stripeSubscriptionStatus: 'past_due',
    stripeCurrentPeriodEnd: 1_900_000_000,
  });
});
