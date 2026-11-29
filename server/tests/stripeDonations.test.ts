// Donation routes (one-off and monthly), through the real router:
// rate limit → optionalAuth → controller. Only Stripe and Firebase are mocked.
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import stripeRoutes from '../src/routes/stripeRoutes';

// vi.mock is hoisted above the imports, and the controller builds its Stripe
// client while loading, so the fakes have to exist before anything else runs.
const fake = vi.hoisted(() => {
  const paymentIntentsCreate = vi.fn(async (_params: Record<string, unknown>) => ({
    id: 'pi_1',
    client_secret: 'pi_1_secret_abc',
  }));
  const checkoutCreate = vi.fn(async (_params: Record<string, unknown>) => ({
    id: 'cs_1',
    url: 'https://checkout.stripe.test/cs_1',
  }));
  // A token "valid:<uid>" verifies as that uid; anything else is rejected.
  const verifyIdToken = vi.fn(async (token: string) => {
    if (token.startsWith('valid:')) return { uid: token.slice('valid:'.length) };
    throw new Error('invalid token');
  });
  return { paymentIntentsCreate, checkoutCreate, verifyIdToken };
});

vi.mock('../src/services/firebase', () => ({
  getAuth: () => ({ verifyIdToken: fake.verifyIdToken }),
  getDb: () => {
    throw new Error('donation routes must not touch Firestore');
  },
}));

vi.mock('stripe', () => ({
  default: class {
    paymentIntents = { create: fake.paymentIntentsCreate };
    checkout = { sessions: { create: fake.checkoutCreate } };
  },
}));

const PRODUCT = 'prod_test_donation';
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  process.env.STRIPE_DONATION_PRODUCT_ID = PRODUCT;
  process.env.FRONTEND_URL = 'https://maag.test';

  // Same setup as index.ts for these routes.
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/stripe', stripeRoutes);

  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  fake.paymentIntentsCreate.mockClear();
  fake.checkoutCreate.mockClear();
});

// Each test uses its own client IP, so the shared limiter does not leak
// between tests. With trust proxy 1, the last X-Forwarded-For entry is the
// client (on Cloud Run, the one its front end appends).
let ipCounter = 0;
const nextIp = () => `203.0.113.${++ipCounter}`;

const post = async (
  path: string,
  {
    body,
    token,
    forwardedFor,
    noBody = false,
  }: { body?: unknown; token?: string; forwardedFor: string; noBody?: boolean },
) => {
  // noBody: no body and no Content-Type at all, as a bare fetch would send.
  const response = await fetch(`${baseUrl}/stripe/donations/${path}`, {
    method: 'POST',
    headers: {
      ...(noBody ? {} : { 'Content-Type': 'application/json' }),
      'X-Forwarded-For': forwardedFor,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(noBody ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  return { status: response.status, body: await response.json() };
};

const ROUTES = ['payment-intent', 'checkout'] as const;

// --- Amount --------------------------------------------------------------

test.each(ROUTES)('%s refuses a bad amount with 400 and never calls Stripe', async (route) => {
  for (const amount of [0, 0.5, 1001, '10', undefined]) {
    const res = await post(route, { body: { amount }, forwardedFor: nextIp() });
    expect(res.status, `amount ${JSON.stringify(amount)}`).toBe(400);
  }
  expect(fake.paymentIntentsCreate).not.toHaveBeenCalled();
  expect(fake.checkoutCreate).not.toHaveBeenCalled();
});

test.each(ROUTES)('%s accepts the bounds 1 and 1000', async (route) => {
  expect((await post(route, { body: { amount: 1 }, forwardedFor: nextIp() })).status).toBe(200);
  expect((await post(route, { body: { amount: 1000 }, forwardedFor: nextIp() })).status).toBe(200);
});

// --- PaymentIntent (wallets) --------------------------------------------

test('payment intent: amount in cents, eur, donation metadata, only the client secret back', async () => {
  const res = await post('payment-intent', { body: { amount: 10 }, forwardedFor: nextIp() });

  expect(res.status).toBe(200);
  expect(res.body).toEqual({ clientSecret: 'pi_1_secret_abc' });
  expect(fake.paymentIntentsCreate).toHaveBeenCalledWith({
    amount: 1000,
    currency: 'eur',
    automatic_payment_methods: { enabled: true },
    metadata: { kind: 'donation', interval: 'one_off', productId: PRODUCT },
  });
});

test('payment intent: a signed-in donor gets the uid from the token', async () => {
  await post('payment-intent', { body: { amount: 5 }, token: 'valid:u1', forwardedFor: nextIp() });

  expect(fake.paymentIntentsCreate.mock.calls[0]?.[0]).toMatchObject({
    metadata: { kind: 'donation', interval: 'one_off', productId: PRODUCT, userId: 'u1' },
  });
});

test('payment intent: a userId in the body is ignored', async () => {
  await post('payment-intent', { body: { amount: 5, userId: 'victim' }, forwardedFor: nextIp() });
  await post('payment-intent', {
    body: { amount: 5, userId: 'victim' },
    token: 'valid:u1',
    forwardedFor: nextIp(),
  });

  const [anonymous, signedIn] = fake.paymentIntentsCreate.mock.calls.map((call) => call[0]);
  expect(anonymous?.metadata).not.toHaveProperty('userId');
  expect(signedIn?.metadata).toMatchObject({ userId: 'u1' });
});

test('payment intent: an invalid token donates anonymously instead of failing', async () => {
  const res = await post('payment-intent', { body: { amount: 5 }, token: 'expired', forwardedFor: nextIp() });

  expect(res.status).toBe(200);
  expect(fake.paymentIntentsCreate.mock.calls[0]?.[0]?.metadata).not.toHaveProperty('userId');
});

// --- Receipt email (wallets) ---------------------------------------------

const WALLET_EMAIL = 'donor@example.test';

test('payment intent: the wallet email goes to receipt_email, and only there', async () => {
  const res = await post('payment-intent', {
    body: { amount: 37, receiptEmail: `  ${WALLET_EMAIL} ` },
    forwardedFor: nextIp(),
  });

  expect(res.status).toBe(200);
  const params = fake.paymentIntentsCreate.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(params).toMatchObject({ amount: 3700, receipt_email: WALLET_EMAIL });
  expect(JSON.stringify(params.metadata)).not.toContain('@');
});

test('payment intent: an old frontend request { amount: 1 } still works, without receipt_email', async () => {
  const res = await post('payment-intent', { body: { amount: 1 }, forwardedFor: nextIp() });

  expect(res.status).toBe(200);
  const params = fake.paymentIntentsCreate.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(params).not.toHaveProperty('receipt_email');
  expect(params).toMatchObject({ amount: 100 });
});

test.each([
  ['not an address', 'not-an-email'],
  ['empty', ''],
  ['with a space', 'a b@c.d'],
  ['no domain dot', 'donor@localhost'],
  ['a number', 42],
  ['null', null],
  ['too long', `${'a'.repeat(250)}@x.fr`],
])('payment intent: receiptEmail %s is refused with 400 before Stripe', async (_label, receiptEmail) => {
  const res = await post('payment-intent', { body: { amount: 10, receiptEmail }, forwardedFor: nextIp() });

  expect(res.status).toBe(400);
  expect(res.body).toMatchObject({ code: 'invalid_receipt_email' });
  expect(fake.paymentIntentsCreate).not.toHaveBeenCalled();
});

test('payment intent: a Stripe failure is logged without the receipt email', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  fake.paymentIntentsCreate.mockRejectedValueOnce(
    Object.assign(new Error(`Invalid email address: ${WALLET_EMAIL}`), {
      type: 'StripeInvalidRequestError',
      code: 'email_invalid',
      statusCode: 400,
    }),
  );

  const res = await post('payment-intent', {
    body: { amount: 10, receiptEmail: WALLET_EMAIL },
    forwardedFor: nextIp(),
  });

  expect(res.status).toBe(500);
  expect(JSON.stringify(errorLog.mock.calls)).not.toContain(WALLET_EMAIL);
  expect(errorLog).toHaveBeenCalledWith('Error creating donation payment intent:', {
    type: 'StripeInvalidRequestError',
    code: 'email_invalid',
    statusCode: 400,
  });
  errorLog.mockRestore();
});

// --- Checkout (card) -----------------------------------------------------

test('checkout: hosted one-off session with price_data and the marker on the PaymentIntent', async () => {
  const res = await post('checkout', { body: { amount: 100 }, token: 'valid:u1', forwardedFor: nextIp() });

  expect(res.status).toBe(200);
  expect(res.body).toEqual({ url: 'https://checkout.stripe.test/cs_1' });
  expect(fake.checkoutCreate).toHaveBeenCalledWith({
    mode: 'payment',
    submit_type: 'donate',
    locale: 'ru',
    line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: 10_000, product: PRODUCT } }],
    payment_intent_data: {
      metadata: { kind: 'donation', interval: 'one_off', productId: PRODUCT, userId: 'u1' },
    },
    success_url: 'https://maag.test/donate/thanks',
    cancel_url: 'https://maag.test/donate',
  });
});

test('checkout: a userId in the body is ignored', async () => {
  await post('checkout', { body: { amount: 5, userId: 'victim' }, forwardedFor: nextIp() });

  const params = fake.checkoutCreate.mock.calls[0]?.[0] as { payment_intent_data: { metadata: object } };
  expect(params.payment_intent_data.metadata).not.toHaveProperty('userId');
});

// --- Monthly checkout (9 EUR / month, hosted) ---------------------------

const MONTHLY_PRICE = 'price_1UgvPLEwateqTjmm96jqsEJl';

const monthlyParams = (metadata: Record<string, string>) => ({
  mode: 'subscription',
  locale: 'ru',
  line_items: [{ price: MONTHLY_PRICE, quantity: 1 }],
  metadata,
  subscription_data: { metadata },
  success_url: 'https://maag.test/donate/thanks',
  cancel_url: 'https://maag.test/donate',
});

test('monthly: an anonymous request with no body at all gets a hosted subscription checkout', async () => {
  const res = await post('monthly-checkout', { noBody: true, forwardedFor: nextIp() });

  expect(res.status).toBe(200);
  expect(res.body).toEqual({ url: 'https://checkout.stripe.test/cs_1' });
  // Exact parameters: no payment_intent_data, no submit_type, server-chosen price.
  expect(fake.checkoutCreate).toHaveBeenCalledWith(
    monthlyParams({ kind: 'donation', interval: 'monthly', productId: PRODUCT }),
  );
});

test('monthly: a signed-in donor gets the uid from the token on both metadata copies', async () => {
  await post('monthly-checkout', { noBody: true, token: 'valid:u1', forwardedFor: nextIp() });

  expect(fake.checkoutCreate).toHaveBeenCalledWith(
    monthlyParams({ kind: 'donation', interval: 'monthly', productId: PRODUCT, userId: 'u1' }),
  );
});

test('monthly: priceId, amount, quantity and userId from the client change nothing', async () => {
  const hostile = { priceId: 'price_cheap', amount: 1, quantity: 100, userId: 'victim' };

  await post('monthly-checkout', { body: hostile, forwardedFor: nextIp() });
  await post('monthly-checkout', { body: hostile, token: 'valid:u1', forwardedFor: nextIp() });

  const [anonymous, signedIn] = fake.checkoutCreate.mock.calls.map((call) => call[0]);
  expect(anonymous).toEqual(monthlyParams({ kind: 'donation', interval: 'monthly', productId: PRODUCT }));
  expect(signedIn).toEqual(
    monthlyParams({ kind: 'donation', interval: 'monthly', productId: PRODUCT, userId: 'u1' }),
  );
});

// --- Rate limit ----------------------------------------------------------

test('the 6th request from one IP within 10 minutes gets 429, across all three routes', async () => {
  const ip = nextIp();
  const statuses: number[] = [];
  const routes = ['payment-intent', 'checkout', 'monthly-checkout'];
  for (let i = 0; i < 6; i += 1) {
    statuses.push((await post(routes[i % 3], { body: { amount: 5 }, forwardedFor: ip })).status);
  }

  expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  // Requests 1-5 reached Stripe: two payment intents, three checkouts
  // (one-off, monthly, one-off); the 6th (monthly) never did.
  expect(fake.paymentIntentsCreate).toHaveBeenCalledTimes(2);
  expect(fake.checkoutCreate).toHaveBeenCalledTimes(3);
});

test('another IP is not affected', async () => {
  const busy = nextIp();
  for (let i = 0; i < 6; i += 1) await post('payment-intent', { body: { amount: 5 }, forwardedFor: busy });

  const res = await post('payment-intent', { body: { amount: 5 }, forwardedFor: nextIp() });
  expect(res.status).toBe(200);
});

test('a spoofed leftmost X-Forwarded-For does not dodge the limit', async () => {
  // The client writes a fresh fake address each time; the proxy appends the real one.
  const real = nextIp();
  const statuses: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const res = await post('payment-intent', { body: { amount: 5 }, forwardedFor: `198.51.100.${i}, ${real}` });
    statuses.push(res.status);
  }

  expect(statuses.at(-1)).toBe(429);
});
