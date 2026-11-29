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

export const stripeWebhook = async (req: Request, res: Response) => {
  const sig = req.headers['stripe-signature'];
  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig!, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch (err: any) {
    console.error(`Webhook Error: ${err.message}`);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  const db = getDb();

  switch (event.type) {
    case 'checkout.session.completed':
      const session = event.data.object as Stripe.Checkout.Session;
      const userId = session.metadata?.userId;

      if (!userId) {
        console.error('No userId found in checkout session metadata.');
        return res.status(400).send('No userId found in checkout session metadata.');
      }

      const customerId = session.customer as string;
      const subscriptionId = session.subscription as string;

      if (!subscriptionId) {
        console.error('No subscriptionId found in checkout session.');
        return res.status(400).send('No subscriptionId found in checkout session.');
      }

      try {
        // Retrieve the full subscription object to get all details
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);

        const priceId = subscription.items.data[0].price.id;
        
        // This is the data we will write to Firestore
        const subscriptionData = {
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscription.id,
          stripePriceId: priceId,
          stripeSubscriptionStatus: subscription.status,
          // FIX: Use a reliable path to the period end and provide a null fallback
          stripeCurrentPeriodEnd: subscription.items.data[0]?.current_period_end ?? null,
        };

        // Write everything to the user's document in one go
        await db.collection('users').doc(userId).set(subscriptionData, { merge: true });

        console.log(`User ${userId} subscription data updated successfully.`);

      } catch (error) {
        console.error(`Error updating user ${userId} subscription:`, error);
        return res.status(500).send('Error updating user subscription.');
      }
      break;

    case 'customer.subscription.updated':
      const subscriptionUpdated = event.data.object as Stripe.Subscription;
      const customerIdUpdated = subscriptionUpdated.customer as string;

      try {
        const usersRef = db.collection('users');
        const querySnapshot = await usersRef.where('stripeCustomerId', '==', customerIdUpdated).limit(1).get();

        if (querySnapshot.empty) {
          console.error(`No user found with stripeCustomerId: ${customerIdUpdated}`);
          return res.status(404).send(`No user found with stripeCustomerId: ${customerIdUpdated}`);
        }

        const userDoc = querySnapshot.docs[0];
        
        const updateData = {
            stripePriceId: subscriptionUpdated.items.data[0].price.id,
            stripeSubscriptionStatus: subscriptionUpdated.status,
            // Since API 2025-03-31.basil the period end lives on the item, not on
            // the subscription; the top-level read was always undefined, and
            // Firestore rejects undefined, so every renewal update failed.
            stripeCurrentPeriodEnd: subscriptionUpdated.items.data[0]?.current_period_end ?? null,
        };

        await userDoc.ref.update(updateData);

        console.log(`User ${userDoc.id} subscription updated successfully.`);
      } catch (error) {
        console.error(`Error updating user with customerId ${customerIdUpdated}:`, error);
        return res.status(500).send('Error updating user subscription.');
      }
      break;

    case 'customer.subscription.deleted':
      const subscriptionDeleted = event.data.object as Stripe.Subscription;
      const customerIdDeleted = subscriptionDeleted.customer as string;
      
      console.log(`Received 'customer.subscription.deleted' webhook for customerId: ${customerIdDeleted}`);

      try {
        const usersRef = db.collection('users');
        const querySnapshot = await usersRef.where('stripeCustomerId', '==', customerIdDeleted).limit(1).get();

        if (querySnapshot.empty) {
          console.error(`No user found with stripeCustomerId: ${customerIdDeleted}`);
          return res.status(404).send(`No user found with stripeCustomerId: ${customerIdDeleted}`);
        }

        const userDoc = querySnapshot.docs[0];

        // Clean up all subscription-related fields, not just the status
        await userDoc.ref.update({
          stripeSubscriptionStatus: 'canceled',
          stripeSubscriptionId: null,
          stripePriceId: null,
          stripeCurrentPeriodEnd: null,
        });

        console.log(`User ${userDoc.id} subscription canceled and data cleaned.`);
      } catch (error) {
        console.error(`Error canceling subscription for customerId ${customerIdDeleted}:`, error);
        return res.status(500).send('Error canceling user subscription.');
      }
      break;

    default:
      console.log(`Unhandled event type ${event.type}`);
  }

  res.status(200).json({ received: true });
};
