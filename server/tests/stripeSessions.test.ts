// createCheckoutSession / createPortalSession: the user and the Stripe customer
// come from the verified token and the caller's own profile, never from the
// request body (audit 2026-09-18, item 4.4).
import type { Request, Response } from 'express';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  SUBSCRIPTION_PRICE_IDS,
  createCheckoutSession,
  createPortalSession,
} from '../src/controllers/stripeController';

// vi.mock is hoisted above the imports, and the controller builds its Stripe
// client while loading, so the fakes have to exist before anything else runs.
const fake = vi.hoisted(() => {
  const state = {
    users: {} as Record<string, Record<string, unknown>>,
  };
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => {
          const data = name === 'users' ? state.users[id] : undefined;
          return { exists: data !== undefined, data: () => data, id };
        },
      }),
    }),
  };
  const checkoutCreate = vi.fn(async () => ({ url: 'https://checkout.test/session' }));
  const portalCreate = vi.fn(async () => ({ url: 'https://portal.test/session' }));
  return { state, db, checkoutCreate, portalCreate };
});

vi.mock('../src/services/firebase', () => ({
  getDb: () => fake.db,
}));

vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: { create: fake.checkoutCreate } };
    billingPortal = { sessions: { create: fake.portalCreate } };
  },
}));

const call = async (
  handler: (req: Request, res: Response) => unknown,
  { uid, body }: { uid?: string; body?: unknown },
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
  } as unknown as Response;
  const req = { body, ...(uid ? { user: { uid } } : {}) } as unknown as Request;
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
