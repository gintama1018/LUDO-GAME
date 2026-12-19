# Ludo Thunder — Production Deployment Runbook

**Architecture (₹0 Free Beta Track):** Cloudflare Pages (`apps/web`) + Render Free Web Service (`apps/server`, Singapore) + Neon/Supabase Free PostgreSQL 16 (Singapore) + Upstash Free Redis (Singapore).
**Upgrade Path (Paid Option A ~₹1,634/mo):** Switch `plan: free` → `starter` in `render.yaml`, add a managed Render Postgres database, and move `migrate.js`/`seed.js` to `preDeployCommand`.
**Compliance Track:** Track A — Free-to-Play Online Social Ludo (virtual non-cashable coins only).

> **Cross-Domain Cookie Note (`*.pages.dev` → `*.onrender.com`):** On free default subdomains, set `COOKIE_SAME_SITE=none`, `COOKIE_SECURE=true`, and leave `COOKIE_DOMAIN` blank. Once you attach custom domain `ludothunder.in` + `api.ludothunder.in`, switch to `COOKIE_SAME_SITE=lax` and `COOKIE_DOMAIN=.ludothunder.in`.

---

## 1. Deploy Backend, Postgres & Redis (`render.yaml`)

1. Push the repository to GitHub (private repo recommended).
2. Provision **Free PostgreSQL 16 (Singapore)**:
   - Create a free project on **Neon** (`ap-southeast-1` Singapore) or **Supabase** (Singapore) and copy the pooled/direct `DATABASE_URL` (`postgres://...?sslmode=require`).
3. Provision **Free Redis (Singapore)**:
   - Create a free database on **Upstash Redis** (`ap-southeast-1` Singapore) and copy the `rediss://...` TLS URL.
4. In Render Dashboard, click **New → Blueprint** and select this repository (`render.yaml` is at repo root, configured for `plan: free`).
5. Fill in the `sync: false` environment variables on `ludo-thunder-api`:
   - `DATABASE_URL` — from step 2
   - `REDIS_URL` — from step 3
   - `CORS_ORIGINS` — `https://<your-project>.pages.dev` (update when custom domain is attached)
   - `PUBLIC_APP_URL` — `https://<your-project>.pages.dev`
   - `COOKIE_DOMAIN` — leave blank on default `*.pages.dev`/`*.onrender.com` (`.ludothunder.in` with custom domain)
   - `COOKIE_SAME_SITE` — `none` on default subdomains (`lax` with custom domain; `Secure` is auto-enforced)
   - `GOOGLE_CLIENT_ID` — from Section 3 below
   - `ADMIN_EMAILS` — comma-separated lowercase Google emails allowed into `/api/v1/admin/*`
   - `SENTRY_DSN` — optional (leave blank to disable)
   - `EDGE_ORIGIN_SECRET` — optional until Cloudflare custom domain + Transform Rule are enabled
6. Confirm production safety flags remain locked:
   - `NODE_ENV=production`
   - `ENABLE_DEV_AUTH=false`
   - `DEV_EMBEDDED_STORES=false` (server refuses to boot if `true` in production)
   - `COOKIE_SECURE=true`
7. Render Free tier runs `startCommand`, which executes idempotent migrations and seeds automatically before starting the API:
   - `node apps/server/dist/db/migrate.js && node apps/server/dist/db/seed.js && pnpm --filter @ludo/server start`
   - Creates all tables, triggers, partial unique index, and singleton `MATCH_ESCROW`, `SYSTEM_BONUS`, and `SYSTEM_FEE` wallets.
8. Verify `https://<render-service>.onrender.com/healthz` returns `200` with `{ "checks": { "postgres": true, "redis": true } }`. *(Note: Render Free sleeps after ~15m idle; first wake-up takes ~30–50s.)*

---

## 2. Deploy Frontend to Cloudflare Pages (`apps/web`)

1. In Cloudflare Dashboard, go to **Workers & Pages → Create → Pages → Connect to Git**.
2. Configure build settings:
   - **Build command:** `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @ludo/engine build && pnpm --filter @ludo/shared build && pnpm --filter @ludo/web build`
   - **Build output directory:** `apps/web/dist`
   - **Root directory:** `/`
3. Set Cloudflare Pages environment variables:
   - `NODE_VERSION=22`
   - `VITE_API_BASE_URL=https://api.ludothunder.in`
   - `VITE_SOCKET_URL=https://api.ludothunder.in`
   - `VITE_GOOGLE_CLIENT_ID=<your-google-oauth-client-id>`
   - `VITE_ENABLE_DEV_AUTH=false`
   - `VITE_SENTRY_DSN=<optional>`
   - `VITE_BRAND_LOGO_URL=/brand/ludo-thunder-logo.png` (once you add the `512×512` PNG to `apps/web/public/brand/`)
4. Verify `apps/web/public/_redirects` (`/* /index.html 200`) and `_headers` deploy so WhatsApp invite links (`/room/:code`, `/join/:code`) never 404 on hard reload.
5. Attach custom domains:
   - `ludothunder.in` → Cloudflare Pages
   - `api.ludothunder.in` → Render Web Service (proxied orange cloud in Cloudflare DNS, SSL/TLS mode **Full (strict)**)
6. Configure **Cloudflare Free WAF & Edge Rules** (protects Render origin & 512 MB RAM):
   - **Bot Fight Mode:** Security → Bots → toggle **Bot Fight Mode: ON** (automatically challenges simple scrapers/scanners).
   - **Auth Rate Limiting Rule:** Security → WAF → Rate limiting rules → Expression `(http.request.uri.path starts_with "/api/v1/auth/")`, `5 requests / 1 minute` per IP → Action: **Block (429)** for 1 minute.
   - **Edge Origin Secret Transform Rule (blocks direct `*.onrender.com` bypass):**
     - Rules → Transform Rules → Modify Request Header → Create Rule for `api.ludothunder.in` (all paths except `/healthz`).
     - Action: **Set static** header `x-edge-secret` = `<same value as Render EDGE_ORIGIN_SECRET>`.
     - When `EDGE_ORIGIN_SECRET` is set on Render, Fastify and Socket.IO reject any request missing the exact header via constant-time comparison (`403 Forbidden`), while keeping `/healthz` open for Render/UptimeRobot.
   - **Optional Cloudflare Turnstile Hook:** If automated Google sign-in abuse ever spikes, create a free Turnstile widget on `/login` and require verifying its `cf-turnstile-response` token in `POST /api/v1/auth/google` before calling `googleVerifier`.

---

## 3. Google OAuth, UptimeRobot & Sentry

1. **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client ID (Web Application):**
   - Authorized JavaScript origins: `https://ludothunder.in`, `http://localhost:5173`
   - Copy the Client ID into both `GOOGLE_CLIENT_ID` (Render) and `VITE_GOOGLE_CLIENT_ID` (Cloudflare Pages).
2. **UptimeRobot (Free Tier):**
   - Add an HTTP(s) keyword monitor on `https://api.ludothunder.in/healthz` every 5 minutes (alerts if status ≠ `200` or `"status":"ok"` missing).
3. **Sentry (Free Tier, Optional):**
   - Create one Node project (`SENTRY_DSN` on Render) and one Browser/React project (`VITE_SENTRY_DSN` on Cloudflare Pages).
   - Enable email/Slack alert rules on new unhandled issues.
   - Verify automated daily PostgreSQL backups are enabled in Render DB settings and test 1 restore into a temporary database before launch.

---

## 4. Closed-Beta Live Smoke-Test Checklist (15–20 Players on Indian 4G)

- [ ] **1. Cold Load Speed:** First load on mid-range Android Chrome over 4G completes `< 2s` with total assets `~140 KB` gzipped.
- [ ] **2. Google Sign-In & Bonus:** New account requires 18+ & T&C checkbox, creates wallet with exactly `500` virtual coins, and sets `HttpOnly; Secure; SameSite=Lax` cookie (`DEV_AUTH` route returns `404`).
- [ ] **3. Daily Bonus Idempotency:** Rapid double-tap on **Claim Daily Bonus** credits `+100` coins strictly once.
- [ ] **4. Quick Match 2P & 4P:** Two real players pair within `< 2s` and complete a game to `/match/:id/result` with accurate ranks, `capturesMade`, `sixesRolled`, and payout.
- [ ] **5. 12s Bot Fallback:** Solo player queuing `QUICK_2P` (`100 C`) matches a `BOT`-labeled opponent at ~12s; human win credits full `200 C` pool, bot win sweeps `200 C` to `SYSTEM_FEE`, and `SUM(wallet_accounts.balance) === 0`.
- [ ] **6. WhatsApp Private Room Invite:** Share link `/room/:code` (and `/join/:code` redirect) opens directly on an unauthenticated phone, redirects to `/login?next=...`, and lands back inside the room after login.
- [ ] **7. Network Chaos & Reconnect:** Toggle airplane mode for 8 seconds (and switch Wi-Fi → 4G, background tab 20s) mid-match — yellow `Reconnecting...` pill appears and `match:sync` restores exact board + countdown timer with zero drift.
- [ ] **8. Single-Session Guard:** Opening the same account in a second browser tab pops **Active in another tab or device** on Tab 1 with no infinite reconnect loop.
- [ ] **9. Legal & Compliance:** `/legal/terms`, `/legal/privacy`, and `/legal/fair-play` load publicly; Play-Time Reminder and Support email appear in `/profile`.
- [ ] **10. Admin RBAC & Ban Kill:** Non-allowlisted accounts receive `403` on `/api/v1/admin/*`; banning a live user from `/admin` immediately disconnects their Socket.IO connection, writes `admin_audit_logs`, and blocks reconnection.
