# PizzaHub — Server (Express API)

All PizzaHub business APIs live here. The only Next.js API route is the
Better Auth handler in the client repo (`src/app/api/auth/[...all]`, moved
there at the project owner's request 2026-12-14); this server verifies its
JWTs via JWKS. The client talks to this server over HTTP for everything else.

## Stack
Express 5 · MongoDB (driver, single shared `MongoClient`) · JWKS JWT
verification (`jose`, against `<CLIENT_URL>/api/auth/jwks`) · Stripe
Checkout (subscriptions, **no webhooks**) · ImgBB uploads (`multer`) ·
CORS (client origin + localhost:3001, credentials allowed).

## Run locally
```bash
npm install
cp .env.example .env   # fill values (names below; never commit real secrets)
node index.js          # http://localhost:8000 (PORT env; does not listen when NODE_ENV=production)
```

## Environment variables (names only)
`MONGODB_URI`, `MONGODB_DB` (default `groupdb`), `CLIENT_URL` (also the
auth/JWKS origin), `PORT`, `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`,
`IMGBB_API_KEY`. Auth secrets (`BETTER_AUTH_SECRET`, Google OAuth) now live
only in the client repo's server-side env. There is intentionally **no**
`STRIPE_WEBHOOK_SECRET`.

## MongoDB connection (TopologyClosed fix)
The top of `index.js` (single-file server; formerly `db.js`, inlined at the
owner's request) creates **one** `MongoClient`, cached on `globalThis`, with a cached
connect promise (`getDb()`). The client repo's auth uses the identical
pattern inside its `lib/auth.js` (separate process) against the same database.
The client is never closed
per-request, so Vercel/serverless reuse cannot hit `MongoTopologyClosedError`
from our lifecycle handling. Indexes are created once (lazily, cached):
unique sparse on `transactions.stripeSessionId` / `stripeInvoiceId`,
`menuItems {status,isActive,price}` + `{vendorId,status}`,
`orders {customerId/vendorId,status,createdAt}` + `{itemId,deliveryDate,customerId}`.

## Collections
Better Auth owns `user` (actual name — verified in DB), `account`, `session`,
`verification`. Business collections:
- `menuItems`: `vendorId` (user id string), `itemName`, `category`,
  `description`, `price`, `location`, `images[]` (ImgBB URLs),
  `status` (`pending|approved|rejected|inactive`), `isActive`, timestamps.
- `orders`: `itemId`, `vendorId`, `customerId`, `deliveryDate` (YYYY-MM-DD),
  `deliveryAddress`, `message`, `status` (`pending|accepted|rejected|cancelled`),
  `price` (snapshot from DB at order time), timestamps.
- `transactions`: `vendorId`, `plan`, `amount`, `currency`,
  `stripeSessionId` (unique), `stripeSubscriptionId`, `stripeInvoiceId`
  (unique), `status`, `createdAt`, `verifiedAt`.
- `user` PizzaHub fields: `role` (`customer|vendor|admin`), `isBlocked`,
  `businessName`, `restaurantLocation`, `phone`, `subscriptionPlan`
  (`free|premium`), `subscriptionExpiresAt`, `stripeCustomerId`,
  `stripeSubscriptionId`, `cancelAtPeriodEnd`, `roleAssignedAt`.

## Auth, roles & JWT middleware
- Better Auth (email/password + Google) runs in the client repo's Next.js
  route handler (`pizzahub-client/src/app/api/auth/[...all]/route.js` →
  `toNextJsHandler(auth)`, config in `src/app/lib/auth.js`). Express no
  longer mounts `/api/auth/*` (verified: returns 404 here).
- `databaseHooks.user.create.before` forces public signups to
  `customer`/`vendor` only (anything else → `customer`); `subscriptionPlan`
  is always `free`, `isBlocked` always `false` at signup. Admin is **never**
  self-registrable — promote in MongoDB only (below).
- Google users default to `customer`; `POST /api/me/onboarding-role` lets a
  user pick `customer|vendor` **once** (`roleAssignedAt` guard), never `admin`.
- Protected APIs require `Authorization: Bearer <jwt>`. `verifyToken`
  verifies signature + expiry with `jose.jwtVerify` against the Better Auth
  JWKS at `${CLIENT_URL}/api/auth/jwks` (EdDSA, served by Next), loads the user by
  `sub` from MongoDB, rejects blocked users (403), and attaches the **DB**
  user/role. `requireRole("vendor"|"customer"|"admin")` then enforces
  401 (unauthenticated) vs 403 (wrong role). Roles/IDs from bodies/queries
  are never trusted. `PATCH /api/me/profile` allow-lists only
  `name,image,businessName,restaurantLocation,phone` — role/plan/blocked
  can never be self-edited.

## Plans & menu rules (backend-enforced)
Free vendors: max 3 `pending|approved` + active items (`freeLimitReached`),
checked on create, on re-activation, and on admin approval. Premium:
unlimited. New items are always `status:"pending"`; vendors can never set
status; editing an approved item returns it to `pending`. Only
`approved && isActive` items are public/orderable.

## Stripe Premium subscription — NO webhooks
`STRIPE_PRICE_ID` **must be a recurring Price**. Verified 2026-12-14 against
the live Stripe account: the owner-supplied `price_1UmSo9FdOUpKZxsuo9ttI9mg`
is **one-time** (USD 200.00, `recurring: null`) and cannot be used in
`mode:"subscription"`; the same product already has recurring monthly
`price_1UmT6UFdOUpKZxsuXsXJyrpk` (USD 200.00/month), which is what `.env`
configures. `getPremiumPrice()` retrieves the configured Price from Stripe
on first use and **throws a loud, instructive error if it is not recurring**
— it never silently substitutes or creates another Price. To change plans:
create a recurring monthly Price on the Premium product in Stripe and set
`STRIPE_PRICE_ID` to its ID server-side.

Flow (direct Stripe retrieval only — there is no webhook endpoint, secret,
listener, or signature verification anywhere):
1. `POST /api/stripe/create-checkout-session` (vendor JWT): syncs current
   subscription first; rejects (409) if one is already active; creates a
   Checkout Session `mode:"subscription"`, `customer` = vendor's Stripe
   customer (created from the **session** email), metadata +
   `subscription_data.metadata` + `client_reference_id` = authenticated
   vendor id, line item = configured recurring Price ×1,
   success URL `…/payment-success?session_id={CHECKOUT_SESSION_ID}`.
2. `POST /api/stripe/verify-payment` (vendor JWT, body: `{sessionId}` only —
   nothing else is trusted): retrieves the Checkout Session (expanded
   subscription+latest invoice), checks owner metadata, `mode`, `complete`,
   `payment_status:"paid"`, Price ID, quantity 1, amount, currency,
   subscription `active|trialing`, invoice `paid`. Only then updates the
   Better Auth `user` doc (`subscriptionPlan:"premium"`,
   `subscriptionExpiresAt` = verified period end, Stripe refs) via a matched
   `updateOne`, and records the transaction idempotently (unique indexes on
   session/invoice ids; re-verification is safe).
3. `GET /api/stripe/subscription-status` / `POST /api/stripe/sync-subscription`:
   retrieve the saved Subscription (+latest invoice) from Stripe and
   reconcile plan/expiry/cancel-at-period-end with MongoDB. Called when the
   vendor opens Subscription, on dashboard loads, and **before any
   premium-only operation** (item create/activate, admin approval) — the DB
   `subscriptionPlan` alone is never trusted for granting Premium.
   Cancellation: `POST /api/stripe/cancel-subscription` sets
   `cancel_at_period_end:true` (ownership-checked); Premium is retained
   until the verified paid-through period end, then sync downgrades to free.
   Renewal/payment-failure/expiry are handled the same way: next sync reads
   Stripe's actual state. Limitation (no webhooks): Stripe-side changes are
   detected at next sync/premium-operation, not instantly pushed.
4. `GET /api/admin/transactions`: read-only; admins cannot edit records.
Customer food orders never touch Stripe.

## ImgBB
`POST /api/upload/menu-image` (vendor JWT) and `POST /api/upload/image`
(any authenticated user; optional profile images): `multer` memory storage,
5 MB limit, JPG/PNG/WebP only, server-side upload to
`https://api.imgbb.com/1/upload` with `IMGBB_API_KEY` (server-only), returns
only `{url,displayUrl,thumb}`. Menu creation requires an uploaded image URL.

## API summary
Auth/users: `/api/auth/*` is served by the client repo's Next route handler;
here: `GET /api/me`, `PATCH /api/me/profile`,
`POST /api/me/onboarding-role`.
Uploads: `POST /api/upload/menu-image`, `POST /api/upload/image`.
Menu: `GET /api/menu-items` (public; `search,category,location,sortBy=price,
order=asc|desc,page,limit=12,featured=1`), `GET /api/menu-items/featured`,
`GET /api/menu-items/:id` (public if approved+active, else owner/admin),
`POST /api/menu-items`, `GET /api/vendor/menu-items`,
`PUT /api/vendor/menu-items/:id`, `PATCH …/:id/availability`,
`DELETE …/:id`.
Orders: `POST /api/orders` (customer; dup active same item+date → 409),
`GET /api/orders/customer`, `PATCH /api/orders/customer/:id/cancel` (pending
only), `GET /api/orders/vendor`, `PATCH /api/orders/vendor/:id`
(`{action:"accept"|"reject"}`, pending only).
Stripe: `POST /api/stripe/create-checkout-session|verify-payment|
sync-subscription|cancel-subscription`, `GET /api/stripe/subscription-status`.
Dashboards: `GET /api/dashboard/vendor`, `GET /api/dashboard/customer`.
Admin: `GET /api/admin/stats|users|menu-items|transactions|orders`,
`PATCH /api/admin/users/:id/block`, `PATCH /api/admin/menu-items/:id/status`
(`approved|rejected|inactive`), `DELETE /api/admin/menu-items/:id`.
Health: `GET /`, `GET /api/health`.

## Search/sort/pagination (Challenge 1)
Public `GET /api/menu-items` builds a Mongo query from sanitized params:
`search` (regex-escaped, matched on name/description/location/category),
`category` (normalized to the 6 canonical categories, slugs accepted),
`location` (regex-escaped), `sortBy=price&order=asc|desc`, `page`/`limit`
(clamped 1–50). Visibility filter `status:"approved", isActive:true` is
always applied server-side. `featured=1` ranks Premium-vendor items first.

## Admin account setup (secure)
1. Register normally at `/signup` (Customer or Vendor).
2. In MongoDB `groupdb.user`, find that document by email and set
   `role: "admin"` (only the actual Better Auth user collection; inspect
   first — never create a duplicate user). Optionally set `roleAssignedAt`.
3. Sign out/in; the client refetches `/api/me` and routes to Admin.
Never expose passwords/tokens in admin APIs (`pubUser` allow-list).

## Deployment
Vercel (`vercel.json` → `@vercel/node`, all routes to `index.js`); set all
env vars above on the server project. `CLIENT_URL` = deployed client origin
(also the JWKS origin — the client must be deployed for token verification
to work). Google redirect is now `<client-origin>/api/auth/callback/google`
(configured on the client deployment). In production the Express app
exports instead of listening (Vercel handler); locally `node index.js`
listens on `PORT`.
