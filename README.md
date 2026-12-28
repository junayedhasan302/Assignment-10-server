# Assignment-10 Backend (`server/`)

Express.js (ES Modules) REST API for the **Assignment-10** community Buy & Sell Marketplace.

## Stack
- Node.js `v24.18.0` (ES Modules)
- Express `5.3.0`
- MongoDB Node.js Driver `7.x`
- Better Auth (`mongodbAdapter` + `jwt` plugin) + `jose` JWKS verification
- Stripe (`stripe`) + Google Gemini (`@google/genai`)

## Setup & Commands
```bash
npm install
cp .env.example .env
npm run dev      # http://localhost:5000 (node --watch)
npm start        # Production start
npm test         # Runs node --test integration suite (uses mongodb-memory-server)
```

## Modules (`src/module/`)
- `auth/` — Seller registration & `/api/auth/me` (alongside Better Auth `/api/auth/*`)
- `user/` — Profile, wishlist, admin user management
- `sellerApplication/` — Seller applications & admin review
- `category/` — Category CRUD with attached-listing delete protection
- `listing/` — Listing CRUD, moderation, backend search/filter/sort/pagination
- `order/` — Order placement, shipping/delivery transitions, admin refunds
- `payment/` — Stripe Checkout session creation & idempotent `POST /api/payments/checkout-verify`
- `review/` — Post-delivery single-review-per-order & admin moderation
- `analytics/` — MongoDB aggregation pipelines for User, Seller, and Admin dashboards
- `ai/` — Gemini AI Shopping Assistant backed by live MongoDB listings
