# Online Ludo MVP — Senior System Design Document

## 1. Architecture Goals & Constraints

* **Authoritative Correctness:** The backend is the single source of truth for RNG, rules, turn timers, and ledger balances. Clients are untrusted thin renderers.
* **Resilience on Indian Mobile Networks:** Seamless recovery across 4G/5G handoffs, incoming calls, and 5–30 second connection drops.
* **Cost Efficiency:** Engineered to run reliably for 50–100 concurrent players on a single Render Singapore instance + Managed PostgreSQL + Redis, while staying cleanly horizontally scalable later.
* **Zero State Loss Across Deploys:** Active match state lives in Redis (not exclusively in Node.js process RAM), allowing safe container restarts.

---

## 2. High-Level System Architecture

```
                     [ Mobile Browsers (Android Chrome / iOS Safari) ]
                                            |
                    +-----------------------+-----------------------+
                    | HTTPS (Static UI)                             | HTTPS (REST) + WSS (Socket.IO)
                    v                                               v
        +-----------------------+                       +-----------------------+
        |   Cloudflare Pages    |                       |   Cloudflare Edge     |
        |  (React + Vite SPA)   |                       |  DNS + WAF + RateLim  |
        |   Global Edge CDN     |                       |   DDoS Mitigation     |
        +-----------------------+                       +-----------+-----------+
                                                                    |
                                                                    v
                                            +-------------------------------------------+
                                            |      Render Web Service (Singapore)       |
                                            |       Node.js 22 + TypeScript App         |
                                            |                                           |
                                            |  +-----------------+  +----------------+  |
                                            |  | Fastify REST    |  | Socket.IO v4   |  |
                                            |  | Auth / Lobby /  |  | Real-Time Game |  |
                                            |  | Ledger / Admin  |  | Gateway        |  |
                                            |  +--------+--------+  +-------+--------+  |
                                            |           |                   |           |
                                            |           |   +---------------+           |
                                            |           |   |                           |
                                            |           v   v                           |
                                            |  +-------------------------------------+  |
                                            |  |   Pure TS Ludo Engine + Turn Loop   |  |
                                            |  |   (crypto.randomInt, Deterministic) |  |
                                            |  +--------+-------------------+--------+  |
                                            +-----------|-------------------|-----------+
                                                        |                   |
                             Hot Path (Sub-5ms R/W)     |                   | Cold Path (ACID SQL)
                                                        v                   v
                                        +--------------------+   +----------------------+
                                        |  Redis / Key Value |   |   PostgreSQL 16      |
                                        | - Active Match JSON|   | - users / auth       |
                                        | - Matchmaking Queues   | - matches / players  |
                                        | - Room Codes (TTL) |   | - match_events audit |
                                        | - Turn Lock Keys   |   | - double-entry ledger|
                                        +--------------------+   +----------------------+
```

---

## 3. Hot-Path vs. Cold-Path Data Separation

A common junior mistake is writing every dice roll and token move straight to PostgreSQL. That creates database lock contention and sluggish gameplay.

| Layer | Store | Data Owned | Access Pattern | TTL / Retention |
| :--- | :--- | :--- | :--- | :--- |
| **Hot Path (Live Match)** | **Redis** | Full active `MatchState` JSON, active matchmaking queues, private room codes, socket-to-user mapping, per-match mutex locks | Read/Write on every dice roll & token move (~1–5ms) | Auto-expire 2 hours after match ends |
| **Cold Path (System of Record)** | **PostgreSQL** | User profiles, match header/results, compressed turn audit log (`match_events`), wallet accounts, immutable `ledger_entries`, moderation bans | Written on Auth, Match Start (entry debit), and Match End (result + reward credit + event dump) | Permanent (daily automated backups) |

---

## 4. Authoritative Game Loop & State Machine

Every active match follows a strict Finite State Machine (FSM). Invalid transitions are rejected with structured error codes before touching state.

```
[WAITING_FOR_PLAYERS]
         | (all seats filled OR host starts private room)
         v
   [AWAITING_ROLL] <--------------------------------------------+
         | (active player sends match:roll OR timer expires)    |
         v                                                      |
   [AWAITING_MOVE]                                              |
         |                                                      |
         +-- (0 legal moves / triple-6) --> advance turn -------+
         +-- (1 legal move) --------------> auto-execute move --+
         +-- (2+ legal moves) ------------> wait for match:move |
                                                    |           |
                                                    v           |
                                        [APPLY MOVE & CAPTURE]  |
                                                    |           |
                                       +------------+--------+  |
                                       |                     |  |
                             (all 4 tokens home)      (game continues)
                                       |                     |  |
                                       v                     +--+ (bonus turn if 6,
                                  [COMPLETED]                      capture, or home)
                                       |
                                       v
                         [PERSIST TO POSTGRES + SETTLE]
```

### Concurrency Protection (No Race Conditions)
To prevent two simultaneous events (e.g., player clicking move at exact millisecond turn timer fires) from corrupting match state:
1. Every match mutation acquires a short Redis lock (`lock:match:{matchId}`, `SET NX PX 2000`) or runs through an in-process per-`matchId` async mutex queue (in single-instance MVP) backed by a monotonic `stateVersion` integer.
2. Every mutation increments `stateVersion = stateVersion + 1`.
3. Clients ignore any out-of-order broadcast whose `stateVersion <= localVersion`.

---

## 5. Disconnect, Reconnect & Turn-Timer Protocol

Mobile networks in India drop frequently. Reconnect UX is a first-class system requirement:

1. **Heartbeat & Detection:** Socket.IO `pingInterval: 10000` (10s), `pingTimeout: 8000` (8s).
2. **Disconnect Handling (`socket.on('disconnect')`):**
   * Server marks `player.connected = false` in Redis and broadcasts `match:player_status` (`OFFLINE`) to the room.
   * **Crucial:** The match is NOT aborted. The player's seat remains reserved.
   * If it is their turn, the existing **15-second turn timer** continues running.
3. **Timeout & Missed-Turn Policy:**
   * On turn expiry: server auto-rolls (if in `AWAITING_ROLL`) and auto-moves the furthest safe/legal token (or skips turn if none), increments `player.missedTurns += 1`, and broadcasts `match:auto_played`.
   * **Threshold:** After **3 consecutive missed turns**, the player is marked `FORFEITED` (in 2P, opponent wins immediately; in 4P, player's tokens are removed or handed to a passive bot depending on mode config).
   * If the player makes any manual action before hitting 3 misses, `missedTurns` resets to `0`.
4. **Instant Rejoin (`match:sync`):**
   * When the browser reconnects (or user refreshes/reopens app), the client authenticates via JWT and checks `user:{userId}:active_match` in Redis.
   * Server immediately joins the new socket to room `match:{matchId}`, marks `player.connected = true`, and emits a full `match:state_snapshot` including exact `serverNowMs` and `turnExpiresAtMs` so the countdown ring syncs without clock skew.
5. **Graceful Server Restart (Render Deploys):**
   * On `SIGTERM`, server stops accepting new matchmaking queues, ensures all live states are flushed to Redis, and exits cleanly.
   * When the new container boots, active clients auto-reconnect within 1–3s via Socket.IO exponential backoff, hit `match:sync`, and rehydrate the server's turn timer scheduler from Redis `match:{id}:state`.

---

## 6. Matchmaking Architecture (Zero Dead Lobbies)

### Quick Match (2P / 4P)
* Queues stored as Redis Sorted Sets (`queue:2p:{tier}`, `queue:4p:{tier}`) scored by `joinedAtMs`.
* A lightweight worker ticks every **1,000ms**:
  * Pops groups of 2 (or 4) waiting players -> creates match -> sets `user:{id}:active_match` -> emits `queue:matched`.
  * **Bot Fallback Rule:** If a human waits **> 12 seconds** without enough real opponents, the worker fills remaining seats with server-side Bot instances (`isBot: true`) that obey the exact same authoritative engine and play with human-like 1.2s–2.5s randomized delays.
* **Anti-Collusion Guard (Quick Match):** Prevent two users from the same IP subnet or recently matched within the last 3 games from being paired in public Quick Match queues.

### Private Room (Play with Friends)
* Host clicks "Create Room" -> server generates a collision-free 6-character alphanumeric code (excluding confusing chars `0, O, 1, I, L`) -> stores in `room:code:{CODE}` with **15-minute TTL**.
* Friends open shared link (`https://domain.in/join/K7M9PQ`) or enter code.
* Host taps "Start Match" once 2–4 players are seated.

---

## 7. Double-Entry Ledger & Transaction Integrity

Even for Free-to-Play virtual coins / cosmetic purchases (and mandatory if ever operating in a licensed overseas jurisdiction), **never** mutate a balance with `UPDATE users SET coins = coins + 50`.

### Core Invariants
1. Every balance change creates **paired immutable rows** in `ledger_entries` (e.g., `DEBIT` User Wallet / `CREDIT` Match Escrow Pool on match entry; `DEBIT` Match Escrow / `CREDIT` Winner Wallet on settlement).
2. Every financial operation carries a deterministic `idempotency_key` (e.g., `match_entry:{matchId}:{userId}` or `match_win:{matchId}:{userId}`) with a `UNIQUE` database constraint—retrying a failed network request can never double-credit or double-debit.
3. All balance checks run inside a PostgreSQL transaction using `SELECT balance FROM wallet_accounts WHERE user_id = $1 FOR UPDATE` to serialize concurrent requests.
4. `CHECK (balance >= 0)` at the database level acts as the final safety net against negative balances.

---

## 8. Security & Anti-Cheat Matrix

| Attack Vector | Mitigation in MVP |
| :--- | :--- |
| **Dice Spoofing / Client Tampering** | Server generates rolls via Node `crypto.randomInt(1, 7)` (CSPRNG). Client cannot send roll values or target coordinates. |
| **Multi-Tab / Multi-Device Exploitation** | Redis tracks `user:{userId}:socket_id`. New login kicks/closes the older socket for the same match so a user cannot send duplicate commands. |
| **WebSocket Flood / Event Spam** | Per-socket token bucket rate limiter (max 4 events/sec); disconnects and temp-bans sockets exceeding burst thresholds. |
| **Origin Server DDoS** | Cloudflare Proxy (orange cloud) masks Render origin; WAF rate limits `/api/auth/*` to 5 req/min/IP. |
| **JWT Theft / XSS** | Access token stored in `HttpOnly; Secure; SameSite=Lax` cookie; strict Content-Security-Policy (CSP); Zod validation on every REST/WS input. |
| **Admin Abuse / Unauthorized Access** | Separate RBAC `role = 'ADMIN'` check + allowlisted admin email list + every admin ban/adjustment logged in `admin_audit_logs`. |

---

## 9. Scaling Path (When MVP Outgrows Render)

| Stage | Peak CCU | Infrastructure Setup | Approx. Monthly Cost (INR) |
| :--- | :--- | :--- | :--- |
| **Phase 1: MVP Launch** | 50 – 100 | 1x Render Starter/Standard (Singapore) + Render Postgres + Upstash/Render Redis + CF Pages | ₹1,634 – ₹4,500 |
| **Phase 2: Traction** | 100 – 1,000 | Migrate to Mumbai VPS / AWS EC2 `c6i.large` (`ap-south-1`, 15ms India ping) + Managed Postgres + Redis | ₹8,000 – ₹18,000 |
| **Phase 3: Scale** | 1,000 – 10,000+ | 2+ Stateless Socket.IO nodes behind ALB (sticky sessions) + `@socket.io/redis-adapter` + Postgres Read Replica + Dedicated Matchmaking Worker | ₹35,000+ |

Because our MVP **already stores live match state in Redis** rather than Node memory, moving from Phase 1 to Phase 3 requires adding `@socket.io/redis-adapter`—zero rewrite of the game engine.
