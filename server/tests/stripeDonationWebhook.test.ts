// Recording paid donations from the webhook: payment_intent.succeeded (one-off)
// and invoice.paid (monthly) → one document in `donations` per payment.
// Stripe and Firestore are mocked; Timestamp / FieldValue are the real ones.
import type { Request, Response } from 'express';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, expect, test, vi } from 'vitest';
import { stripeWebhook } from '../src/controllers/stripeController';

// vi.mock is hoisted above the imports, and the controller builds its Stripe
// client while loading, so the fakes have to exist before anything else runs.
const fake = vi.hoisted(() => {
  const state = {
    donations: {} as Record<string, Record<string, unknown>>,
    // Every collection a handler opened, to prove users/{uid} is never touched.
    collectionsOpened: [] as string[],
    // Set to make the next create() fail like a transient Firestore error.
    failNextCreate: false,
  };
  const db = {
    collection: (name: string) => {
      state.collectionsOpened.push(name);
      if (name !== 'donations') {
        throw new Error(`donation handlers must not open "${name}"`);
      }
      return {
        doc: (id: string) => ({
          // Like real Firestore: atomic, fails with gRPC ALREADY_EXISTS (6)
          // when the document is there.
          create: async (data: Record<string, unknown>) => {
            if (state.failNextCreate) {
              state.failNextCreate = false;
              throw Object.assign(new Error('14 UNAVAILABLE: connection reset'), { code: 14 });
            }
            if (id in state.donations) {
              throw Object.assign(new Error('6 ALREADY_EXISTS: Document already exists'), { code: 6 });
            }
            state.donations[id] = data;
          },
        }),
      };
    },
  };
  // The test passes the event itself as the request body.
  const constructEvent = vi.fn((body: unknown) => body);
  return { state, db, constructEvent };
});

vi.mock('../src/services/firebase', () => ({
  getDb: () => fake.db,
}));

vi.mock('stripe', () => ({
  default: class {
    webhooks = { constructEvent: fake.constructEvent };
  },
}));

const PRODUCT = 'prod_test_donation';

beforeEach(() => {
  fake.state.donations = {};
  fake.state.collectionsOpened = [];
  fake.state.failNextCreate = false;
  process.env.STRIPE_DONATION_PRODUCT_ID = PRODUCT;
});

const webhook = async (event: unknown) => {
  const result = { status: 0, body: undefined as unknown };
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
  const req = { body: event, headers: { 'stripe-signature': 'sig' } } as unknown as Request;
  await stripeWebhook(req, res);
  return result;
};

// --- Event builders ------------------------------------------------------

const PAID_AT = 1_800_000_000; // seconds
const EVENT_AT = 1_800_000_100;

const oneOffMetadata = (extra: Record<string, string> = {}) => ({
  kind: 'donation',
  interval: 'one_off',
  productId: PRODUCT,
  ...extra,
});

const monthlyMetadata = (extra: Record<string, string> = {}) => ({
  kind: 'donation',
  interval: 'monthly',
  productId: PRODUCT,
  ...extra,
});

const paymentIntentSucceeded = (
  pi: Partial<{ id: string; amount_received: number; currency: string; metadata: Record<string, string> }>,
  eventId = 'evt_pi_1',
) => ({
  id: eventId,
  type: 'payment_intent.succeeded',
  created: EVENT_AT,
  data: {
    object: {
      id: 'pi_1',
      amount_received: 1000,
      currency: 'eur',
      metadata: oneOffMetadata(),
      ...pi,
    },
  },
});

const invoicePaid = (
  invoice: Partial<{
    id: string;
    amount_paid: number;
    currency: string;
    paid_at: number | null;
    parent: unknown;
    metadata: Record<string, string> | null;
    subscription: unknown;
  }>,
  eventId = 'evt_in_1',
) => {
  const { paid_at = PAID_AT, metadata = monthlyMetadata(), subscription = 'sub_1', ...rest } = invoice;
  return {
    id: eventId,
    type: 'invoice.paid',
    created: EVENT_AT,
    data: {
      object: {
        id: 'in_1',
        amount_paid: 900,
        currency: 'eur',
        status_transitions: { paid_at },
        parent: {
          type: 'subscription_details',
          quote_details: null,
          subscription_details: { metadata, subscription },
        },
        ...rest,
      },
    },
  };
};

const millis = (value: unknown) => (value as Timestamp).toMillis();

// --- One-off -------------------------------------------------------------

test('a one-off donation of a signed-in reader is recorded under the PaymentIntent id', async () => {
  const res = await webhook(paymentIntentSucceeded({ metadata: oneOffMetadata({ userId: 'u1' }) }));

  expect(res.status).toBe(200);
  const doc = fake.state.donations.pi_1;
  expect(doc).toMatchObject({
    interval: 'one_off',
    amountCents: 1000,
    currency: 'eur',
    productId: PRODUCT,
    userId: 'u1',
  });
  expect(doc.paidAt).toBeInstanceOf(Timestamp);
  expect(millis(doc.paidAt)).toBe(EVENT_AT * 1000);
  expect(doc.createdAt).toBeDefined();
  expect(doc).not.toHaveProperty('stripeSubscriptionId');
});

test('an anonymous one-off donation is recorded without userId', async () => {
  await webhook(paymentIntentSucceeded({ id: 'pi_anon' }));

  expect(fake.state.donations.pi_anon).toBeDefined();
  expect(fake.state.donations.pi_anon).not.toHaveProperty('userId');
});

test('the amount recorded is amount_received, what was actually paid', async () => {
  await webhook(paymentIntentSucceeded({ amount_received: 4200 }));

  expect(fake.state.donations.pi_1).toMatchObject({ amountCents: 4200 });
});

// --- Monthly -------------------------------------------------------------

test('the first paid invoice and a renewal of one subscription are two documents', async () => {
  const first = await webhook(invoicePaid({ id: 'in_first', metadata: monthlyMetadata({ userId: 'u1' }) }, 'evt_a'));
  // Expanded subscription object instead of an id: string | Stripe.Subscription.
  const renewal = await webhook(
    invoicePaid(
      { id: 'in_renewal', paid_at: PAID_AT + 2_592_000, metadata: monthlyMetadata({ userId: 'u1' }), subscription: { id: 'sub_1' } },
      'evt_b',
    ),
  );

  expect(first.status).toBe(200);
  expect(renewal.status).toBe(200);
  expect(Object.keys(fake.state.donations).sort()).toEqual(['in_first', 'in_renewal']);
  for (const id of ['in_first', 'in_renewal']) {
    expect(fake.state.donations[id]).toMatchObject({
      interval: 'monthly',
      amountCents: 900,
      currency: 'eur',
      productId: PRODUCT,
      userId: 'u1',
      stripeSubscriptionId: 'sub_1',
    });
  }
  expect(millis(fake.state.donations.in_first.paidAt)).toBe(PAID_AT * 1000);
  expect(millis(fake.state.donations.in_renewal.paidAt)).toBe((PAID_AT + 2_592_000) * 1000);
});

test('an invoice without paid_at falls back to the event time', async () => {
  await webhook(invoicePaid({ paid_at: null }));

  expect(millis(fake.state.donations.in_1.paidAt)).toBe(EVENT_AT * 1000);
});

test('the PaymentIntent of a monthly charge does not add a second record next to invoice.paid', async () => {
  // Invoice PaymentIntents carry no donation marker…
  const bare = await webhook(paymentIntentSucceeded({ id: 'pi_invoice', amount_received: 900, metadata: {} }));
  // …and even a monthly marker is not a one-off.
  const monthlyMarked = await webhook(
    paymentIntentSucceeded({ id: 'pi_invoice_2', amount_received: 900, metadata: monthlyMetadata() }),
  );
  const invoice = await webhook(invoicePaid({}));

  expect([bare.status, monthlyMarked.status, invoice.status]).toEqual([200, 200, 200]);
  expect(Object.keys(fake.state.donations)).toEqual(['in_1']);
});

// --- Redelivery ----------------------------------------------------------

test('a redelivered PaymentIntent (another event id) gets 200 and keeps the first record', async () => {
  await webhook(paymentIntentSucceeded({ metadata: oneOffMetadata({ userId: 'u1' }) }, 'evt_1'));
  const original = fake.state.donations.pi_1;

  const again = await webhook(paymentIntentSucceeded({ amount_received: 9999, metadata: oneOffMetadata() }, 'evt_2'));

  expect(again.status).toBe(200);
  expect(fake.state.donations.pi_1).toBe(original);
  expect(fake.state.donations.pi_1).toMatchObject({ amountCents: 1000, userId: 'u1' });
});

test('a redelivered invoice (another event id) gets 200 and keeps the first record', async () => {
  await webhook(invoicePaid({}, 'evt_1'));
  const original = fake.state.donations.in_1;

  const again = await webhook(invoicePaid({ amount_paid: 1 }, 'evt_2'));

  expect(again.status).toBe(200);
  expect(fake.state.donations.in_1).toBe(original);
  expect(fake.state.donations.in_1).toMatchObject({ amountCents: 900 });
});

// --- Skipped with 200 ----------------------------------------------------

test.each([
  ['a regular payment (no metadata)', paymentIntentSucceeded({ metadata: {} })],
  ['a ticket sale with other metadata', paymentIntentSucceeded({ metadata: { event: 'concert' } })],
  ['a donation for another product', paymentIntentSucceeded({ metadata: oneOffMetadata({ productId: 'prod_other' }) })],
  ['a one-off donation in another currency', paymentIntentSucceeded({ currency: 'usd' })],
  ['a PaymentIntent that received nothing', paymentIntentSucceeded({ amount_received: 0 })],
  ['a content subscription invoice', invoicePaid({ metadata: { userId: 'u1' } })],
  ['a subscription invoice with no metadata', invoicePaid({ metadata: null })],
  ['an invoice that is not a subscription invoice', invoicePaid({ parent: null })],
  [
    'a quote invoice',
    invoicePaid({ parent: { type: 'quote_details', quote_details: { quote: 'qt_1' }, subscription_details: null } }),
  ],
  ['a monthly donation for another product', invoicePaid({ metadata: monthlyMetadata({ productId: 'prod_other' }) })],
  ['a zero invoice (e.g. fully discounted)', invoicePaid({ amount_paid: 0 })],
  ['a one-off marker on an invoice', invoicePaid({ metadata: oneOffMetadata() })],
])('skips %s with 200 and records nothing', async (_label, event) => {
  const res = await webhook(event);

  expect(res.status).toBe(200);
  expect(fake.state.donations).toEqual({});
});

// --- Failures ------------------------------------------------------------

test('a donation event while the product config is missing gets 500, then records once fixed', async () => {
  delete process.env.STRIPE_DONATION_PRODUCT_ID;

  const failed = await webhook(paymentIntentSucceeded({}));
  expect(failed.status).toBe(500);
  expect(fake.state.donations).toEqual({});

  process.env.STRIPE_DONATION_PRODUCT_ID = PRODUCT;
  const redelivered = await webhook(paymentIntentSucceeded({}));
  expect(redelivered.status).toBe(200);
  expect(fake.state.donations.pi_1).toBeDefined();
});

test('a missing product config does not fail events that are not donations', async () => {
  delete process.env.STRIPE_DONATION_PRODUCT_ID;

  expect((await webhook(paymentIntentSucceeded({ metadata: {} }))).status).toBe(200);
  expect((await webhook(invoicePaid({ metadata: { userId: 'u1' } }))).status).toBe(200);
});

test('a transient Firestore error gets 500, and the next delivery records the donation', async () => {
  fake.state.failNextCreate = true;

  const failed = await webhook(invoicePaid({}, 'evt_1'));
  expect(failed.status).toBe(500);
  expect(fake.state.donations).toEqual({});

  const retried = await webhook(invoicePaid({}, 'evt_1'));
  expect(retried.status).toBe(200);
  expect(fake.state.donations.in_1).toMatchObject({ interval: 'monthly', amountCents: 900 });
});

// --- Isolation from paid access ------------------------------------------

test('donation handlers only open `donations`, never users', async () => {
  await webhook(paymentIntentSucceeded({ metadata: oneOffMetadata({ userId: 'u1' }) }));
  await webhook(invoicePaid({ metadata: monthlyMetadata({ userId: 'u1' }) }));
  await webhook(invoicePaid({ id: 'in_1' }, 'evt_redelivery'));

  expect(new Set(fake.state.collectionsOpened)).toEqual(new Set(['donations']));
});
