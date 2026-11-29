// server/src/controllers/stripeController.ts (НОВАЯ, ЧИСТАЯ ВЕРСИЯ)
import { Request, Response } from 'express';
import Stripe from 'stripe';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getDb } from '../services/firebase';
import {
  DONATION_CURRENCY,
  DONATION_MAX_EUR,
  DONATION_MIN_EUR,
  eurosToCents,
  parseDonationAmountEuros,
} from '../utils/donationAmount';
import { parseReceiptEmail } from '../utils/receiptEmail';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2025-08-27.basil',
});

// Prices a reader may subscribe to. A price id is not a secret (the frontend
// ships it), but accepting any id from the body would let a caller subscribe
// to any price on the Stripe account, e.g. a cheap test one.
export const SUBSCRIPTION_PRICE_IDS: readonly string[] = ['price_1SB1Z5EWdjhfESjTMMkvskxv'];

// Set by requireAuth / optionalAuth from the verified ID token.
const getCallerUid = (req: Request): string | undefined => (req as any).user?.uid;

// The caller's Stripe customer, as the webhook stored it on their own profile.
const getOwnCustomerId = async (uid: string): Promise<string | undefined> => {
  const snap = await getDb().collection('users').doc(uid).get();
  const customerId: unknown = snap.exists ? snap.data()?.stripeCustomerId : undefined;
  return typeof customerId === 'string' && customerId ? customerId : undefined;
};

export const createCheckoutSession = async (req: Request, res: Response) => {
  const YOUR_DOMAIN = process.env.FRONTEND_URL || 'http://localhost:4321';
  const uid = getCallerUid(req);

  if (!uid) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // The webhook writes the subscription to users/{metadata.userId}, so that id
  // must be the caller's own. A different body userId is refused, not ignored.
  if (req.body?.userId !== undefined && req.body.userId !== uid) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const priceId: unknown = req.body?.priceId;
  if (typeof priceId !== 'string' || !SUBSCRIPTION_PRICE_IDS.includes(priceId)) {
    return res.status(400).json({ error: 'Unknown price' });
  }

  try {
    // Reuse the caller's existing Stripe customer, so a resubscription keeps
    // its invoice history in one portal instead of creating a new customer.
    const customerId = await getOwnCustomerId(uid);
    const session = await stripe.checkout.sessions.create({
      ...(customerId ? { customer: customerId } : {}),
      line_items: [
        {
          price: priceId,
          quantity: 1,
        },
      ],
      mode: 'subscription',
      success_url: `${YOUR_DOMAIN}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${YOUR_DOMAIN}/cancel`,
      metadata: {
        userId: uid,
      },
    });

    res.status(200).json({ url: session.url });
  } catch (error) {
    console.error('Error creating checkout session:', error);
    res.status(500).json({ error: 'Failed to create checkout session' });
  }
};

export const createPortalSession = async (req: Request, res: Response) => {
  const YOUR_DOMAIN = process.env.FRONTEND_URL || 'http://localhost:4321';
  const uid = getCallerUid(req);

  if (!uid) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    // The customer comes from the caller's own profile, never from the body.
    const customerId = await getOwnCustomerId(uid);

    if (!customerId) {
      return res.status(404).json({ error: 'No subscription' });
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${YOUR_DOMAIN}/profile`,
    });

    res.status(200).json({ url: session.url });
  } catch (error) {
    console.error('Error creating customer portal session:', error);
    res.status(500).json({ error: 'Failed to create portal session' });
  }
};

// --- Donations -------------------------------------------------------------
// Anyone may donate (optionalAuth): when the caller is signed in, the uid comes
// from the verified token only. From the body, one-off card checkout reads
// `amount` only; the wallet payment-intent reads `amount` and an optional
// `receiptEmail` (for Stripe's receipt, never stored or logged); the monthly
// route reads nothing.
// Donation objects carry metadata { kind: 'donation', interval, productId,
// userId? }, so a donation can be told apart from a content subscription and
// from unrelated sales on the account. Which object is marked:
//   - wallets (payment-intent):  the PaymentIntent itself;
//   - one-off card (checkout):   the PaymentIntent Checkout creates
//                                (payment_intent_data.metadata), not the Session;
//   - monthly (monthly-checkout): the Session and the Subscription
//                                (metadata + subscription_data.metadata).
// The webhook uses the Session / Subscription marker to leave users/{uid}
// alone, and records each paid donation in `donations` from
// payment_intent.succeeded (one-off) and invoice.paid (monthly), see
// "Recording donations" below.

// The fixed 9 EUR / month donation price (live, product STRIPE_DONATION_PRODUCT_ID).
// Chosen by the server, never by the client. Deliberately not in
// SUBSCRIPTION_PRICE_IDS: that list grants access to content, a donation does not.
export const DONATION_MONTHLY_PRICE_ID = 'price_1UgvPLEwateqTjmm96jqsEJl';

type DonationInterval = 'one_off' | 'monthly';

type DonationMetadata = {
  kind: 'donation';
  interval: DonationInterval;
  productId: string;
  userId?: string;
};

const donationMetadata = (
  interval: DonationInterval,
  productId: string,
  uid: string | undefined,
): DonationMetadata => ({
  kind: 'donation',
  interval,
  productId,
  ...(uid ? { userId: uid } : {}),
});

const getDonationProductId = (): string | undefined => process.env.STRIPE_DONATION_PRODUCT_ID || undefined;

const AMOUNT_ERROR = `Amount must be a whole number of euros from ${DONATION_MIN_EUR} to ${DONATION_MAX_EUR}.`;

// Wallets (Apple Pay / Google Pay) on /donate and in the navbar modal: the
// Express Checkout Element confirms this PaymentIntent in the browser with its
// client secret. receiptEmail (optional) is the address confirmed in the
// wallet, for Stripe's emailed receipt.
export const createDonationPaymentIntent = async (req: Request, res: Response) => {
  const euros = parseDonationAmountEuros(req.body?.amount);
  if (euros === null) {
    return res.status(400).json({ error: AMOUNT_ERROR });
  }

  // Optional, for the Stripe receipt only (utils/receiptEmail.ts). Refused
  // before Stripe is called; never stored, never in metadata, never logged.
  const receiptEmail = parseReceiptEmail(req.body?.receiptEmail);
  if (!receiptEmail.ok) {
    return res.status(400).json({ error: 'Invalid receipt email', code: 'invalid_receipt_email' });
  }

  const productId = getDonationProductId();
  if (!productId) {
    console.error('STRIPE_DONATION_PRODUCT_ID is not set.');
    return res.status(500).json({ error: 'Donations are not configured' });
  }

  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: eurosToCents(euros),
      currency: DONATION_CURRENCY,
      automatic_payment_methods: { enabled: true },
      metadata: donationMetadata('one_off', productId, getCallerUid(req)),
      ...(receiptEmail.email ? { receipt_email: receiptEmail.email } : {}),
    });

    res.status(200).json({ clientSecret: paymentIntent.client_secret });
  } catch (error) {
    // Not the whole error: Stripe's message may repeat the receipt email.
    const { type, code, statusCode } = (error ?? {}) as { type?: string; code?: string; statusCode?: number };
    console.error('Error creating donation payment intent:', { type, code, statusCode });
    res.status(500).json({ error: 'Failed to create payment' });
  }
};

// Card: hosted Stripe Checkout, so a card number is never typed on our site.
// The marker goes on the PaymentIntent this Checkout creates, not on the Session.
export const createDonationCheckout = async (req: Request, res: Response) => {
  const euros = parseDonationAmountEuros(req.body?.amount);
  if (euros === null) {
    return res.status(400).json({ error: AMOUNT_ERROR });
  }

  const productId = getDonationProductId();
  if (!productId) {
    console.error('STRIPE_DONATION_PRODUCT_ID is not set.');
    return res.status(500).json({ error: 'Donations are not configured' });
  }

  const YOUR_DOMAIN = process.env.FRONTEND_URL || 'http://localhost:4321';

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      submit_type: 'donate',
      locale: 'ru',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: DONATION_CURRENCY,
            unit_amount: eurosToCents(euros),
            product: productId,
          },
        },
      ],
      // Marks the PaymentIntent: payment_intent.succeeded recognises the
      // donation there and records it (handlePaymentIntentSucceeded).
      payment_intent_data: { metadata: donationMetadata('one_off', productId, getCallerUid(req)) },
      success_url: `${YOUR_DOMAIN}/donate/thanks`,
      cancel_url: `${YOUR_DOMAIN}/donate`,
    });

    res.status(200).json({ url: session.url });
  } catch (error) {
    console.error('Error creating donation checkout session:', error);
    res.status(500).json({ error: 'Failed to create checkout session' });
  }
};

// Monthly 9 EUR donation: hosted Stripe Checkout in subscription mode. The
// body is not read at all, so a client-sent amount, priceId, quantity or
// userId cannot change what is charged or who it is attributed to.
// The same metadata goes on the Session and on the Subscription. The webhook
// already recognises both markers and ignores this Session's
// checkout.session.completed and the Subscription's updated / deleted events,
// so a donation never reaches the users/{uid} content-subscription fields.
// Each paid invoice of the subscription is recorded from invoice.paid
// (handleInvoicePaid), using the subscription metadata snapshot on the invoice.
export const createDonationMonthlyCheckout = async (req: Request, res: Response) => {
  const productId = getDonationProductId();
  if (!productId) {
    console.error('STRIPE_DONATION_PRODUCT_ID is not set.');
    return res.status(500).json({ error: 'Donations are not configured' });
  }

  const YOUR_DOMAIN = process.env.FRONTEND_URL || 'http://localhost:4321';
  const metadata = donationMetadata('monthly', productId, getCallerUid(req));

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      locale: 'ru',
      line_items: [{ price: DONATION_MONTHLY_PRICE_ID, quantity: 1 }],
      metadata,
      subscription_data: { metadata },
      success_url: `${YOUR_DOMAIN}/donate/thanks`,
      cancel_url: `${YOUR_DOMAIN}/donate`,
    });

    res.status(200).json({ url: session.url });
  } catch (error) {
    console.error('Error creating monthly donation checkout session:', error);
    res.status(500).json({ error: 'Failed to create checkout session' });
  }
};

// What a webhook handler reports back: nothing on success, or the HTTP status
// and text to answer Stripe with (a non-2xx makes Stripe retry the event).
// Only a real failure on our side (Firestore, Stripe API) returns one: the live
// account also carries unrelated sales (event tickets, WordPress.com) and
// donations, and an event that is not ours must get 200, or Stripe retries it
// for days. The one 400 left is a bad signature, in stripeWebhook.
type WebhookFailure = { status: number; message: string } | undefined;

// Marker on the metadata of donation PaymentIntents and Subscriptions.
const isDonation = (metadata: Stripe.Metadata | null | undefined): boolean =>
  metadata?.kind === 'donation';

const ignore = (reason: string): WebhookFailure => {
  console.log(`Stripe webhook ignored: ${reason}`);
  return undefined;
};

const findUserByCustomerId = async (customerId: string) => {
  const snapshot = await getDb()
    .collection('users')
    .where('stripeCustomerId', '==', customerId)
    .limit(1)
    .get();
  return snapshot.empty ? undefined : snapshot.docs[0];
};

// A Stripe customer can carry several subscriptions (another one created in
// the Dashboard, a future product); the profile tracks exactly one, the one
// checkout.session.completed stored. Only that one may change the profile.
const isProfileSubscription = (
  userDoc: { data: () => Record<string, unknown> | undefined },
  subscriptionId: string,
): boolean => userDoc.data()?.stripeSubscriptionId === subscriptionId;

// Only a content subscription of ours writes to users/{uid}: a subscription-mode
// session we created, carrying the uid. One-off payments, donations and other
// sales on the account are acknowledged and left alone.
const handleCheckoutCompleted = async (session: Stripe.Checkout.Session): Promise<WebhookFailure> => {
  if (session.mode !== 'subscription') {
    return ignore(`checkout session ${session.id} is mode "${session.mode}", not a content subscription.`);
  }
  if (isDonation(session.metadata)) {
    return ignore(`checkout session ${session.id} is a donation.`);
  }

  const userId = session.metadata?.userId;
  if (!userId) {
    return ignore(`checkout session ${session.id} has no metadata.userId.`);
  }

  const customerId = session.customer as string;
  const subscriptionId = session.subscription as string;
  if (!subscriptionId) {
    console.error(`Checkout session ${session.id} is in subscription mode but has no subscription.`);
    return ignore(`checkout session ${session.id} has no subscription.`);
  }

  try {
    // Retrieve the full subscription object to get all details
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    // Donation checkouts mark the subscription (subscription_data.metadata),
    // not necessarily the session: check it too before touching the profile.
    if (isDonation(subscription.metadata)) {
      return ignore(`subscription ${subscription.id} is a donation.`);
    }
    const item = subscription.items.data[0];

    await getDb()
      .collection('users')
      .doc(userId)
      .set(
        {
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscription.id,
          stripePriceId: item.price.id,
          stripeSubscriptionStatus: subscription.status,
          stripeCurrentPeriodEnd: item?.current_period_end ?? null,
        },
        { merge: true },
      );

    console.log(`User ${userId} subscription data updated successfully.`);
  } catch (error) {
    console.error(`Error updating user ${userId} subscription:`, error);
    return { status: 500, message: 'Error updating user subscription.' };
  }
};

const handleSubscriptionUpdated = async (subscription: Stripe.Subscription): Promise<WebhookFailure> => {
  const customerId = subscription.customer as string;
  // Checked before the user lookup: a donation must never reach users/{uid},
  // even when the same Stripe customer also has a content subscription.
  if (isDonation(subscription.metadata)) {
    return ignore(`subscription ${subscription.id} is a donation.`);
  }

  try {
    const userDoc = await findUserByCustomerId(customerId);
    if (!userDoc) {
      return ignore(`no user with stripeCustomerId ${customerId} (subscription ${subscription.id}).`);
    }
    if (!isProfileSubscription(userDoc, subscription.id)) {
      return ignore(`subscription ${subscription.id} is not the one on user ${userDoc.id}.`);
    }

    const item = subscription.items.data[0];
    await userDoc.ref.update({
      stripePriceId: item.price.id,
      stripeSubscriptionStatus: subscription.status,
      // Since API 2025-03-31.basil the period end lives on the item, not on
      // the subscription; the top-level read was always undefined, and
      // Firestore rejects undefined, so every renewal update failed.
      stripeCurrentPeriodEnd: item?.current_period_end ?? null,
    });

    console.log(`User ${userDoc.id} subscription updated successfully.`);
  } catch (error) {
    console.error(`Error updating user with customerId ${customerId}:`, error);
    return { status: 500, message: 'Error updating user subscription.' };
  }
};

const handleSubscriptionDeleted = async (subscription: Stripe.Subscription): Promise<WebhookFailure> => {
  const customerId = subscription.customer as string;
  console.log(`Received 'customer.subscription.deleted' webhook for customerId: ${customerId}`);
  // Same rule as for updates: ending a donation never clears content fields.
  if (isDonation(subscription.metadata)) {
    return ignore(`subscription ${subscription.id} is a donation.`);
  }

  try {
    const userDoc = await findUserByCustomerId(customerId);
    if (!userDoc) {
      return ignore(`no user with stripeCustomerId ${customerId} (subscription ${subscription.id}).`);
    }
    if (!isProfileSubscription(userDoc, subscription.id)) {
      return ignore(`subscription ${subscription.id} is not the one on user ${userDoc.id}.`);
    }

    // Clean up all subscription-related fields, not just the status
    await userDoc.ref.update({
      stripeSubscriptionStatus: 'canceled',
      stripeSubscriptionId: null,
      stripePriceId: null,
      stripeCurrentPeriodEnd: null,
    });

    console.log(`User ${userDoc.id} subscription canceled and data cleaned.`);
  } catch (error) {
    console.error(`Error canceling subscription for customerId ${customerId}:`, error);
    return { status: 500, message: 'Error canceling user subscription.' };
  }
};

// --- Recording donations ---------------------------------------------------
// One document in `donations` per payment, keyed by the Stripe object that was
// paid: the PaymentIntent (pi_…) for a one-off donation, the Invoice (in_…) for
// each monthly charge, so the first charge and every renewal are separate
// documents. Only `donations` is written; users/{uid} is never read or changed.
// Recorded only from payment_intent.succeeded (one-off) and invoice.paid
// (monthly), never from checkout.session.completed, so nothing is counted twice.

type DonationRecord = {
  interval: 'one_off' | 'monthly';
  amountCents: number;
  currency: string;
  productId: string;
  paidAt: Timestamp;
  userId?: string;
  stripeSubscriptionId?: string;
};

// Firestore / gRPC status for "document already exists".
const ALREADY_EXISTS = 6;

// create() is atomic: it fails if the document exists, so a redelivered event
// (same payment, any event id) cannot overwrite the first record. No read
// before, no separate "processed events" collection.
const recordDonation = async (id: string, record: DonationRecord): Promise<WebhookFailure> => {
  try {
    await getDb()
      .collection('donations')
      .doc(id)
      .create({ ...record, createdAt: FieldValue.serverTimestamp() });
    console.log(`Donation ${id} recorded (${record.interval}, ${record.amountCents} ${record.currency}).`);
    return undefined;
  } catch (error) {
    if ((error as { code?: unknown })?.code === ALREADY_EXISTS) {
      return ignore(`donation ${id} is already recorded (redelivery).`);
    }
    console.error(`Error recording donation ${id}:`, error);
    return { status: 500, message: 'Error recording donation.' };
  }
};

// Shared checks once an object carries the donation marker for `interval`.
// A missing product config is our fault and is fixable, so it answers 500 and
// Stripe redelivers after the fix; anything else that does not fit is skipped.
const checkDonationPayment = (
  label: string,
  metadata: Stripe.Metadata,
  currency: string,
  amountCents: number,
): WebhookFailure | 'ok' => {
  const configuredProductId = getDonationProductId();
  if (!configuredProductId) {
    console.error(`STRIPE_DONATION_PRODUCT_ID is not set; cannot record ${label}.`);
    return { status: 500, message: 'Donations are not configured.' };
  }
  if (metadata.productId !== configuredProductId) {
    return ignore(`${label} is for product ${metadata.productId}, not ${configuredProductId}.`);
  }
  if (currency !== DONATION_CURRENCY) {
    return ignore(`${label} is in ${currency}, not ${DONATION_CURRENCY}.`);
  }
  if (!(amountCents > 0)) {
    return ignore(`${label} paid ${amountCents}, nothing to record.`);
  }
  return 'ok';
};

const optionalUserId = (metadata: Stripe.Metadata): { userId?: string } =>
  metadata.userId ? { userId: metadata.userId } : {};

// One-off donation, from wallets and from one-off Checkout alike (both mark
// the PaymentIntent). The PaymentIntent of a monthly invoice carries no
// one_off marker, so it is skipped here and recorded from invoice.paid only.
const handlePaymentIntentSucceeded = async (
  paymentIntent: Stripe.PaymentIntent,
  eventCreated: number,
): Promise<WebhookFailure> => {
  const metadata = paymentIntent.metadata ?? {};
  if (!isDonation(metadata) || metadata.interval !== 'one_off') {
    return ignore(`payment intent ${paymentIntent.id} is not a one-off donation.`);
  }

  const label = `payment intent ${paymentIntent.id}`;
  const check = checkDonationPayment(label, metadata, paymentIntent.currency, paymentIntent.amount_received);
  if (check !== 'ok') {
    return check;
  }

  return recordDonation(paymentIntent.id, {
    interval: 'one_off',
    amountCents: paymentIntent.amount_received,
    currency: paymentIntent.currency,
    productId: metadata.productId,
    // A succeeded PaymentIntent has no "paid at" field; the event time is it.
    paidAt: Timestamp.fromMillis(eventCreated * 1000),
    ...optionalUserId(metadata),
  });
};

// Monthly donation: one record per paid invoice (first charge and renewals).
// API basil: the subscription's metadata is snapshotted on the invoice at
// parent.subscription_details.metadata; no call to Stripe is needed.
const handleInvoicePaid = async (invoice: Stripe.Invoice, eventCreated: number): Promise<WebhookFailure> => {
  const details = invoice.parent?.type === 'subscription_details' ? invoice.parent.subscription_details : null;
  const metadata = details?.metadata ?? {};
  if (!details || !isDonation(metadata) || metadata.interval !== 'monthly') {
    return ignore(`invoice ${invoice.id} is not a monthly donation.`);
  }
  // Only preview invoices lack an id (basil types it optional); a paid one has
  // it, and it is the document id, so without it there is nothing to key on.
  const invoiceId = invoice.id;
  if (!invoiceId) {
    return ignore('paid donation invoice without an id.');
  }

  const label = `invoice ${invoiceId}`;
  const check = checkDonationPayment(label, metadata, invoice.currency, invoice.amount_paid);
  if (check !== 'ok') {
    return check;
  }

  const paidAtSeconds = invoice.status_transitions?.paid_at;
  if (!paidAtSeconds) {
    console.warn(`Invoice ${invoiceId} has no status_transitions.paid_at; using the event time.`);
  }
  const subscriptionId =
    typeof details.subscription === 'string' ? details.subscription : details.subscription.id;

  return recordDonation(invoiceId, {
    interval: 'monthly',
    amountCents: invoice.amount_paid,
    currency: invoice.currency,
    productId: metadata.productId,
    paidAt: Timestamp.fromMillis((paidAtSeconds ?? eventCreated) * 1000),
    stripeSubscriptionId: subscriptionId,
    ...optionalUserId(metadata),
  });
};

const handleEvent = (event: Stripe.Event): Promise<WebhookFailure> => {
  switch (event.type) {
    case 'checkout.session.completed':
      return handleCheckoutCompleted(event.data.object);
    case 'customer.subscription.updated':
      return handleSubscriptionUpdated(event.data.object);
    case 'customer.subscription.deleted':
      return handleSubscriptionDeleted(event.data.object);
    case 'payment_intent.succeeded':
      return handlePaymentIntentSucceeded(event.data.object, event.created);
    case 'invoice.paid':
      return handleInvoicePaid(event.data.object, event.created);
    default:
      console.log(`Unhandled event type ${event.type}`);
      return Promise.resolve(undefined);
  }
};

export const stripeWebhook = async (req: Request, res: Response) => {
  const sig = req.headers['stripe-signature'];
  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig!, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch (err: any) {
    console.error(`Webhook Error: ${err.message}`);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  const failure = await handleEvent(event);
  if (failure) {
    return res.status(failure.status).send(failure.message);
  }

  res.status(200).json({ received: true });
};
