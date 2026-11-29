# Stage 1: The "builder" stage to compile the project
FROM node:24-alpine AS builder
WORKDIR /app

# Copy package files and install ALL dependencies (including devDependencies)
COPY package*.json ./
RUN npm ci

# Copy the rest of the source code
COPY . .

# Declare build arguments needed for the build stage
ARG PUBLIC_API_BASE_URL
ARG PUBLIC_FIREBASE_API_KEY
ARG PUBLIC_FIREBASE_AUTH_DOMAIN
ARG PUBLIC_FIREBASE_PROJECT_ID
ARG PUBLIC_FIREBASE_STORAGE_BUCKET
ARG PUBLIC_FIREBASE_MESSAGING_SENDER_ID
ARG PUBLIC_FIREBASE_APP_ID
ARG PUBLIC_FIREBASE_MEASUREMENT_ID
# Algolia search from the browser (/search): search-only key, public by design
ARG PUBLIC_ALGOLIA_APP_ID
ARG PUBLIC_ALGOLIA_SEARCH_KEY
ARG PUBLIC_ALGOLIA_INDEX_NAME
# Stripe.js for donations (Apple Pay / Google Pay / Link): publishable key, public by design
ARG PUBLIC_STRIPE_PUBLISHABLE_KEY

# Set them as environment variables for the build process
ENV PUBLIC_API_BASE_URL=$PUBLIC_API_BASE_URL
ENV PUBLIC_FIREBASE_API_KEY=$PUBLIC_FIREBASE_API_KEY
ENV PUBLIC_FIREBASE_AUTH_DOMAIN=$PUBLIC_FIREBASE_AUTH_DOMAIN
ENV PUBLIC_FIREBASE_PROJECT_ID=$PUBLIC_FIREBASE_PROJECT_ID
ENV PUBLIC_FIREBASE_STORAGE_BUCKET=$PUBLIC_FIREBASE_STORAGE_BUCKET
ENV PUBLIC_FIREBASE_MESSAGING_SENDER_ID=$PUBLIC_FIREBASE_MESSAGING_SENDER_ID
ENV PUBLIC_FIREBASE_APP_ID=$PUBLIC_FIREBASE_APP_ID
ENV PUBLIC_FIREBASE_MEASUREMENT_ID=$PUBLIC_FIREBASE_MEASUREMENT_ID
ENV PUBLIC_ALGOLIA_APP_ID=$PUBLIC_ALGOLIA_APP_ID
ENV PUBLIC_ALGOLIA_SEARCH_KEY=$PUBLIC_ALGOLIA_SEARCH_KEY
ENV PUBLIC_ALGOLIA_INDEX_NAME=$PUBLIC_ALGOLIA_INDEX_NAME
ENV PUBLIC_STRIPE_PUBLISHABLE_KEY=$PUBLIC_STRIPE_PUBLISHABLE_KEY

# Run the build
RUN npm run build

# Remove devDependencies for a clean node_modules
RUN npm prune --omit=dev

# ---

# Stage 2: The final, clean stage for running the application
FROM node:24-alpine
WORKDIR /app

# Copy only the necessary artifacts from the "builder" stage
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/server.mjs ./server.mjs

# Set runtime environment variables
ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080

# The command to run the server
CMD ["node", "./server.mjs"]
