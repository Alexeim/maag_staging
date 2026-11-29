# Backend Deployment Guide: Express API on Google Cloud Run

This document provides a complete, step-by-step guide to the final, successful deployment process for the MAAG backend API. It explains the core concepts, the architecture, and the automated workflow.

## 1. Core Principles & Technologies

The backend deployment is designed for security, efficiency, and reliability.

- **Platform:** Google Cloud Run.
- **Containerization:** A multi-stage `Dockerfile` to produce a small and secure production image.
- **Build Service:** Google Cloud Build for automated, cloud-native builds.
- **Secret Management:** Google Secret Manager for securely handling the Firebase Admin SDK key. This is the most critical part of the backend's security model.

### Key Architectural Difference: Run-Time vs. Build-Time Secrets

It is vital to understand why the backend and frontend handle secrets differently.

- **Frontend (Build-Time):** The frontend needs its Firebase keys available in the browser. Therefore, the keys are injected during the `npm run build` process and "baked into" the public JavaScript files. We use `--build-arg` for this.

- **Backend (Run-Time):** The backend is a secure server environment. We **never** want to bake secrets into the Docker image. Instead, the image is generic, and we securely mount the secret into the running container using Cloud Run's integration with Secret Manager. The Node.js process only gains access to the key *after* it has started, reading it from the environment (`process.env`). This is significantly more secure.

---

## 2. The Final, Correct Deployment Workflow

This process is fully automated with a deploy script. Here is a breakdown of each component.

### Part 1: The Container Recipe (`server/Dockerfile`)

The backend uses an optimized, multi-stage `Dockerfile` to create a minimal and secure production image.

```dockerfile
# Stage 1: The "builder" stage to compile TypeScript
FROM node:24-alpine AS builder
WORKDIR /usr/src/app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
RUN npm prune --omit=dev

# ---

# Stage 2: The final "runner" stage
FROM node:24-alpine
WORKDIR /usr/src/app
# Copy ONLY the necessary built files from the builder
COPY package*.json ./
COPY --from=builder /usr/src/app/dist ./dist
COPY --from=builder /usr/src/app/node_modules ./node_modules
CMD [ "npm", "start" ]
```
This process ensures that no source code (`.ts` files) or development tools are included in the final image, only the compiled JavaScript (`dist`) and production dependencies.

The build context is `server/` only, so the root `node_modules` (frontend) is never
visible to the backend build. `server/tsconfig.json` mirrors that locally with
`"types": ["node"]`, and its `"lib": ["es2022"]` relies on the Node 24 runtime above.

### Part 2: Secure Key Storage (Google Secret Manager)

The Firebase Admin SDK JSON key is a highly sensitive credential. It is stored in Google Secret Manager, not in the code or the Docker image.

**How it works:**
1.  A secret named `FIREBASE_CONFIG_JSON` was created in Secret Manager.
2.  The content of the `firebase-key.json` file was added as a version to this secret.
3.  The Cloud Run service account was granted IAM permission to access this specific secret.

### Part 3: The Code (`server/src/services/firebase.ts`)

The application code is written to read the secret from a runtime environment variable.

```typescript
// This code runs when the server starts in the Cloud Run container
const firebaseConfigJson = process.env.FIREBASE_CONFIG_JSON;
if (!firebaseConfigJson) {
  throw new Error("The FIREBASE_CONFIG_JSON environment variable is not set.");
}
const serviceAccount = JSON.parse(firebaseConfigJson);
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});
```
Cloud Run securely provides the `FIREBASE_CONFIG_JSON` variable by fetching it from Secret Manager and injecting it into the running container's environment.

### Part 4: Automation (`deploy.sh` & `package.json`)

To make deployment simple and repeatable, the entire process is wrapped in a script.

**A. `server/deploy.sh`:**
This script contains the two `gcloud` commands needed to build and deploy the backend.

```bash
#!/bin/bash
set -e # Exit immediately if a command fails

# 1. Build the image using Cloud Build (the script runs from server/ itself)
gcloud builds submit --tag gcr.io/maag-60419/maag-api .

# 2. Deploy the new image to Cloud Run, securely connecting the secrets
gcloud run deploy maag-api \
  --image gcr.io/maag-60419/maag-api \
  --platform managed \
  --region europe-west9 \
  --allow-unauthenticated \
  --set-env-vars="FRONTEND_URL=https://maagfrance.fr,STRIPE_DONATION_PRODUCT_ID=prod_VfiUqaNiLva6JK" \
  --set-secrets="FIREBASE_CONFIG_JSON=FIREBASE_CONFIG_JSON:latest,STRIPE_SECRET_KEY=STRIPE_SECRET_KEY:latest,STRIPE_WEBHOOK_SECRET=STRIPE_WEBHOOK_SECRET:latest"
```
The `--set-secrets` flag is the magic that connects our running container to Secret Manager.
Besides the Firebase key, it mounts the two Stripe secrets the payment routes need.

**Donations: `STRIPE_DONATION_PRODUCT_ID` (added 2026-11-29).** The live Stripe
product the donation routes charge against (`prod_VfiUqaNiLva6JK`, account
Maag France). It is an id, not a secret, so it is passed in `--set-env-vars` above,
not through Secret Manager. Change it there, **not** by hand in the Cloud Run
console: `--set-env-vars` removes all existing environment variables first
(`gcloud run deploy --help`), so the next `deploy:prod` would drop a value
added in the console. Locally it lives in `server/.env`.

**B. `server/package.json`:**
A simple `npm` script is added to execute the deploy script.

```json
"scripts": {
  "deploy:prod": "bash deploy.sh"
}
```

---

## 4. How to Verify the Deployment

After a successful deployment, you can perform a quick "smoke test" to ensure the API is live and responding correctly using `curl`.

**Test the root endpoint:**
```bash
curl https://maag-api-953634001415.europe-west9.run.app/api
```
*Expected Output: `Hello from the MAAG API!`*

**Test the articles endpoint:**
```bash
curl https://maag-api-953634001415.europe-west9.run.app/api/articles
```
*This should return a JSON array of articles from your Firestore database.*

---

## 5. How to Deploy

With this system, deploying a new version of the backend is a single command, run from the **root of the project**:

```bash
npm run deploy:prod --prefix server
```

---

## 6. Releasing donations: order (2026-11-29)

**API first, then the frontend.** The donation routes are called only by the
new frontend, so an API that has them breaks nothing on the current site; and
until the new frontend is out there are no donation buttons, so nobody reaches
a Stripe return page that does not exist yet. (This replaces the "deploy the
frontend first" note in the message of commit `d8a8c5fd`.)

1. **Prepare the API.**
   - Stripe Dashboard (live, Maag France): create the webhook endpoint
     `https://maag-api-953634001415.europe-west9.run.app/stripe/webhook`,
     API version **`2025-08-27.basil`** (as in the code), events
     `payment_intent.succeeded`, `invoice.paid`, `checkout.session.completed`,
     `customer.subscription.updated`, `customer.subscription.deleted`.
   - Secret Manager: add its signing secret as a new version of
     `STRIPE_WEBHOOK_SECRET`; make sure the latest `STRIPE_SECRET_KEY` version
     is the live restricted key.
   - Deploy: `npm run deploy:prod --prefix server`. The service reads both
     secrets as `:latest` **at instance start**, so the new revision is what
     picks up new versions; running instances keep the old values.
   - Check: section 4's smoke tests; `POST /stripe/donations/payment-intent`
     with `{"amount":0}` answers 400 without calling Stripe; six such requests
     with different fake `X-Forwarded-For` → the 6th is 429 (confirms
     `trust proxy`, see `server/src/index.ts`).
2. **Publish the frontend** (FRONTEND_DEPLOYMENT_GUIDE.md; the build bakes in
   `PUBLIC_STRIPE_PUBLISHABLE_KEY`).
3. **Check on the public domain** `https://maagfrance.fr`: `/donate` and
   `/donate/thanks` answer 200 (thanks is `noindex`), and «Поддержать» in the
   navbar opens the modal. `FRONTEND_URL=https://maagfrance.fr` makes Stripe
   return there.