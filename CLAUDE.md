# maag_staging — project facts

Only things that are non-obvious or that I have already got wrong here.

## This is a TypeScript project

- **All application code is TypeScript**: `src/` (`.ts`, and `.astro`
  frontmatter/scripts) and `server/src/`. New files are `.ts`, new parameters
  get types, and no new implicit `any`. Untyped code that exists here is debt,
  not the house style — don't copy it.
- **JavaScript only for one-off tech scripts** — migrations, seeds, backfills
  in `server/scripts/` (all `.js`, run by hand). `seedAddresses.json` next to
  them is data, not code: `seedAddresses.js` used it to seed the addresses
  into the database. The only other `.mjs` files
  are tooling: `astro.config.mjs`, `server.mjs`, `tests/sitemap.test.mjs`.
- Open `astro check` errors are listed in `docs/astro-check-remaining.md`.
- Shared editor types: `EditorBlock` (`src/lib/utils/contentBlocks.ts`),
  `EditorAuthor` / `LoadedAuthorFields` (`src/lib/utils/editorAuthors.ts`).
  Fields a material has only once loaded from the API (`author`, `authorId`)
  are read through `LoadedAuthorFields`, not added to the editor state.
- Traps hit on 2026-09-28:
  - `this` inside a **parameter default** of an object-literal method is
    `any` even with the parameter annotated. Move the default into the body:
    `blocks?: EditorBlock[]` + `blocks ?? this.article.contentBlocks`.
  - `.filter(Boolean)` does not narrow out `null`; `.filter((x) => x !== null)`
    does (TS 5.5+, the project is on 5.9).
  - An empty `[]` in initial state is `never[]` — write `[] as string[]`.
  - Link-block helpers (`getFilteredContentList`, `getRelatedContentItemLabel`)
    also get `photoOfTheDay` and raw stored strings: keep the parameter
    `string`, narrow only the lookup key (`as MaterialLinkContentType`).
    The "related materials" section itself uses `RelatedContentType`.

## Backend

- The API backend is **in this repo**, at `server/` (Express + firebase-admin +
  Firestore). It is not a separate repository. `src/pages/api/` holds only
  `session.ts`, which makes it look otherwise.
- A frontend type existing in `src/lib/api/api.ts` does **not** mean the backend
  stores or returns that field — controllers whitelist fields explicitly.
  Check `server/src/controllers/*Controller.ts` before assuming a change is done.
- Verify backend with `cd server && npx tsc --noEmit`. Not `astro check`, which
  scans `server/*.ts` with the wrong tsconfig and invents errors.
- `npm run check` runs all three: `check:ts` (plain `tsc` on `src/`, skips
  `.astro`), `check:server` (the backend `tsc` above), `check:astro`. Don't
  run `check:astro` while `npm run dev` is up: on 2026-09-28 it rewrote
  `node_modules/.vite/deps` under the dev server and the browser got
  `504 Outdated Optimize Dep` until the dev server was restarted.
- **Tests are Vitest** (since 2026-09-28), not Jest and not `node:test`.
  `npm test` at the root runs both: `tests/*.test.ts` (root
  `vitest.config.ts`) and `server/tests/*.test.ts` (`server/vitest.config.mts`,
  `.mts` because `server/` is a CommonJS package). Vitest does not type-check:
  root tests are covered by `check:ts`; server tests by
  `server/tsconfig.test.json`, which `check:server` runs. `server/tsconfig.json`
  has `include: ["src"]` on purpose — without it `tsc` pulls in the tests and
  the build fails on `rootDir`.
- `tests/sitemap.test.ts` reads `dist/client/sitemap-*.xml`: it fails until
  `npm run build` has run.
- `server/tsconfig.json` has `"types": ["node"]` because otherwise `tsc`
  picks up the frontend's `@types/*` from the root `node_modules` (DOM,
  Alpine) — which the Cloud Run build, with `server/` as its context, never
  sees. `"lib": ["es2022"]` relies on the Node 24 image in `server/Dockerfile`.
- **Placement updates are rule tables**, not per-field `if` blocks
  (`editorialPlacementsController.ts`): `applyPlacementPayload` + one
  `*PlacementRules()` per document. A new slot = one rule entry plus a test in
  `server/tests/editorialPlacements.test.ts`. The tables are functions, not
  module constants: several normalizers are `const`s declared lower in the
  file, and a module-level table would throw at load (TDZ).
- The **Q&A block (`qa`) is not interview-only** (2026-12-02): the article
  editor (`ArticleComposer.astro`: articles and le-saviez-vous, not the tips
  variant) adds it too, and `ArticleBody.astro` renders it for both. The page
  shows `answerHtml` over plain `answer`, so the French translation
  (`articleTranslation.ts`) translates the answer as rich text — copying
  `answerHtml` untouched left the answer in Russian on `/fr`.
- The culture section hero (`cultureHero`) also accepts an **interview**;
  the Paris hero and both card blocks do not (`LandingCultureHeroType`).
- Culture "Самое читаемое" and Paris "Записная книжка" in **manual** mode
  take any interview without the flag (`isHotContent` / `isNotebookContent`;
  owner's call, 2026-11-28), except the one in that page's interview block —
  also when that block is on auto-latest (`buildCulturePagePayload`,
  `buildParisPagePayload`, `server/tests/sectionSidebarRail.test.ts`).
  Other types and the auto modes still need the flag.
- **Interview headlines (2026-11-28).** Cards: `cardTitle` if filled, else
  `Name: "mainQuote"`, else `Name: title` (no prefix when the title already
  holds the surname) — `composeInterviewCardTitle`
  (`server/src/utils/interviewCardTitle.ts`), applied server-side as the
  card `title` in the landing, related and materials controllers, and as the
  search record's `displayTitle` (`searchRecords.ts`; on a **paid** interview
  only from the open title + interviewee — quote and cardTitle are gated
  text and must never reach the index). The interview page header
  (`interviewHeaderParts`, `src/lib/utils/interviewHeader.ts`, also used by
  the dashboard preview): a title that already holds the interviewee's
  surname is shown as written, split at its first colon (bold / italic);
  otherwise `Name:` over the title; an empty title falls back to the quote.
  The interview blocks on landing / culture / paris still show interviewee +
  quote.

## Stripe (2026-11-29)

`server/src/controllers/stripeController.ts`, routes under `/stripe`
(`stripeRoutes.ts`). Live account Maag France; API `2025-08-27.basil`.

**Content subscription (paid access) and portal**
- `create-checkout-session` / `create-portal-session` sit behind
  `requireAuth` and take the user **only from the token**: checkout puts the
  token uid in `metadata.userId` (a different body `userId` → 403) and reuses
  the profile's `stripeCustomerId`; portal reads `stripeCustomerId` from
  `users/{uid}`. Never take a user, customer or amount from the request body.
- Prices are whitelisted in `SUBSCRIPTION_PRICE_IDS`; anything else → 400.
- `current_period_end` lives on the subscription **item** (`items.data[0]`),
  not on the subscription. Reading it from the subscription gives
  `undefined`, and Firestore rejects `undefined` — that broke every renewal
  until `8b9bb788`.

**Webhook** (`stripeWebhook`, one handler per event in `handleEvent`)
- Bad signature (`constructEvent` throws) → **400**. A real failure while
  handling (Firestore write, `subscriptions.retrieve`) → **500**, so Stripe
  retries. Every other signed event → **200**, including the ones a handler
  skips and event types we do not handle: the live account also carries
  unrelated sales (event tickets, WordPress.com), and a non-2xx makes Stripe
  retry for days.
- `checkout.session.completed` writes `users/{uid}` only for
  `mode: 'subscription'` with `metadata.userId` and no `kind: 'donation'` on
  the Session or on the retrieved Subscription; otherwise log + 200.
- `customer.subscription.updated` / `.deleted` change `users/{uid}` only when
  the subscription has no donation marker, the customer matches a user, and
  `subscription.id` equals that profile's `stripeSubscriptionId`; otherwise
  log + 200.
- **Donation events never change the paid-access fields in `users/{uid}`**,
  even on a customer that also has a content subscription.

**Donations** (anyone may donate; no Firestore write when creating a session)
- Frontend: one form, `src/components/donate/DonateForm.astro`, shared by the
  `/donate` page and `DonateModal.astro` (navbar «Поддержать», a native
  `<dialog>`; no DaisyUI here, so `ModalShell.astro` does not work). The modal
  keeps the form in `<template x-if>`: `donateLogic.ts` and Stripe.js load on
  the first opening only. No modal on `/donate*` (Layout); VisualStoryLayout
  has one too. Texts: `src/lib/i18n/donate.ts` (fr = copy of ru for now).
- How each payment goes:
  - one-off by **Apple Pay / Google Pay**: right on MAAG, Stripe Express
    Checkout Element; Link, PayPal, Klarna, Amazon Pay are `'never'`. Stripe.js
    `basil` (matches the API version) is injected on demand by
    `src/lib/stripe/loadStripeJs.ts`, never bundled. The wallet amount follows
    the selected one (`elements.update`); the PaymentIntent is created at
    `confirm`, once per attempt, for the amount fixed at `click`.
  - one-off by **card**, and **monthly 9 €**: hosted Stripe Checkout (redirect);
    a card number is never typed on our site.
- Wallet traps: basil reports available buttons in `ready`
  (`availablePaymentMethods`); it has **no** `availablepaymentmethodschange`
  event. If `confirmPayment` rejects or returns `api_connection_error` /
  `api_error`, the outcome is unknown: the page locks payments until reload
  and never calls `paymentFailed`. `cancel` unlocks only an open wallet
  attempt that has not started confirming.
- `POST /stripe/donations/payment-intent` — one-off, wallets (Express
  Checkout Element) on our page; returns `{ clientSecret }`. The wallet asks
  for an email (`emailRequired: true`); the frontend refuses to create a
  PaymentIntent without one and sends it as `receiptEmail`. The server takes
  `receiptEmail` as **optional** (old tabs send only `{ amount }`), validates
  it (`server/src/utils/receiptEmail.ts`, invalid → 400
  `invalid_receipt_email` before Stripe) and passes it **only** as
  `receipt_email`: Stripe emails the receipt in live mode even with
  "Successful payments" off. The address is never written to Firestore,
  metadata or app logs (a Stripe error is logged as type / code / statusCode
  only).
- `POST /stripe/donations/checkout` — one-off, card, hosted Checkout
  (`mode: 'payment'`, `submit_type: 'donate'`, `price_data` on
  `STRIPE_DONATION_PRODUCT_ID`); returns `{ url }`.
- `POST /stripe/donations/monthly-checkout` — hosted Checkout,
  `mode: 'subscription'`, fixed **9 €/month** (`DONATION_MONTHLY_PRICE_ID`,
  deliberately not in `SUBSCRIPTION_PRICE_IDS`); the body is not read;
  returns `{ url }`.
- One-off amount: a JSON integer of euros, **1..1000**, anything else → 400
  (`server/src/utils/donationAmount.ts`). Presets 5 / 10 / 100 are UI only.
- uid: `optionalAuth` (`server/src/middleware/auth.ts`) — from a verified
  Firebase token only; no or invalid token → anonymous donation, never 401;
  a body `userId` is never read.
- Metadata `{ kind: 'donation', interval: 'one_off' | 'monthly', productId,
  userId? }` goes on: the PaymentIntent (wallets); the PaymentIntent Checkout
  creates, via `payment_intent_data.metadata` (one-off card); the Session
  **and** the Subscription, via `metadata` + `subscription_data.metadata`
  (monthly).
- Paid donations are recorded in Firestore `donations`, **one document per
  payment**: one-off from `payment_intent.succeeded` (doc id `pi_…`,
  `amount_received`, `paidAt` = event time), monthly from `invoice.paid`
  (doc id `in_…`, `amount_paid`, `paidAt` = `status_transitions.paid_at`,
  marker read from `invoice.parent.subscription_details.metadata`, plus
  `stripeSubscriptionId`); first charge and each renewal are separate docs.
  Never from `checkout.session.completed`. Fields: `interval`, `amountCents`,
  `currency`, `productId`, `paidAt` (Timestamp), `userId?`, `createdAt`.
  Atomic `create()`: an existing doc (gRPC 6) = redelivery → 200; other
  Firestore errors → 500. Marked but `STRIPE_DONATION_PRODUCT_ID` missing →
  500 (Stripe retries after the fix); other product, non-EUR, zero amount,
  plain payments, content invoices → 200 and skipped. These handlers touch
  only `donations`, never `users/{uid}`. Tests:
  `server/tests/stripeDonationWebhook.test.ts`.
- Rate limit: one `express-rate-limit` instance (8.7.4, pinned) shared by the
  three routes, **5 requests / 10 min / IP**, placed **before**
  `optionalAuth`, 429 when exceeded (`server/src/middleware/rateLimit.ts`).
  Counters are in memory: the limit holds per Cloud Run instance.
- `app.set('trust proxy', 1)` (`server/src/index.ts`) assumes exactly one
  proxy (Cloud Run's front end) in front of Express. **Still to be confirmed
  on the deployed service**; the check is in the comment there. Never `true`:
  that takes the client-written leftmost `X-Forwarded-For` entry.
- Config: `STRIPE_DONATION_PRODUCT_ID` (`server/.env`, `--set-env-vars` in
  `server/deploy.sh`); frontend `PUBLIC_STRIPE_PUBLISHABLE_KEY` (build arg).

**Tests** (Stripe and Firebase mocked): `server/tests/stripeSessions.test.ts`
(content subscription, portal, webhook), `server/tests/stripeDonations.test.ts`
(donation routes through the real router, rate limit, `X-Forwarded-For`),
`server/tests/donationAmount.test.ts` (amount rule). Frontend (fake Stripe.js,
mocked API): `tests/donateLogic.test.ts`, `tests/donationsApi.test.ts`,
`tests/loadStripeJs.test.ts`, `tests/donateModal.test.ts`. None of them
replaces a check on a device with a real wallet.

## Two read models — this is the important one

- `server/src/routes/publicRoutes.ts` → `publicMaterialsController.ts`,
  `publicLandingController.ts`, `publicRelatedController.ts`. Published only.
  **Safe for readers.**
- `server/src/routes/{article,news,guide,interview,flipper,visualStory,event,
  firstPerson}Routes.ts` → `router.get('/')` and `router.get('/:id')`.
  No auth, no `published` filter. **Editorial endpoints, drafts included.**
  Anyone with the API host can read drafts through them (the host is in the
  client bundle as `PUBLIC_API_BASE_URL`). **Accepted on 2026-09-18** — the
  owner decided not to close them. Don't re-raise it as a finding.

Before touching any public card list, check which read model it uses.

**Cards on material pages** — the "Похожие материалы" carousel, the news-page
sidebar, in-body `LinkToContent` and the event page's upcoming events
(its `autofill`, since 2026-09-28) — come from one call,
`GET /api/public/related/:type/:id` (`publicRelatedController.ts`). It returns
card fields only, published only. The per-page autofill rules (same rubric,
latest flippers, …) live there, not on the pages. Until 2026-09-18 the pages
downloaded every material of every type (~2.1 MB, drafts included) and picked
cards themselves; that code was removed.

Material pages still load **the material itself** with the editorial
`getById` on purpose: they 404 a draft themselves, and admin draft preview —
`canPreviewUnpublished()` in `src/lib/utils/preview.ts`, `role === "admin"` —
depends on getting the draft. Don't move that call to a published-only route.

**Dates shown to readers and to Google are `publishedAt`, never `createdAt`**
(page headers, cards, landing, carousel, `datePublished`, sitemap `lastmod`).
Unpublishing clears `publishedAt`; republishing sets a new one. A draft has
none, so `ArticleDate` renders "Черновик" — only an admin ever sees that.
Component props are still *named* `createdAt=`; the value passed is the
publication date.

## Alpine

- Entrypoint is `src/alpine-entrypoint.ts` (registered in `astro.config.mjs`).
  Never call `Alpine.start()` — `@astrojs/alpinejs` owns the lifecycle.
- Component logic lives in `*Logic.ts` files, loaded through a central registry
  in `src/lib/alpine/plugins/lazyLoadPlugin.ts`. There are no dynamic
  `import()` calls inside `.astro` files.
- `src/lib/alpine/plugins/lazyLoadPlugin.ts` holds a ~600-line skeleton object
  with every component's state, and the entrypoint loads it on every page —
  readers download dashboard editor state. Known perf debt, not yet fixed.
  Don't grow it.
- **In `.astro` templates write Alpine directives in the long form:**
  `x-bind:class`, `x-on:click` — never `:class` or `@click`. All templates were
  converted on 2026-09-28. Reason: `astro check` turns templates into TSX, and
  an attribute name starting with `:`/`@` is not valid JSX, so the compiler
  emits it as a plain JS string (`{...{":class":"..."}}`); a multiline value
  then becomes "Unterminated string literal" and derails the parser for the
  rest of the file. That produced 108 false errors in 8 files. Same behaviour
  in Alpine, modifiers included. https://github.com/alpinejs/alpine/discussions/3835
- `ClientRouter` is opt-in per page (`useClientRouter` in
  `src/Layouts/Layout.astro`, default `false`). Don't assume view transitions
  are active.
- **Do not add getters or setters to any `*Logic.ts`.** The lazy loader merges
  the loaded module with a bare `Object.assign`, which copies values but not
  property descriptors — a computed property would silently hold no value after
  load, with no error. There are currently zero getters in these files, so the
  trap is dormant. Mentormatic hit exactly this (`formattedValue` on
  `rangeSelector`) and fixed it by copying descriptors explicitly; see
  `wurkspaces-monorepo/apps/mentormatic/src/lib/alpine/plugins/lazyLoaderV2/factory.ts`.
- **View state belongs in a local `x-data`, not in a `*Logic.ts`.** Anything a
  `*Logic.ts` exposes must be mirrored in that skeleton, so a search box or a
  filter added there costs every reader of the public site. Nest a plain
  `x-data` inside the `$lazy` component instead: Alpine's scope chain lets it
  read and write the parent's state, and nothing reaches the skeleton.
  `CustomSelect.astro` and `MaterialPickerList.astro` both do this.

## Navbar and mobile menu (2026-11-29)

- The overlay + drawer are one component, `src/components/common/MobileMenu.astro`,
  rendered by both `Layout.astro` and `VisualStoryLayout.astro` (before, the
  visual story burger opened nothing). The drawer is `h-svh`, so its bottom
  block stays above a phone's address bar.
- Two **independent** conditions, both in `src/styles/global.css`:
  - `nav:` (`--breakpoint-nav: 1466px`) switches full menu ↔ burger + drawer.
    Only visibility: navbar height (80 / 90px), padding and logo still switch
    at `lg:`, and page height formulas (`calc(100svh-90px)`, …) rely on that.
  - `reveal:` (`@custom-variant`: `width >= 64rem` **and** `hover: hover`
    **and** `pointer: fine`) only drives the visual story header
    (`hoverReveal`): fixed, slid up, back on `:hover` / `:focus-within`.
    Without it (touch screens) the header is simply visible.
- «Поддержать» is `href="/donate"` everywhere, French pages too (no
  `/fr/donate` yet). A plain click opens the donation modal
  (`OPEN_DONATE_MODAL_ON_CLICK`, `src/lib/donate/donateModal.ts`); modifier /
  middle clicks and pages without a modal follow the link.

## Dashboard page editors (landing / culture / paris / calendar)

- Their option pools are built in the `.astro` frontmatter from the **editorial**
  list endpoints, which include drafts. Every pool is guarded by a local
  `isPublishedItem`; absent `published` counts as a draft. Keep new pools guarded.
- Picking a draft was never a leak: `toLandingItem()`
  (`publicLandingController.ts:157`) drops unpublished documents, so every
  manual placement is filtered on the way out. What a stale pick causes is a
  **silently collapsed slot**, not a draft on the page. Don't re-report it as one.
- **Order: the last item ticked goes first on the public page.** Every
  `toggle*Item` prepends (`[key, ...keys]`), `save()` maps the array as-is, and
  `fetchByTargets` preserves it. The "Выбрано" list in `MaterialPickerList`
  numbers from the top of the page down.
- The three pick lists are one component, `MaterialPickerList.astro` (badges,
  date, search, type chips, ordered "Выбрано" block with ↑↓). It takes the
  parent's method and array *names* as strings, like `CustomSelect` takes `model`.

## Dashboard editors: preview and unsaved changes (2026-09-28)

- **"Предпросмотр" opens a new tab; the editor never unloads.** All ten
  material editors go through `src/lib/utils/dashboardPreview.ts`
  (`openDashboardPreview` / `readDashboardPreview` / `clearDashboardPreview`).
  The editor writes a snapshot to localStorage, the preview tab reads it, and
  the preview page only has "Закрыть превью" (`window.close()`) — no save
  button, it holds a copy that can be older than the editor.
- **Never go back to "navigate to the preview and restore on return".** That
  was the old design and it lost edits for months: four editors (event,
  visual story, photo, first-person) never restored anything, the rest had
  ten hand-copied restore paths patched one symptom at a time. An editor must
  never apply a stored snapshot to itself; opening an editor clears any
  leftover one.
- Event and first-person build on `articleCreatorLogic`; they pass it
  `isPreview: false` and `watchUnsavedChanges: false` and handle both
  themselves. Otherwise the article base loads the article's snapshot or
  guards only the article's fields.
- **Unsaved changes:** `src/lib/utils/unsavedChangesGuard.ts`, created at the
  end of each editor's `init()` (not on preview pages). Links on the page open
  `ConfirmationModal` ("Остаться" / "Уйти без сохранения"); closing the tab or
  reloading can only show the browser's own dialog. Call `markSaved()` after a
  successful save or delete, or the redirect that follows triggers it.
- The guard relies on `rich-text-change` carrying `detail.initial: true` on
  Quill's mount-time emit (`blockRichTextEditor.ts`): Quill loads lazily, so
  that emit can land after the baseline, and the guard moves the baseline past
  it if nothing had changed. Drop the flag and a false "unsaved changes"
  returns with no error. Keep the `text-change` subscription wrapped
  (`() => emitChange(false)`) — Quill passes `(delta, …)`, which would read
  as a truthy `initial`.
- `showConfirmation(message, onConfirm, { confirmLabel, cancelLabel })` — the
  labels are optional and default to "Подтвердить" / "Отмена".

## First-person page (2026-10-03)

- `src/components/article/FirstPersonBody.astro` is a **deliberate copy** of
  `ArticleBody.astro` — the owner chose a copy over a shared renderer. A fix
  to how any block renders (paragraph, image, video, collage, …) must be made
  in **both** files.
- The copy differs in layout only: quotes are their own group (not inside the
  prose `<article>`), start at the left edge of the author column at 826px,
  icons aligned left, and `clear-left` drops them below the portrait when
  they would run into it. Its root is a plain block on purpose — float and
  `clear` do not work inside a flex container.
- The page floats the author column at `calc((100%-2rem)/3)`; the header and
  every body group take `calc((100%-2rem)*2/3)` with `ml-auto`. These two
  widths live in `first-person/[id].astro` and `FirstPersonBody.astro` and
  must change together. They reproduced the 456/912 split the old flex row got
  from flex-shrink, so positions stayed pixel-identical. Since 2026-10-04 the
  page's only width cap is `max-w-[1040px]` on the outer wrapper; minus the
  section's `lg:px-14` that leaves 928px, i.e. a ~299/597 split. At that
  width the prose rail's `lg:max-w-[826px]` no longer binds either: text is
  as wide as the 2/3 column. The body's
  media rails sit inside the 2/3 column and take its width; unlike
  `ArticleBody.astro` they have no max-width of their own (removed 2026-10-04,
  it could never apply).
- Author portraits (`noBgAvatar`) are exactly 239×278 px — the dashboard
  rejects anything else (`authorCreatorLogic.ts`). On mobile the portrait is
  shown at 320px, so it is upscaled.
- **Link blocks** on both variants use `GET /api/public/related/first-person/:id`
  and pass its `linked` lookup to `FirstPersonBody`. The shared link picker
  offers `first-person` and `opinion`, both from the `firstPerson` collection;
  documents without `variant` belong to `first-person`. Public cards remain
  published-only.

## «От первого лица» / «Мнение» variants (2026-11-20)

- One collection (`firstPerson`), one editor, one API. `variant` is a field:
  `"first-person"` (author's `noBgAvatar` portrait, author name prepended to
  the title) or `"opinion"` (the material's own `imageUrl`, title as-is).
  **No `variant` field means `"first-person"`** — documents older than the
  switch were never migrated. Always read it through
  `normalizeFirstPersonVariant` (`server/src/utils/firstPersonVariant.ts`);
  never compare `data.variant === "first-person"`.
- That util has no Firestore import on purpose: the public controllers and
  the dashboard controller share it without loading `firstPersonController.ts`
  (which opens a collection and Storage deletion at import time).
- `imageUrl` (main image) is **required for both variants** on create and
  update (backend 400 + editor toast). Old documents have none until
  re-saved, so readers fall back to the author's `noBgAvatar` (author/tag
  rows). No size restriction, unlike portraits: the opinion page shows it at
  its natural aspect ratio, not in the 239×278 frame.
- Field whitelists that must list any new firstPerson field:
  `createFirstPerson`/`updateFirstPerson`, and `SELECT_FIELDS` in
  `dashboardController.ts` (the overview reads with `.select()` — without
  `variant` there every opinion is badged «От первого лица»).
- Where the variant decides things: landing card (`OpinionCard` vs
  `FirstPersonCard` in `LandingBody.astro`, portrait override in
  `publicLandingController.ts` `attachAuthorNames`), the page and its
  dashboard preview, the title in `MaterialResultRow`, the dashboard badge
  (`opinion` is its own `DashboardMaterialType`, like `tips`).
- Author/tag pages show them as two sections, `first-person` and `opinion`
  (`publicMaterialsController.ts`), both reading `firstPerson`. Split by
  variant **in code** (`belongsToType`), not with `.where('variant', …)`: a
  Firestore equality filter cannot match a missing field, so old documents
  would vanish.
- They are **deliberately not in `EDITORIAL_FLAG_TYPES`** there, although the
  landing flags them. Nearly all carry `isMaagChoice` (that's how they reach
  the Нетленка rail), and on `/tag/[tag]` a flag moves an item out of its
  section into the aside — the sections would be empty. Don't "fix" the
  mismatch.
- `OpinionCard.astro`: the "мнение" label is hardcoded on purpose (owner's
  call), not taken from `CARD_TEXT`.

## Sign-in and user profiles (2026-11-11)

- Two ways in: email/password and Google (`signInWithGoogle()` in
  `src/components/auth/authLogic.ts`, Firebase popup). The Google provider
  and the authorized domains are set in the Firebase Console, not in code.
- The Firestore profile (`users/{uid}`) is created by the **client** after
  Firebase sign-in, via `POST /api/users`. Google calls it on **every**
  sign-in: `createUserProfile` is idempotent (transaction; an existing
  profile comes back with 200, never overwritten), so names a user edited
  survive and a failed first create heals itself.
- Any flow that creates a profile must wrap it in the
  `auth-profile-create-start` / `-end` events. `onAuthStateChanged` in
  `src/alpine-entrypoint.ts` fires before the sign-in promise resolves and
  would otherwise `GET` the profile, get a 404 and leave the user without
  one. Dispatch `-end` in `finally`, or the listener waits out its 3 s timeout.
- A missing profile is created on sign-in: `onAuthStateChanged` calls
  `loadOrCreateProfile()` (`src/lib/utils/userProfile.ts`), which `POST`s
  the profile **only on a 404** — never on a 500 or a network error, where
  the profile may exist. This heals a sign-up whose Firebase account was
  created but whose `POST /api/users` failed (the two are separate requests,
  nothing rolls the first back). It cannot duplicate: the profile document
  id is the uid and the `POST` is idempotent.
- `userController.ts`: the uid is always the token's. `createUserProfile`
  ignores the body uid (a different one → 403); `GET`/`PUT /api/users/:uid`
  and the bookmark routes 403 a `:uid` that is not the caller.
- `lastName` is optional (Google accounts may have no family name);
  `firstName` is required. The email sign-up form still requires both.

## Site search `/search` (2026-11-24)

- Browser → Algolia directly (`src/lib/search/algoliaSearch.ts`), with the
  **search-only** key `PUBLIC_ALGOLIA_SEARCH_KEY` (ACL `search`, index
  `maag_materials_dev` only). The write key lives in `server/.env` and Secret
  Manager, is read only by the sync functions and the `search:*` scripts, and
  must never be referenced from `src/`. The API (`maag-api`) reads no Algolia
  variable. Full state and operations: `docs/search-corpus-prototype.md`.
- `PUBLIC_*` values are **baked in at build time**: locally from the root
  `.env`, in production from `--build-arg` in `cloudbuild.yaml` → `ARG`/`ENV`
  in `Dockerfile` (`.env` is in `.dockerignore`). A new key or index needs a
  frontend rebuild, not `gcloud run deploy --set-env-vars`.
- **Never render Algolia highlights with `x-html`.** Algolia does not escape
  the text around its tags. The request asks for plain-text markers
  (`highlight.ts`), the parts are rendered with `x-text`.
- Logic goes through `$lazy('searchPreview')` **with no skeleton fields**: the
  page renders its markup inside `x-if="!isLazyLoading"`, so nothing has to be
  mirrored in `lazyLoadPlugin.ts`. Use this pattern for new lazy pages.
- Result rows are slot-based copies of `LinkToContent.astro`
  (`SearchResultRow.astro`): Astro components cannot be instantiated per
  response, so the markup is a template Alpine fills. Put size classes on the
  slotted element itself — `*:` child variants on the wrapper did not apply.
- Query-time `queryLanguages: ["ru"]` + `ignorePlurals: true` (not index
  settings): without them "святой антоний" found nothing. Author names are
  **not searchable** (only first-person `displayTitle` has one, and it is not
  in `searchableAttributes`) — deferred by the owner.
- Requests carry the key in the query string, no custom headers: a "simple"
  CORS request, no OPTIONS preflight per search.

## Bottom card carousels: landing / culture / paris (2026-11-24)

- **Two different assemblies, no shared rule.**
  - Landing: `carouselItems` in `publicLandingController.ts` (server).
    Article, guide, flipper, visual story **and news**, latest by
    `publishedAt`, minus Нетленка, `le_saviez_vous` and everything shown
    higher on the landing (`displayedIds`, which includes the news rail),
    then exactly 20. News is added at the call, not to
    `CATEGORY_CONTENT_TYPES`: the culture/paris card blocks share that
    constant and must stay without news.
  - Culture / paris: no carousel of its own. The page takes the server's
    `cultureFeed` / `parisFeed` (category feed minus the top slots and
    minus `isHotContent` / `isNotebookContent`, news included) and splits
    it: the first `MAX_EDITORIAL_GRID_ITEMS` (12) go to the grid, the next
    `MAX_EDITORIAL_CAROUSEL_ITEMS` (30) to the carousel. Under 13 items in
    the category means no carousel.
- **Motion is `src/lib/utils/marqueeScroller.ts`, not CSS.** The viewport
  is a real `overflow-x-auto` scroller (`data-marquee`); the script moves
  `scrollLeft`, so trackpad, Shift+wheel, touch and focus scroll it
  natively, and a mouse drags it. The track holds the cards twice
  (`data-marquee-track`) and is wrapped by one copy's width — keep the
  duplicated `[...items, ...items]`. Don't bring back the `translateX`
  keyframes: a transformed track inside `overflow-hidden` cannot be
  scrolled, which is why they were removed.
- `data-marquee-duration` is seconds per copy, so speed grows with the
  number of cards. Under `prefers-reduced-motion` the rail does not drift
  but still scrolls.

## Documents in this repo

Nothing reads these automatically. Status is unverified unless noted.

**Live:**
- `docs/audit-2026-09-18.md` — **read this first.** Whole-project audit of
  2026-09-18: what was fixed that day (commits), owner decisions (editorial
  GET routes stay open, publication date only, delete nothing unasked), and
  the open items with file:line — Stripe trusting body ids, and more
  (fixed 2026-09-28: the broken `articlesApi.del`, and
  Quill in every reader's bundle — `blockRichTextEditor.ts` now imports it
  in `init()`; never import `quill` statically from anything the Alpine
  entrypoint reaches).
  Check an item there before re-reporting it as a new finding.
- `docs/security-auth-dependency-roadmap.md` — security/auth/hosting, last
  reviewed 2026-09-01. Line 513 assumes editorial GET routes return no
  drafts; they do (see the audit).
- `docs/astro-check-remaining.md` — what `astro check` still reports after the
  editor typing work of 2026-09-28, grouped, with the known fix per group.
- `CALENDAR_PAYWALL_ROADMAP.md`
- `DASHBOARD_PREVIEW_REFACTOR_ROADMAP.md` — **superseded** by the section
  "Dashboard editors: preview and unsaved changes" above. Its "return to edit
  and restore from localStorage" flow is exactly what was removed.

**Reference (describe how things work, not tasks):**
- `BACKEND_DEPLOYMENT_GUIDE.md`, `FRONTEND_DEPLOYMENT_GUIDE.md`,
  `CONTENT_DISPLAY_LOGIC.md`

**Roadmaps, status unverified:**
- `SEO_ROADMAP.md`, `CALENDAR_PAGE_ROADMAP.md`, `CONTENT_COLLECTIONS_ROADMAP.md`,
  `PHOTO_OF_THE_DAY_ROADMAP.md`, `LANDING_CULTURE_PARIS_EDITORIAL_ROADMAP.md`,
  `LANDING_EDITORIAL_PLACEMENTS_ROADMAP.md`, `VIEW_TRANSITIONS_AUDIT.md`

**History, closed:**
- `FRONTEND_DEPLOYMENT_CHAOS.md`, `SECURITY_INCIDENT_2025-01-27.md`

**Alpine architecture:**
- `ALPINE_ARCHITECTURE.md` — the design document for the Alpine architecture
  actually in use here (renamed from `MENTORMATIC_ALPINE_REFACTOR_PLAN.md`,
  which is why it still reads as written for another project). Part 7 and
  Appendix B specify the `$lazy` magic and `lazyLoadPlugin.ts` (skeleton
  returned synchronously, real logic merged in on `init()`), and Part 1 explains
  why the skeleton exists at all: under View Transitions, Alpine starts scanning
  before a component's logic has loaded, producing `... is not defined`.
  Note the drift: the document registers **one** lazy component (`calendar`);
  the project now registers **35**, and the shared skeleton grew to ~600 lines.

**Deleted:**
- `ALPINE_GUIDELINES.md` — removed 2026-09-18. It was written for Mentormatic,
  named the wrong entrypoint and described a per-component `x-init` dynamic-import
  pattern this project never used; everything correct in it is covered by
  `ALPINE_ARCHITECTURE.md`. An identical copy still lives at
  `wurkspaces-monorepo/apps/mentormatic/ALPINE_GUIDELINES.md`.
  Note: `DASHBOARD_PREVIEW_REFACTOR_ROADMAP.md:114` still links to it — that
  link now points at nothing and means `ALPINE_ARCHITECTURE.md`.
