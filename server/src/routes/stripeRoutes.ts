// server/src/routes/stripeRoutes.ts
import express from 'express';
import { createCheckoutSession, createPortalSession, stripeWebhook } from '../controllers/stripeController';
import { requireAuth } from '../middleware/auth';

const router = express.Router();

// Both session routes act on the caller's own account, so the caller must be
// signed in; the controller takes the uid from the verified token only.
router.post('/create-checkout-session', requireAuth, createCheckoutSession);
router.post('/create-portal-session', requireAuth, createPortalSession);
// Called by Stripe itself, without a user token; protected by the signature check.
router.post('/webhook', stripeWebhook);

export default router;
