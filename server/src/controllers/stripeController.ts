// server/src/controllers/stripeController.ts (НОВАЯ, ЧИСТАЯ ВЕРСИЯ)
import { Request, Response } from 'express';
import Stripe from 'stripe';
import { getDb } from '../services/firebase';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2025-08-27.basil',
});

// Prices a reader may subscribe to. A price id is not a secret (the frontend
// ships it), but accepting any id from the body would let a caller subscribe
// to any price on the Stripe account, e.g. a cheap test one.
export const SUBSCRIPTION_PRICE_IDS: readonly string[] = ['price_1SB1Z5EWdjhfESjTMMkvskxv'];

// Set by requireAuth from the verified ID token.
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

// What a webhook handler reports back: nothing on success, or the HTTP status
// and text to answer Stripe with (a non-2xx makes Stripe retry the event).
type WebhookFailure = { status: number; message: string } | undefined;

const fail = (status: number, message: string): WebhookFailure => {
  console.error(message);
  return { status, message };
};

const findUserByCustomerId = async (customerId: string) => {
  const snapshot = await getDb()
    .collection('users')
    .where('stripeCustomerId', '==', customerId)
    .limit(1)
    .get();
  return snapshot.empty ? undefined : snapshot.docs[0];
};

const handleCheckoutCompleted = async (session: Stripe.Checkout.Session): Promise<WebhookFailure> => {
  const userId = session.metadata?.userId;
  if (!userId) {
    return fail(400, 'No userId found in checkout session metadata.');
  }

  const customerId = session.customer as string;
  const subscriptionId = session.subscription as string;
  if (!subscriptionId) {
    return fail(400, 'No subscriptionId found in checkout session.');
  }

  try {
    // Retrieve the full subscription object to get all details
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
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

  try {
    const userDoc = await findUserByCustomerId(customerId);
    if (!userDoc) {
      return fail(404, `No user found with stripeCustomerId: ${customerId}`);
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

  try {
    const userDoc = await findUserByCustomerId(customerId);
    if (!userDoc) {
      return fail(404, `No user found with stripeCustomerId: ${customerId}`);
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

const handleEvent = (event: Stripe.Event): Promise<WebhookFailure> => {
  switch (event.type) {
    case 'checkout.session.completed':
      return handleCheckoutCompleted(event.data.object);
    case 'customer.subscription.updated':
      return handleSubscriptionUpdated(event.data.object);
    case 'customer.subscription.deleted':
      return handleSubscriptionDeleted(event.data.object);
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
