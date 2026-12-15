# ValuTir project guide

ValuTir is a subscription tracker with a Symfony JSON API and a React single-page application. The repository root combines the backend and frontend Docker Compose files.

## Repository layout

```text
.
├── docker-compose.yml       # Includes backend and frontend Compose definitions
├── backend/                 # Symfony 7.4 API (PHP 8.3)
│   ├── src/
│   │   ├── Admin/           # OperatorReport: the read-only admin page's figures and account lookup
│   │   ├── Controller/      # API and health endpoints
│   │   ├── Dto/             # Request DTOs and validation
│   │   ├── Entity/          # Doctrine entities (User, Subscription, Purchase, ...)
│   │   ├── EventSubscriber/ # JSON API exception handling
│   │   ├── Mail/            # EmailFactory and plain-text conversion for branded emails
│   │   ├── Payment/         # Stripe Checkout, webhook handling, free-plan limit
│   │   ├── Repository/      # User-scoped persistence queries
│   │   ├── Security/        # API auth error responses
│   │   └── Service/         # Subscription business logic
│   ├── migrations/          # Doctrine migrations
│   ├── templates/email/     # Twig email templates; layout.html.twig is the shared branded layout
│   ├── tests/               # PHPUnit tests
│   └── docker/              # FrankenPHP image (Dockerfile targets: dev, prod), Caddyfile, PHP ini files
└── frontend/                # React 18 + TypeScript + Vite application
    ├── src/
    │   ├── components/      # Shared, subscription, and calendar UI
    │   ├── context/         # Authentication and MUI theme providers
    │   ├── hooks/           # Calendar-event logic
    │   ├── pages/           # Route-level screens
    │   ├── services/        # API calls (authentication, account, subscriptions, business, contact, calculator list)
    │   ├── styles/          # app.css (global, imported once in main.tsx) and page stylesheets
    │   ├── test/            # Vitest/React Testing Library tests
    │   ├── types/           # Domain/API TypeScript types
    │   └── utils/           # Recurrence and calendar helpers
    ├── build/               # Build-time helpers (Cloudflare _headers generation)
    └── docker/              # Vite dev image
```

## Backend

### Authentication and authorization

- Symfony Security uses the `User` entity as the identity provider, keyed by email.
- `POST /api/login_check` authenticates JSON `{ "email", "password" }`, and LexikJWTAuthenticationBundle answers 204 with the JWT in the `__Host-valutir_session` cookie (`HttpOnly`, `Secure`, `SameSite=Strict`, host-only), never in the body. `App\Security\SessionCookie` owns that cookie: `start()` issues a fresh one (password change), `end()` expires it (logout, logout everywhere, password reset, email change, account deletion), and every 401 for a request that carried it expires it too. The API reads the token from that cookie only; an `Authorization` header is ignored. Never return a token in a response body.
- JWTs are stateless and have a 24-hour TTL.
- CSRF: `App\Security\RequestOriginCheck` refuses (403) every `POST`, `PUT`, `PATCH` and `DELETE` under `/api` whose `Origin` isn't `FRONTEND_URL`, sign-in included, because `SameSite` treats sibling subdomains as the same site. Only the Stripe webhook and one-click unsubscribe are exempt (signed). `GET` endpoints must not change state. HTTP tests send the app's origin with `App\Tests\Support\AppRequest::server()`.
- Token revocation: `POST /api/logout` adds the current token to Lexik's blocklist (`cache.jwt_blocklist`). The blocklist and rate limiters/login throttling (`cache.rate_limiter`) are PostgreSQL-backed pools (`cache_items` table, `cache.yaml`) so they survive deploys and are shared across instances; keep such state out of `cache.app`, which is per-container filesystem. Every rate limiter (`framework.yaml`) and the login throttling (`security.yaml`) must set `lock_factory: app.rate_limiter.lock_factory`: a PostgreSQL advisory lock (`services.yaml`) that stops parallel requests from all reading the same count and getting past the limit (`RateLimiterLocksTest` enforces it). Tests swap both pools for array adapters and the lock store for an in-memory one. Every JWT also carries a `tv` claim matching `User::$tokenVersion`; `TokenVersionListener` rejects mismatches. Call `User::revokeAllTokens()` whenever every session must end (sign out everywhere, password change or reset, email change).
- Public endpoints: `/api/login*`, `/api/register` (including `/api/register/verify-email`, link token), `/api/contact`, `/api/reset-password*`, `/api/profile/email/confirm`, `/api/reminders/unsubscribe` (signed token), and `/api/billing/webhook` (Stripe signature). All other `/api` endpoints require a fully authenticated user, and `/api/admin/*` requires `ROLE_ADMIN` in `access_control` (`AdminAccessTest`).
- `ApiAuthenticationEntryPoint`, `ApiAccessDeniedHandler`, and `ApiExceptionSubscriber` keep API errors JSON-shaped.
- Do not read, print, grep, expose, log, commit, or repeat values from local `.env` files (`.env`, `.env.local`, `.env.ci`, `.env.dev`, `.env.test`, ...), JWT keys (`config/jwt/*.pem`), or environment dumps (`printenv`, `env`, `docker compose config`, `docker inspect`, `debug:dotenv`). Use the committed templates (`.env.dist`, `.env.sample`) for variable names. For AI agents this is enforced by `.claude/settings.json` and `.claude/hooks/block-env-secrets.py`; treat a block as intended and ask the user instead of working around it.

### Persistence

- PostgreSQL 16 is the database; Doctrine ORM uses PHP attributes and Doctrine migrations.
- Emails are case-insensitive: always go through `User::setEmail()` / `User::normalizeEmail()` (trim + lowercase) and look users up with `UserRepository::findOneByEmail()`, never `findOneBy(['email' => ...])`. The security provider uses `UserRepository::loadUserByIdentifier()`, and the database enforces lowercase with `CHECK (email = LOWER(email))` next to the unique index.
- `user`: ID, unique email, JSON roles, hashed password, name, `createdAt`, default currency, token version, IANA `timezone` (default `Europe/Berlin`), reminder settings (`remindersEnabled`, `remindersProcessedOn`), the paid unlock (`unlockedAt`), and email verification (`emailVerifiedAt` plus the latest link's token hash and expiry).
- Email verification (`App\Service\EmailVerificationService`): new accounts start unverified and are emailed a 24-hour link; only the SHA-256 hash of its token is stored, and only the latest link works. An unverified account can sign in and track subscriptions, but `CheckoutService` refuses payment (403) and reminders skip it (`User::canReceiveReminders()`, `UserRepository::findReminderRecipients()`). Any new feature that emails the user, charges them, or shares their data with a third party must require `User::isEmailVerified()`. A completed password reset or email change calls `User::markEmailVerified()`, since both prove control of the inbox.
- `subscription`: belongs to a user through a required `user_id` FK with `ON DELETE CASCADE`; it stores monetary, cadence, status, date, notes, payment, trial, household-sharing, and audit information.
- Household sharing: `householdShared` + `householdSize` (2-10 people, the owner included) split a bill equally; personal subscriptions only. Always set both through `Subscription::setHouseholdSharing()`. Frontend share maths lives in `src/utils/householdShare.ts`.
- Billing dates: charges are counted from the stored `nextBillingDate` with month-end clamping (`App\Billing\BillingSchedule`, mirrored by `frontend/src/utils/buildRecurringOccurrences.ts`; keep them in sync). "Today" for a user is their local calendar day (`App\Billing\UserTime`); servers and the database stay on UTC. Use the `App\Clock\Clock` interface instead of `new \DateTimeImmutable()` in code that the scheduled commands run.
- Reminders: `backend/bin/scheduled-run` runs `app:subscriptions:advance-billing-dates`, `app:reminders:send` and `cache:pool:prune` (expired cache rows) in that order: hourly from a systemd timer in production, and in a loop by the local `scheduler` Compose service (see `docs/scheduled-commands.md`). Add a new scheduled command to that script, nowhere else. `reminder_log` has a unique key per subscription, kind, and charge date so a charge is reminded once; lead times live in `App\Reminder\ReminderPolicy` (mirrored in `frontend/src/utils/reminders.ts`): a default per cadence and for trials, or the subscription's own `reminderLeadDays` (1 to 30, null = default), a paid feature. `SubscriptionService` refuses a changed choice without paid features (403) but accepts the stored one sent back, and the planner ignores a stored choice once paid features are gone.
- Subscription repository queries must remain scoped to the authenticated user. `findOneByIdAndUser()` is the pattern for single-record access.
- Payments (`App\Payment`, `docs/payments.md`): a one-time unlock, €19.99 VAT included, on Stripe-hosted Checkout. Price, currency, and product live in `UnlockOffer` and are never taken from a request. `User::$unlockedAt` is server-owned: only `StripeWebhookHandler` sets or clears it, after `StripeWebhookVerifier` checks the signature, and only for a `purchase` row the server created whose figures match. Keep webhook handling idempotent (one-way status transitions on a row locked `FOR UPDATE`) and never log webhook bodies (they hold buyer PII). Gate every paid feature on `User::hasPaidFeatures()` (the unlock, or `ROLE_ADMIN`, so the operator can use and test paid tools without paying) and the frontend on `paidFeatures` from `GET /api/billing`; `isUnlocked()`/`unlocked` mean only that the account paid. Free accounts are limited to `FreePlanLimit::MAX_ACTIVE_SUBSCRIPTIONS` active or trial subscriptions (the prerendered public pages state it from `LEGAL.freeActiveLimit` in `src/legal.ts`; change both and the README together, `FreePlanLimitTest` fails in CI when they differ); enforce it with `FreePlanLimit::assertCanSave()` inside the transaction of every write that can make a subscription active. Purchases keep their row on account deletion (`user_id` SET NULL) for bookkeeping. `STRIPE_MODE` (`test` default, `live` only with `APP_ENV=prod`) must match the key's prefix (`StripeKeyPolicy`); never weaken that check, never use or ask for live keys outside production, and use made-up `sk_test_…`-shaped strings in tests.
- Subscription statuses are `active`, `trial`, `paused` and `cancelled` (`Subscription::STATUSES`). A new subscription is `active` or `trial` (the add form offers only those); `paused` is chosen when editing: not charged, not reminded, not counted in totals or the free-plan limit, with an optional `resumesOn` date on which `app:subscriptions:advance-billing-dates` makes it active again (only if it fits the free-plan limit). `cancelled` is set only through the cancel flow; the edit form keeps it unchanged.
- `manageUrl`: an optional link to the provider's manage or cancel page, `https` only with a real domain (`Assert\Url`, max 2048). The server never fetches it (no SSRF surface); the frontend renders it only through `safeManageUrl()` with `rel="noopener noreferrer"`. The common-services list (`frontend/src/data/services.ts`, about 120 services) prefills it; it has no prices. Its logos are self-hosted files in `public/service-icons`, made from Simple Icons (CC0, pinned version) by `node build/serviceIcons.ts <slug>…`; a brand Simple Icons doesn't carry, or a wordmark unreadable at tile size, gets a letter tile, and logos are never drawn by hand or loaded from a third party. Wherever a subscription is shown as an item (dashboard, subscription and edit pages, review card, Insights, calendar), its icon comes from `ServiceIcon` (`catalogServiceOf`, so plan names match too); the add page's tiles use `CatalogTile`. Don't draw a letter tile or icon by hand elsewhere. `test/catalog.test.ts` checks every icon has its file and no name or alias belongs to two services.
- "Needs review" is a flag, not a status (`reviewFlaggedAt`, `reviewNote`): a flagged subscription is still charged and reminded. Set and clear it only through `PUT`/`DELETE /api/subs/{id}/review`, never through the subscription PUT, so edits keep it. Cancelling clears it. The old `other` status was migrated to `active` + flagged.
- Price history (`price_change`, free for everyone): `SubscriptionService::update()` calls `Subscription::recordPriceChange()` before applying an edit, so a changed amount, currency or cadence keeps the old one, dated on the owner's local day. Edits on the day it was added aren't recorded, and a second change on the same day replaces the first (or removes it when the price is back where it started), so typo fixes don't pile up. The client never sends history; it comes back as `priceChanges` in every subscription response (also in the data export). Shown on the subscription page and, for the last 12 months, on Insights and on the keep-or-cancel review card when the latest change was a rise (`src/utils/priceHistory.ts`); amounts in two currencies are never compared.
- Who paid a business subscription: `paidPersonally` (the owner's own card, so the company owes it back; always false for personal subscriptions). Like price history, `SubscriptionService::update()` calls `Subscription::recordPayerChange()` before applying an edit, so a switch keeps the earlier card in `payer_change`, dated on the owner's local day (not on the day it was added; switching back the same day removes it), and `paidPersonallyOn()` gives the card of any day. It comes back as `payerChanges`.
- Business charges (`App\Business\BusinessCharges`): the invoice checklist and the paid accountant export list estimated charges of business subscriptions, counted from `nextBillingDate` like the dashboard's month card (`frontend/src/utils/monthCharges.ts`) and priced with `Subscription::priceTermsOn()`, with the card from `paidPersonallyOn()`. `invoice_filing` stores only the owner's tick per subscription and charge date (unique, like `reminder_log`), never invoice files. The export checks `hasPaidFeatures()` server-side (`AccountantExport::period()`).
- Deleting a subscription is a soft delete: record `deletedAt`, cancellation metadata, and `deletedUseful`; do not assume a DELETE removes its row.
- Admin page (`/admin`, `App\Admin\OperatorReport`): read-only, for the operator's support work. Anyone but an admin, signed in or not, gets the ordinary "Page not found" (`NotFoundPage`, also shown for unknown paths), and `/admin` is a `HIDDEN_PAGES` route, so it isn't prerendered or named in `robots.txt`. It shows counts, background-job health and one account's status, never another account's subscriptions, password data, tokens or Stripe IDs, and logs every view with user IDs only (no emails). Anything that changes an account, or shows more of it, needs the Privacy Policy updated first. "Near the free limit" is `OperatorReport::NEAR_LIMIT` (30), kept below `FreePlanLimit::MAX_ACTIVE_SUBSCRIPTIONS` by a test.

### API endpoints

| Endpoint | Purpose |
|---|---|
| `GET /health` | Basic service health response |
| `POST /api/register` | Create a user (unverified; emails a verification link) |
| `POST /api/register/verify-email` | Public; verify the account's email from its link token (rate limited per IP) |
| `POST /api/login_check` | Sign in: sets the session cookie (204) |
| `POST /api/reset-password/request` | Request password-reset email |
| `POST /api/reset-password/new` | Submit a new password (signs out every device) |
| `POST /api/logout` | Revoke the current session (this device) and expire its cookie |
| `POST /api/logout/all` | Revoke every token for the user (all devices) |
| `GET /api/profile` | Current user's email, `emailVerified`, `admin`, name, default currency, time zone, reminder setting, and pending email change |
| `PATCH /api/profile` | Update any of `name`, `defaultCurrency` (`EUR`, `USD`, `RON`), `timezone` (IANA), `remindersEnabled` |
| `PATCH /api/profile/password` | Change password (current password required); sets a fresh session cookie and signs out other devices |
| `POST /api/profile/email` | Start an email change (current password required); emails a confirmation link to the new address |
| `POST /api/profile/email/verification` | Resend the verification link (3 per hour; 409 when already verified) |
| `POST /api/profile/email/confirm` | Public; apply an email change from its link token and sign out every device |
| `DELETE /api/profile` | Permanently delete the account and its data (current password required) |
| `GET /api/profile/export` | "Download my data": the account, every subscription (soft-deleted too), purchases and sent reminders as a JSON attachment; never secrets or Stripe IDs (10 per hour with the CSV) |
| `GET /api/profile/export/subscriptions.csv` | Current subscriptions as a CSV attachment, formula-safe cells; optional `view=personal\|business` |
| `POST /api/reminders/unsubscribe?token=…` | Public; turn payment reminders off from the signed link in a reminder email (one-click unsubscribe) |
| `GET /api/billing` | Current user's plan (`unlocked`: paid; `paidFeatures`: paid or admin), price, free limit, and active-subscription count |
| `POST /api/billing/checkout` | Start Stripe Checkout for the one-time unlock; returns `{ url }` (409 when already unlocked, 503 when Stripe isn't configured) |
| `POST /api/billing/webhook` | Public; Stripe events, verified by `Stripe-Signature`. The only path that unlocks or revokes an account |
| `GET /api/subs` | List the current user's subscriptions |
| `POST /api/subs` | Create a subscription |
| `GET /api/subs/{id}` | Read a user-owned subscription |
| `PUT` / `PATCH /api/subs/{id}` | Update a user-owned subscription |
| `DELETE /api/subs/{id}` | Soft-delete; body requires boolean `usedAndUseful` |
| `PUT /api/subs/{id}/review` | Flag for review, or change the note; body `{ "note": string\|null }` (max 500); 409 when cancelled |
| `DELETE /api/subs/{id}/review` | Clear the review flag |
| `DELETE /api/subs/{id}/price-changes/{changeId}` | Remove a price change the owner says was a correction; returns the subscription |
| `GET /api/business/charges?month=YYYY-MM` | A month's business charges with their "invoice filed" tick (invoice checklist, free) |
| `PUT` / `DELETE /api/business/charges/{subscriptionId}/{date}/invoice` | Tick or untick "Invoice filed" for a business charge that has gone out |
| `GET /api/business/export.csv?from=YYYY-MM&to=YYYY-MM` | Accountant export of business charges, 1 to 12 months (403 without the unlock) |
| `GET /api/admin/overview` | `ROLE_ADMIN` only: account counts (paid, free, admins, verified, created in the last 7/30 days), free accounts near the limit, purchases by status and paid revenue, and background-job health |
| `GET /api/admin/accounts?email=…` | `ROLE_ADMIN` only: one account's plan, verification, active-subscription count, reminder status and purchases (404 when no account uses the email); never its subscriptions, password data, tokens or Stripe IDs |

- Subscription payloads are deserialized into `SubscriptionUpsertRequest`, validated, then mapped by `SubscriptionService`.
- Supported billing cadences are `weekly`, `monthly`, `quarterly`, and `yearly` (frontend form, API validation, `BillingSchedule::CADENCES`). Rows saved earlier may still hold `daily`; the scheduled commands skip unknown cadences.
- CORS allows only the `FRONTEND_URL` origin (`%frontend_url%`, default `http://localhost:5173`); the same parameter builds links in emails, so keep it an origin without a path or trailing slash.
- Account endpoints that check the current password are limited to 5 failed attempts per 15 minutes per user; responses never reveal whether another email is registered.
- Use `Request::getClientIp()` for client IPs (never read `X-Forwarded-For`, `CF-Connecting-IP`, or similar headers directly). Proxies are trusted only through `SYMFONY_TRUSTED_PROXIES` (`framework.yaml`); `X-Forwarded-Host` is intentionally not trusted.

## Frontend

- React Router defines public home/authentication routes and JWT-protected subscription/calendar routes.
- The frontend never sees the JWT. `AuthContext` learns who is signed in from `GET /api/profile` (its `admin` flag opens the admin page), asked on start-up only when `localStorage.valutir_signed_in` says this browser signed in; a 401 signs out. `logout()` signs out only once the API has answered (204 or 401), since only a response can remove the cookie; otherwise the user stays signed in and sees an error. While that check runs, `status` is `loading` and `ProtectedRoute` renders nothing; signed out, it redirects to `/login`. Account API calls live in `services/account.ts`.
- MUI supplies the UI system. `AppThemeProvider` owns light/dark mode, while `AppHeader` and `AppShell` are shared layout primitives.
- API calls go through `apiFetch`/`apiRequest` in `services/account.ts`, which send `credentials: 'include'` so the session cookie goes along. Build URLs from `API_URL` in `src/config.ts` (the only place that reads `VITE_API_URL`); never read `import.meta.env` directly in components. Production builds require `VITE_API_URL` (set by the deploy pipeline, which builds on Node 24).
- Cookies and browser storage (GDPR/ePrivacy, TODO #4 in `docs/status-and-todo.md`): today everything is strictly necessary (the `__Host-valutir_session` cookie, `valutir_signed_in`, `valutir_dashboard_view`, `valutir_theme_mode`, `valutir_calculator_list`, and Cloudflare/Stripe security cookies), so there is no consent banner. Before adding a `localStorage`/`sessionStorage` key, a cookie, or an analytics, marketing, or embed script, update that inventory and the Privacy Policy (`frontend/src/pages/PrivacyPage.tsx`, the `storageItems` list and the data table). Anything not strictly necessary must wait for opt-in consent through a consent manager (none exists yet), and the user must be able to load the page without it.
- Legal pages (`PrivacyPage`, `TermsPage`, `RefundPage`, styled by `LegalPage.css`): the shared details (controller, governing law, dates, refund days, price) live in `src/legal.ts`. When plans, pricing, refunds, the free limit, or collected data change, update these pages in the same change and bump their date. The 14-day money-back guarantee is why checkout doesn't ask buyers to waive the EU withdrawal right; don't shorten it without adding that consent.
- Public pages must be fully readable by search engines and AI tools without JavaScript: see "Public pages" below.
- The subscription cost calculator (`/calculator` and its landing pages, `src/utils/calculator.ts`, presets in `src/data/calculatorPresets.ts`) runs entirely in the browser and needs no account: never send what a visitor types to the API or store it. A shared result link carries totals only, in the URL fragment. "Save it free" keeps the list in `localStorage` (`valutir_calculator_list`, `src/services/calculatorList.ts`, at most 7 days) so it survives the confirmation email opening a new tab; `CalculatorListSaver` (mounted in `App.tsx`) saves it on the first sign-in in that browser, next charged a month from today, skipping services already in the account, and removes it before saving. Never send it to the API before the visitor is signed in. The Privacy Policy describes this; keep it true.
- Categories: one list, `src/data/categories.ts` (the add and edit forms, the calculator, the catalog and Insights use it). The broader categories used before 18 November 2026 (`LEGACY_CATEGORIES`) stay valid where they're read: older subscriptions with a custom name, shared calculator links and saved calculator lists. When a catalog service is added, give it one of `CATEGORIES`.
- Overlaps (`src/utils/overlaps.ts`, shown on Insights as "Worth a look" and in the keep-or-cancel review): the same service twice, a bundle that already includes another subscription (`includes` in `src/data/services.ts`), or several standalone services in a `group` where one usually does the job. Add `includes` only for what every plan of a bundle contains, and a `group` only where paying for two is rarely deliberate (never video or AI assistants). Bundles don't join groups. Word it as worth a look, never as a promised saving.
- Production hosting is Cloudflare Pages; the API and database run on AWS. Security headers are generated at build time into `dist/_headers` by `frontend/build/securityHeaders.ts` (CSP `connect-src` comes from `VITE_API_URL`). When adding an external script, frame, font, image, or API origin, add it to that CSP. HSTS is set in the Cloudflare dashboard, not in `_headers`.
- The calendar uses FullCalendar. It derives recurring events from subscriptions client-side through `useCalendarEvents` and the recurrence utilities.
- Keep API contracts aligned with `frontend/src/types/subscription.ts` and the backend DTO/entity serialization. Every subscription call goes through `src/services/subscriptions.ts`. A PUT/PATCH replaces every field, so `updateSubscription(token, current, changes)` sends the stored values for every field not in `changes`, and every write applies the cross-field rules there (business subscriptions are never shared, `paidPersonally` is business-only, `resumesOn` only while paused). A new writable field is added to `SubscriptionWrite` and its mapping in that file, nowhere else.

### Public pages (search engines and AI tools)

Every page a signed-out visitor can reach, today's and any added later, follows this contract (`docs/seo.md`). The build fails when an indexed page breaks it (`publicPageProblems()` in `src/seo/documents.ts`, run by `build/prerender.ts`), and `test/seo.test.tsx` checks it too.

- **Listed:** every route in `App.tsx` is in `src/seo/pages.ts`: `INDEXED_PAGES` (public, in the sitemap and `llms.txt`), `UNLISTED_PAGES` (signed-in screens and email/token links: an empty `noindex` page, disallowed in `robots.txt`), or `HIDDEN_PAGES` (served like an unknown path, never named anywhere public). A route with a parameter goes under a `PRIVATE_PREFIXES` entry.
- **Served as finished HTML:** `npm run build` prerenders it, and the dev server renders it the same way (`devPageRendering` in `vite.config.ts`, both through `renderPage()` in `src/entry-server.tsx`). View source on `localhost:5173` shows what crawlers get.
- **Head:** its own `<title>` (at most 70 characters, unique), meta description (50 to 170 characters, unique), `robots` `index, follow`, a canonical link, Open Graph tags, and JSON-LD (`WebSite`, `Organization`, `WebPage`, plus `SoftwareApplication` or `WebApplication` through the page's `schema`). All generated from its `INDEXED_PAGES` entry; never set them by hand.
- **Body:** exactly one `<main>` landmark (for example `<Container component="main">`) containing the page's only `<h1>`, and at least 60 words of real text in it that say what the page is for. A page that is mostly a form (contact, a tool) adds a short section explaining it.
- **One URL per page:** top-level paths only for pages that share a topic (`/streaming-cost-calculator`, not `/calculator/streaming`): a page file next to a folder of the same name leaves it to the host which one is served, and the build refuses it. `_redirects` sends `/page/` to `/page`.
- **Renders without a browser:** no `window`, `document` or `localStorage` while rendering; read them in `useEffect` or an event handler, or guard with `typeof window === 'undefined'`.
- **True:** titles, descriptions, `llms.txt` and JSON-LD state facts (prices come from `src/legal.ts`); update them when the product changes. How ValuTir makes money (only the one-time unlock: no commissions, affiliate links, ads or data sales) is a public promise, worded once in `REVENUE_COMMITMENT` (`src/legal.ts`) and shown on the homepage, `/about`, `/plans` and in `llms.txt`; change the business model before changing it.

## Local development

From the repository root:

```bash
docker compose up -d --build
docker compose exec backend php bin/console doctrine:migrations:migrate --no-interaction
```

Local services:

- Frontend: `http://localhost:5173`
- Backend: `http://localhost:8080`
- Health check: `http://localhost:8080/health`
- MailDev inbox: `http://localhost:1080`
- PostgreSQL: `localhost:5432`
- Scheduled commands: the `scheduler` service runs `bin/scheduled-run` every `SCHEDULER_INTERVAL` seconds (default 300); emails land in MailDev

The current Docker configuration uses port `5173` for Vite.

Admin accounts (`ROLE_ADMIN`; it opens every paid feature through `User::hasPaidFeatures()`, and the read-only admin page at `/admin`, linked from the account menu):

```bash
docker compose exec backend php bin/console app:create-admin you@example.com
```

`app:create-admin` adds `ROLE_ADMIN` to an existing account without touching its password. If the account doesn't exist, it creates one only in an interactive terminal, with the password typed at a hidden prompt (checked by `PasswordPolicy`) and the email marked verified. Never pass a password as an argument or option, and never print one.

## Verification commands

```bash
# Backend
docker compose exec backend php vendor/bin/phpunit

# Frontend tests
docker compose run --rm frontend-test npm run test:run

# Frontend static checks/build
docker compose run --rm frontend-test npm run type-check
docker compose run --rm frontend-test npm run lint
docker compose run --rm frontend-test npm run build
```

Backend tests are database-free (unit tests, plus HTTP tests for requests rejected before any database access). Decided: no database-backed test suite, since it costs more to keep up than it catches; cover a rule with a unit test at its service's interface instead. Frontend tests use Vitest, JSDOM, and React Testing Library. Frontend CI runs type-check, lint, tests, and build; keep all four passing.

After `package.json` changes, refresh the test container's dependencies (they live in an anonymous `node_modules` volume that survives rebuilds): `docker compose up -d --build --renew-anon-volumes frontend-test`.

## PHP/Symfony enterprise code and security rules

Apply these rules to all new or materially changed backend code. They are intentionally compact; the PHP-CS-Fixer `@Symfony` preset (which extends `@PER-CS`) is the formatting baseline.

### Code quality and design

- Format PHP with PHP-CS-Fixer `@Symfony`; use PSR-4, one class per file, strict comparisons, braces for every control block, trailing commas in multi-line arrays, and meaningful English names.
- New PHP files should begin with `declare(strict_types=1);`. Use scalar/object return types, nullable types, `readonly` dependencies where appropriate, and `final` for classes not designed for extension.
- Keep controllers thin: authenticate/authorize, deserialize, delegate to an application service, and return a response. Keep persistence queries in repositories and business rules in services.
- Use constructor injection and Symfony interfaces; do not use the service locator, static global state, or direct environment reads in application code.
- Use DTOs plus Symfony Validator constraints for every write boundary. Explicitly map allowed fields; never hydrate an entity directly from client JSON.
- Make API contracts explicit and stable. Use correct HTTP methods/status codes, reject malformed JSON, and add/update focused tests for changed behavior, validation failures, and authorization.
- Prefer small, single-purpose changes. Do not combine unrelated formatting refactors with functional changes; run `git diff --check` before handoff.

### Security requirements

- Treat every request value, uploaded file, message, and external-service response as untrusted. Validate type, length, format, range, and enum values at the boundary; prefer allow-lists over deny-lists.
- Enforce authorization server-side for every resource and action. A valid JWT is not sufficient: look up user-owned resources through user-scoped repository queries or use an explicit voter/policy. Never trust a client-supplied user ID, role, ownership, price, or status.
- Keep authentication errors generic to avoid account enumeration. Use Symfony's password hasher; never write, compare, email, or log plaintext passwords. Add login throttling/rate limits to any internet-facing login or reset flow.
- Protect state changes with non-GET methods. If authentication changes to cookies/session credentials, add CSRF protection; bearer-token APIs still need strict CORS and authorization.
- Use Doctrine repository/QueryBuilder parameters or prepared statements only. Never concatenate untrusted input into DQL, SQL, shell commands, file paths, URLs, headers, or expressions; allow-list unavoidable dynamic identifiers and command arguments.
- Do not expose exception traces, SQL errors, framework debug output, internal IDs, tokens, passwords, authorization headers, or reset data in production responses. Return a consistent generic API error and log only sanitized diagnostic context.
- Never commit or hard-code secrets, credentials, private keys, tokens, production URLs, or personal data. Keep secrets in deployment-managed environment variables or Symfony Secrets; rotate anything exposed. Redact sensitive headers and request fields before logging.
- Use least-privilege database/service credentials, HTTPS in deployed environments, restrictive CORS origins/methods/headers, and secure response headers at the edge. Review dependency updates and run `composer audit` before releases.
- Avoid unsafe deserialization, `eval`, dynamic includes, and shell execution. For outbound URLs, use an allow-list and block private/internal address ranges to prevent SSRF.
- Record security-sensitive events (authentication failures, access denials, password resets, privilege changes) without sensitive payloads, at `notice` or higher: production writes `info` and `debug` lines only for a request that logs an error (`monolog.yaml`, `ProductionLoggingTest`). Test that unauthorized, cross-user, malformed, and rate-limited requests fail safely.

Reference material: Symfony's [coding conventions](https://symfony.com/doc/current/contributing/code/conventions.html) and [security documentation](https://symfony.com/doc/current/security.html), the PHP-CS-Fixer [`@Symfony` ruleset](https://cs.symfony.com/doc/ruleSets/Symfony.html), PHP-FIG [PER-CS](https://www.php-fig.org/per/coding-style/meta/migration-2.0/), and OWASP guidance for [secure review](https://cheatsheetseries.owasp.org/cheatsheets/Secure_Code_Review_Cheat_Sheet.html), [SQL injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html), and [REST APIs](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html).

## Quality bar: no slop

Applies to every feature, page, text, test, and doc change. Something that doesn't earn its place is left out, even if it was asked for in a spec; say so and why instead.

- **Value before building.** Name who uses it, the problem it solves, and how often. If that answer is weak or speculative (a marketing idea, a setting nobody asked for), propose a smaller version or say no, before writing code.
- **Precise or silent.** Warnings, nudges, and suggestions must be right nearly every time: prefer missing a case to a false alarm (see the overlap rules above). State a limit rather than guess.
- **Only true statements.** No invented statistics ("most people save…"), promised savings, unverified menu paths, prices, or legal claims. Every fact comes from the code, the user, `src/legal.ts`, or a source you checked; otherwise leave it out.
- **Plain, specific copy.** Say what it does in the user's terms. No filler, hype, emoji, or decorative labels (no eyebrow or kicker text above headings); one clear heading beats a tagline plus a heading.
- **Smallest change that works.** No speculative options, abstractions, or "for later" code; no dead or commented-out code (delete what's replaced, git keeps history); no duplicated logic when a helper exists.
- **Tests and docs that matter.** Tests check behavior a user or caller relies on, including the cases that must not trigger. Docs change where behavior changed; no recaps or summaries of the obvious.
- **Check your own work before handoff.** Look at the result the way the user will (run it, read the page, try the flow end to end), then reread the diff and cut anything that doesn't pull its weight.

## Architecture: deep modules

Applies to every feature and refactor, backend and frontend. Adapted from Matt Pocock's `codebase-design` skill (after Ousterhout's *A Philosophy of Software Design*). Symfony "services" and React "components" keep their framework names.

- **Words.** A *module* is anything with an interface and an implementation: a function, hook, service file, PHP class or folder. Its *interface* is everything a caller must know to use it correctly: types, plus invariants, ordering, error modes and required setup. A *deep* module hides a lot of behaviour behind a small interface; a *shallow* one asks callers to know nearly as much as it does. A *seam* is where an interface lives and an implementation can be swapped; an *adapter* is what plugs in there (Stripe in production, a fake in tests).
- **Put each rule in the one module that owns it.** Callers then can't get it wrong, and a fix lands once (locality). A rule in this file worded "always send…", "always call…" or "keep in sync" marks a missing module: when a change touches one, move it into code if that's cheap, and delete the doc line.
- **Deletion test before adding a module.** Imagine deleting it: if its code would just move back into one caller, don't add it (no pass-through wrappers or one-caller abstractions). If its complexity would reappear in several callers, it earns its place.
- **Seams only where something varies.** One adapter is a hypothetical seam: no interface, port or injection for a single implementation unless a test needs to swap it. Inject what does I/O or reads the time (`Clock`, the entity manager, mailers); third-party services (Stripe, SES, Turnstile) sit behind an injected adapter that tests replace.
- **The interface is the test surface.** Tests call what callers call and assert on outcomes (the response, the saved row, the rendered text), not on private helpers or the order of mock calls. When a module is deepened, replace the tests of the shallow parts with tests at the new interface; don't keep both.
- **Frontend: screens render, modules decide.** API calls live in `src/services/`, one module per resource: it builds the URL from `API_URL`, sends the session cookie through `apiRequest`, sends the complete payload, and turns errors (401 included) into one shape. Domain rules are pure functions in `src/utils/`; state shared by several screens lives in `src/hooks/` or `src/context/`. Pages and components don't call `fetch` or build request bodies.
- **Backend: a service's public methods are its interface.** Few methods, domain arguments (`User`, a DTO, an entity), and the service owns its transaction and checks, as `FreePlanLimit::assertCanSave()` and `SubscriptionService::update()` do. Controllers stay thin (see above).
- **Rules both languages need** (billing dates, reminder lead times, the free limit) live in exactly one module per side, named in this file, with tests built from the same examples on both sides. A value that must match on both sides gets a CI check, as `FreePlanLimitTest` does for the free limit.
- **Record decisions that would otherwise be re-proposed.** When a choice is hard to reverse, surprising without its context, and a real trade-off, write it down with its reason where it applies (this file, `docs/`, or a `Decided for now:` line in `docs/status-and-todo.md`). Name domain things with the words this file already uses (subscription, charge, cadence, unlock, paid features, household share, Business view); don't invent synonyms.

## Working conventions

- Make database changes through new Doctrine migrations; do not edit already-applied migrations. `Version20261122200000` is the initial schema (the earlier incremental migrations were squashed into it); add new migrations after it and keep `doctrine:schema:validate` passing. CHECK constraints the mapping can't express (subscription status, household size, reminder lead days, purchase status and amount, lowercase email) live only in migrations; keep them matching the validators.
- Keep authentication and ownership checks in backend code even when the frontend has route guards.
- Preserve JSON error responses for `/api` routes.
- Emails (`docs/emails.md`): build every email with `App\Mail\EmailFactory::create()` from a template in `backend/templates/email/` that extends `email/layout.html.twig`. Never use `new Email()` with inline HTML or text. Change the look only in the layout (brand tokens, macros, footer), and use the `ui.button()` / `ui.link()` macros so every link is a real `<a href>`. Pass only server-built URLs (`EmailFactory::appUrl()`), never print user text with `|raw`, and keep brand token values free of quotes (they're escaped into `<style>`). Account emails go through `AccountMailer`, which logs delivery failures instead of throwing, so responses can't reveal whether an address is registered.
- Avoid committing generated build output, local environment files, private JWT material, or database volumes.
