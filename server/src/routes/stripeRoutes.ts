// server/src/routes/stripeRoutes.ts
import express from 'express';
import {
  createCheckoutSession,
  createDonationCheckout,
  createDonationMonthlyCheckout,
  createDonationPaymentIntent,
  createPortalSession,
  stripeWebhook,
} from '../controllers/stripeController';
import { optionalAuth, requireAuth } from '../middleware/auth';
import { createDonationRateLimiter } from '../middleware/rateLimit';

const router = express.Router();

// Both session routes act on the caller's own account, so the caller must be
// signed in; the controller takes the uid from the verified token only.
router.post('/create-checkout-session', requireAuth, createCheckoutSession);
router.post('/create-portal-session', requireAuth, createPortalSession);

// Donations: anyone may donate, signing in only attaches the uid.
// One limiter shared by all three routes, placed before auth so a flood is
// cut off before it costs a token verification.
const donationLimiter = createDonationRateLimiter();
router.post('/donations/payment-intent', donationLimiter, optionalAuth, createDonationPaymentIntent);
router.post('/donations/checkout', donationLimiter, optionalAuth, createDonationCheckout);
router.post('/donations/monthly-checkout', donationLimiter, optionalAuth, createDonationMonthlyCheckout);

// Called by Stripe itself, without a user token; protected by the signature check.
router.post('/webhook', stripeWebhook);

export default router;
