import { rateLimit } from 'express-rate-limit';

// Donation routes create Stripe objects without sign-in, which makes them a
// target for card testing (bots trying stolen cards with small payments).
// Five attempts per 10 minutes per client IP is plenty for a real reader.
//
// The client IP is req.ip, which depends on app.set('trust proxy', 1) in
// index.ts. That setting assumes exactly one trusted proxy (Cloud Run's front
// end) appending the caller's address to X-Forwarded-For, so Express takes
// that address instead of anything the client wrote into the header itself.
// This assumption is not yet confirmed on the deployed service (see index.ts
// for the check); if it is wrong, the limit is keyed on the wrong address.
//
// Counters live in this instance's memory: with several Cloud Run instances
// each keeps its own, so the effective limit is per instance.
export const createDonationRateLimiter = () =>
  rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later.' },
  });
