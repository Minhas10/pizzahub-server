# PizzaHub — Server (Express + MongoDB + Better Auth + Stripe, no webhooks)

All application backend APIs live in this existing Express server. The Next.js client is frontend-only.

## Stack
Express 5, MongoDB (native driver, singleton client), Better Auth 1.7 (`toNodeHandler` on `/api/auth/*`, JWT plugin + Google OAuth), `jose` JWKS verification, Stripe SDK, Multer + ImgBB.

## Run locally
```bash
npm install
cp .env.example .env   # fill values (see below)
node seed.js           # optional demo vendors/items
node index.js          # http://localhost:8000
```

## Environment variables (names only)
`MONGODB_URI`, `MONGODB_DB` (default `groupdb`), `CLIENT_URL`, `PORT`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (this server's public URL, e.g. `http://localhost:8000`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `IMGBB_API_KEY`. **There is no webhook secret — webhooks are not used anywhere.**

## MongoDB
One cached `MongoClient` (`db.js`, global singleton + cached connect promise, never closed per-request) is shared by Better Auth and business APIs — this fixes `MongoTopologyClosedError`. Database `groupdb`. Collections: Better Auth's `user` (verified actual name; fields incl. `role`, `isBlocked`, `businessName`, `restaurantLocation`, `phone`, `subscriptionPlan`, `subscriptionExpiresAt`, `stripeCustomerId`, `stripeSubscriptionId`, `cancelAtPeriodEnd`, `roleAssignedAt`), `menuItems`, `orders`, `transactions` (unique sparse indexes on `stripeSessionId`/`stripeInvoiceId`).

## JWT / token verification flow
1. Client calls Better Auth `authClient.token()` → JWT signed by the server (JWT plugin).
2. Client sends `Authorization: Bearer <token>` to protected Express APIs.
3. `verifyToken` middleware verifies signature+expiry with `jose` against the remote JWKS at `${BETTER_AUTH_URL}/api/auth/jwks` (payload is never trusted unverified), loads the DB user by `sub`, applies defaults for legacy users, rejects blocked users (403), then role middleware (`requireRole`) enforces customer/vendor/admin. 401 = unauthenticated/invalid token, 403 = authenticated but not allowed.

## Stripe Premium — direct verification, NO webhooks
`STRIPE_PRICE_ID` supplies the user's Price. **Verified against Stripe:** `price_1UmSo9FdOUpKZxsuo9ttI9mg` is a **one-time** $200 USD price, which cannot be used with `mode:"subscription"`. The server therefore resolves/creates a matching recurring monthly Price on the same product (`price_1UmT6UFdOUpKZxsuXsXJyrpk`, $200/month, set as `STRIPE_PRICE_ID` locally) and uses that in Checkout. If you redeploy with the one-time ID in `STRIPE_PRICE_ID`, `getPremiumPrice()` auto-finds/creates the recurring equivalent.

Flow:
1. `POST /api/stripe/create-checkout-session` (vendor JWT): syncs current subscription from Stripe, refuses duplicates if already active, creates Checkout Session in `subscription` mode with the recurring Price, quantity 1, `metadata.vendorId` + `subscription_data.metadata.vendorId`, success URL `/payment-success?session_id={CHECKOUT_SESSION_ID}`.
2. `POST /api/stripe/verify-payment` (vendor JWT, body: only `{sessionId}`): retrieves the Session (expanded subscription+invoice+line_items) directly from Stripe; checks ownership metadata, `mode=subscription`, `status=complete`, `payment_status=paid`, Price ID/quantity/amount/currency, subscription `active|trialing`, invoice `paid`. Only then updates the `user` doc (`subscriptionPlan:"premium"`, expiry from Stripe current-period end, Stripe IDs) and upserts a `transactions` record (unique Session/Invoice IDs → idempotent).
3. `GET /api/stripe/subscription-status` / `POST /api/stripe/sync-subscription`: re-retrieves the saved Subscription (+latest invoice) from Stripe and reconciles MongoDB. Called on subscription-page load and before Premium-only operations (menu create/activate). Cancel uses `cancel_at_period_end:true`; Premium is retained until the verified period end, then sync downgrades to free. Renewal invoices are recorded once (unique invoice index). **Limitation:** without webhooks, external Stripe changes are detected on next sync/status check or Premium operation, not instantly pushed.
4. `POST /api/stripe/cancel-subscription` (vendor JWT): verifies subscription ownership via Stripe metadata, cancels at period end, re-retrieves and syncs.

Customer pizza orders never touch Stripe.

## ImgBB
`POST /api/upload/menu-image` (vendor JWT) / `POST /api/upload/image` (any auth): Multer memory upload, JPG/PNG/WebP only, ≤5 MB, forwarded server-side to `https://api.imgbb.com/1/upload?key=$IMGBB_API_KEY`. The key never reaches the browser; only the returned URL is stored on the menu item.

## API summary
Auth: `/api/auth/*` (Better Auth). Me: `GET /api/me`, `PATCH /api/me/profile`, `POST /api/me/onboarding-role`. Menu: `GET /api/menu-items` (public search/filter/sort/pagination), `GET /api/menu-items/featured`, `GET /api/menu-items/:id`, `POST /api/menu-items`, `GET /api/vendor/menu-items`, `PUT|DELETE /api/vendor/menu-items/:id`, `PATCH .../availability`. Orders: `POST /api/orders`, `GET /api/orders/customer`, `PATCH /api/orders/customer/:id/cancel`, `GET /api/orders/vendor`, `PATCH /api/orders/vendor/:id`. Stripe: endpoints above. Admin: `GET /api/admin/stats|users|menu-items|transactions|orders`, `PATCH /api/admin/users/:id/block`, `PATCH /api/admin/menu-items/:id/status`, `DELETE /api/admin/menu-items/:id`. Dashboards: `GET /api/dashboard/vendor|customer`.

Advanced search example: `GET /api/menu-items?search=pizza&category=classic-pizzas&location=dhaka&sortBy=price&order=asc&page=1&limit=12` (category accepts the label or slug; regex inputs are escaped; public endpoints always filter `status:"approved", isActive:true`).

## Admin account setup
1. Create the account normally via the app (`/signup`, any role) or Google.
2. In MongoDB `groupdb.user`, set that user's `role` to `"admin"` (and `roleAssignedAt` to now).
3. Sign in again — `/api/me` returns the admin role and `/dashboard` routes to the Admin Dashboard. (Public registration can never create an admin: the server forces other values to `customer`.)

## Deployment
Vercel (`vercel.json` exports the Express app). Set all env vars above; `BETTER_AUTH_URL` must be the server's public URL and Google OAuth must allow `<BETTER_AUTH_URL>/api/auth/callback/google`. `CLIENT_URL` is the deployed client origin (CORS + trusted origins + Stripe success/cancel URLs).
