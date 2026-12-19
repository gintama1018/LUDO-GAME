# Online Ludo MVP — Database Schema, Redis Keyspace, REST & WebSocket Spec

---

## 1. PostgreSQL 16 Schema (Production DDL)

Run via Drizzle ORM migrations. All timestamps use `TIMESTAMPTZ` (UTC). Monetary/coin amounts use `BIGINT` (never `FLOAT`).

```sql
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. USERS
CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name    VARCHAR(32) NOT NULL,
    avatar_id       SMALLINT NOT NULL DEFAULT 1,
    role            VARCHAR(16) NOT NULL DEFAULT 'PLAYER' CHECK (role IN ('PLAYER', 'ADMIN')),
    status          VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'BANNED')),
    ban_reason      TEXT,
    games_played    INT NOT NULL DEFAULT 0,
    games_won       INT NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. AUTH IDENTITIES (Supports Google OAuth & Mobile OTP cleanly)
CREATE TABLE auth_identities (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider        VARCHAR(16) NOT NULL CHECK (provider IN ('GOOGLE', 'PHONE_OTP')),
    provider_uid    VARCHAR(128) NOT NULL, -- Google `sub` OR E.164 phone `+9198XXXXXXXX`
    email           VARCHAR(255),
    phone           VARCHAR(20),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, provider_uid)
);

-- 3. WALLET ACCOUNTS (1 per user + 1 system escrow/house account)
CREATE TABLE wallet_accounts (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID UNIQUE REFERENCES users(id) ON DELETE CASCADE, -- NULL for SYSTEM accounts
    account_type    VARCHAR(24) NOT NULL CHECK (account_type IN ('USER_COINS', 'MATCH_ESCROW', 'SYSTEM_BONUS', 'SYSTEM_FEE')),
    balance         BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. IMMUTABLE DOUBLE-ENTRY LEDGER
CREATE TABLE ledger_entries (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tx_group_id     UUID NOT NULL,                -- Links paired debit & credit rows
    account_id      UUID NOT NULL REFERENCES wallet_accounts(id),
    direction       VARCHAR(8) NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
    amount          BIGINT NOT NULL CHECK (amount > 0),
    balance_after   BIGINT NOT NULL CHECK (balance_after >= 0),
    entry_type      VARCHAR(32) NOT NULL CHECK (
                        entry_type IN ('SIGNUP_BONUS', 'DAILY_BONUS', 'MATCH_ENTRY', 'MATCH_REWARD', 'MATCH_REFUND', 'STORE_PURCHASE', 'ADMIN_ADJUST')
                    ),
    reference_id    UUID,                         -- match_id or order_id
    idempotency_key VARCHAR(128) NOT NULL UNIQUE, -- Prevents duplicate processing
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ledger_account_created ON ledger_entries (account_id, created_at DESC);
CREATE INDEX idx_ledger_reference ON ledger_entries (reference_id);

-- 5. MATCHES (Cold Record)
CREATE TABLE matches (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mode            VARCHAR(16) NOT NULL CHECK (mode IN ('QUICK_2P', 'QUICK_4P', 'PRIVATE')),
    room_code       VARCHAR(8),
    entry_fee       BIGINT NOT NULL DEFAULT 0 CHECK (entry_fee >= 0),
    prize_pool      BIGINT NOT NULL DEFAULT 0 CHECK (prize_pool >= 0),
    status          VARCHAR(16) NOT NULL CHECK (status IN ('ACTIVE', 'COMPLETED', 'CANCELLED')),
    winner_user_id  UUID REFERENCES users(id),
    total_turns     INT NOT NULL DEFAULT 0,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at        TIMESTAMPTZ
);

CREATE INDEX idx_matches_status_started ON matches (status, started_at DESC);

-- 6. MATCH PLAYERS
CREATE TABLE match_players (
    match_id        UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    seat_index      SMALLINT NOT NULL CHECK (seat_index BETWEEN 0 AND 3),
    user_id         UUID REFERENCES users(id), -- NULL if server-side Bot
    is_bot          BOOLEAN NOT NULL DEFAULT FALSE,
    display_name    VARCHAR(32) NOT NULL,
    color           VARCHAR(8) NOT NULL CHECK (color IN ('RED', 'GREEN', 'YELLOW', 'BLUE')),
    final_rank      SMALLINT CHECK (final_rank BETWEEN 1 AND 4),
    payout_amount   BIGINT NOT NULL DEFAULT 0,
    forfeited       BOOLEAN NOT NULL DEFAULT FALSE,
    captures_made   SMALLINT NOT NULL DEFAULT 0,
    PRIMARY KEY (match_id, seat_index)
);

CREATE INDEX idx_match_players_user ON match_players (user_id, match_id);

-- 7. MATCH AUDIT LOG (Compressed Turn History for Dispute Resolution)
CREATE TABLE match_events (
    match_id        UUID PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
    events_json     JSONB NOT NULL, -- Array of { v, turn, seat, dice, tokenIdx, from, to, captured, ts }
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. ADMIN AUDIT LOGS
CREATE TABLE admin_audit_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_user_id   UUID NOT NULL REFERENCES users(id),
    action          VARCHAR(32) NOT NULL,
    target_user_id  UUID REFERENCES users(id),
    details         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

---

## 2. Redis Keyspace Specification (Hot State)

| Key Pattern | Redis Type | TTL | Value / Purpose |
| :--- | :--- | :--- | :--- |
| `match:{matchId}:state` | String (JSON) | 7200s (2h) | Complete authoritative `MatchState` snapshot |
| `match:{matchId}:events` | List (JSON) | 7200s | Append-only turn audit log; flushed to Postgres `match_events` at match end |
| `lock:match:{matchId}` | String | 2s (`PX 2000`) | Short mutex preventing simultaneous turn mutations |
| `user:{userId}:active_match` | String | 7200s | Active `matchId` for instant lobby Rejoin banner & reconnect sync |
| `user:{userId}:socket` | String | 3600s | Current active `socket.id` to enforce single active session |
| `queue:{mode}:{tier}` | Sorted Set | None | Member: `userId`, Score: `joinedAtMs` for FIFO Quick Match |
| `room:code:{CODE}` | String (JSON) | 900s (15m) | Private room lobby state (`hostId`, `players[]`, `entryFee`, `createdAt`) |
| `otp:{phone}` | String (JSON) | 300s (5m) | Hashed 6-digit OTP + attempt counter (max 3 retries) |
| `rl:{scope}:{ipOrUser}` | String (Int) | 60s | Sliding/fixed-window rate limit counter |

---

## 3. REST API Contract (`/api/v1`)

All protected endpoints require a valid `HttpOnly` JWT session cookie (or `Authorization: Bearer <token>` for mobile testing).

### Auth & Session
* `POST /api/v1/auth/google` — Body: `{ idToken }` -> Verifies Google ID token, creates user + 500 coin signup bonus if new, sets session cookie, returns `{ user, wallet, socketToken }`.
* `POST /api/v1/auth/otp/send` *(Option B)* — Body: `{ phone }` -> Rate-limited (3/10min), sends 6-digit OTP via MSG91 DLT template.
* `POST /api/v1/auth/otp/verify` *(Option B)* — Body: `{ phone, otp }` -> Verifies hash, creates/fetches user, returns `{ user, wallet, socketToken }`.
* `GET /api/v1/auth/me` — Returns `{ user, wallet, activeMatchId, socketToken }`.
* `POST /api/v1/auth/logout` — Clears session cookie.

### Profile, Wallet & History
* `PATCH /api/v1/profile` — Body: `{ displayName?, avatarId? }` -> Zod-validated update.
* `GET /api/v1/wallet/ledger?cursor=&limit=20` — Returns `{ balance, entries[] }` (paginated).
* `POST /api/v1/wallet/daily-bonus` — Credits 100 free virtual coins once every 24h (idempotency key: `daily:{userId}:{YYYY-MM-DD}`).
* `GET /api/v1/matches/history?limit=20` — Returns user's last 20 completed matches with rank & payout.

### Private Rooms
* `POST /api/v1/rooms/create` — Body: `{ maxPlayers: 2 | 4, entryFee: number }` -> Returns `{ roomCode, shareUrl, expiresAtMs }`.
* `GET /api/v1/rooms/:code` — Preview room status before joining.

### Minimal Admin Panel (Requires `role === 'ADMIN'`)
* `GET /api/v1/admin/overview` — Returns `{ onlineSockets, activeMatches, queuedPlayers, totalUsersToday }`.
* `GET /api/v1/admin/users?q=` — Search users by name/phone/id.
* `POST /api/v1/admin/users/:id/ban` — Body: `{ banned: boolean, reason: string }` -> Updates DB, kicks active socket immediately, logs to `admin_audit_logs`.
* `GET /api/v1/admin/matches/:id` — Returns full match metadata + turn-by-turn `match_events` log for dispute review.

---

## 4. Real-Time WebSocket Protocol (Socket.IO v4)

Connect to `wss://api.yourdomain.in` with `auth: { token: socketToken }`.

### Shared TypeScript Types

```ts
export type Color = 'RED' | 'GREEN' | 'YELLOW' | 'BLUE';
export type TurnPhase = 'AWAITING_ROLL' | 'AWAITING_MOVE' | 'COMPLETED';

export interface TokenState {
  index: 0 | 1 | 2 | 3;
  /**
   * -1      = In Home Yard (not yet deployed)
   * 0..50   = Steps progressed along the 52-tile main track (relative to player's start tile)
   * 51..55  = Inside player's private 5-tile Home Column (safe from capture)
   * 56      = Finished (Reached Center Home Triangle)
   */
  progress: number;
}

export interface PlayerState {
  seatIndex: 0 | 1 | 2 | 3;
  userId: string | null; // null for bots
  isBot: boolean;
  displayName: string;
  avatarId: number;
  color: Color;
  tokens: [TokenState, TokenState, TokenState, TokenState];
  connected: boolean;
  missedTurns: number; // 3 = FORFEITED
  forfeited: boolean;
  finishRank: number | null;
}

export interface MatchState {
  matchId: string;
  mode: 'QUICK_2P' | 'QUICK_4P' | 'PRIVATE';
  stateVersion: number;
  phase: TurnPhase;
  players: PlayerState[];
  activeSeat: 0 | 1 | 2 | 3;
  currentDice: number | null;        // 1..6 when in AWAITING_MOVE
  consecutiveSixes: number;          // 0..2 (3rd six cancels turn)
  legalTokenIndices: number[];       // Server-computed valid moves for active player
  turnExpiresAtMs: number;           // Authoritative Unix ms deadline
  serverNowMs: number;               // Included on snapshot for clock-skew correction
  winnerSeat: number | null;
}
```

### Client -> Server Events (With Acknowledgement Callbacks)

| Event | Payload | Ack Response |
| :--- | :--- | :--- |
| `queue:join` | `{ mode: 'QUICK_2P' \| 'QUICK_4P', tier: number }` | `{ ok: true } \| { ok: false, error }` |
| `queue:leave` | `{}` | `{ ok: true }` |
| `room:join` | `{ roomCode: string }` | `{ ok: true, room } \| { ok: false, error }` |
| `room:start` | `{ roomCode: string }` *(Host only)* | `{ ok: true } \| { ok: false, error }` |
| `match:sync` | `{ matchId: string }` | `{ ok: true, state: MatchState }` |
| `match:roll` | `{ matchId: string, expectedVersion: number }` | `{ ok: true } \| { ok: false, error }` |
| `match:move` | `{ matchId: string, tokenIndex: 0\|1\|2\|3, expectedVersion: number }` | `{ ok: true } \| { ok: false, error }` |
| `match:forfeit` | `{ matchId: string }` | `{ ok: true }` |

### Server -> Client Broadcast Events

| Event | Payload | Client Behavior |
| :--- | :--- | :--- |
| `queue:matched` | `{ matchId: string }` | Navigate to `/match/:matchId` and emit `match:sync` |
| `room:updated` | `{ roomCode, hostId, players[] }` | Refresh seats in Private Room lobby |
| `match:state_snapshot` | `{ state: MatchState }` | Hydrate/replace local board state cleanly |
| `match:dice_rolled` | `{ stateVersion, seat, dice, legalTokenIndices, tripleSixCancelled, nextActiveSeat, turnExpiresAtMs }` | Play dice animation -> pulse `legalTokenIndices` |
| `match:token_moved` | `{ stateVersion, seat, tokenIndex, fromProgress, toProgress, captured: { seat, tokenIndex } \| null, bonusTurn: boolean, nextActiveSeat, turnExpiresAtMs }` | Animate step-by-step hop -> capture reset animation if captured |
| `match:auto_played` | `{ seat, missedTurns, reason: 'TIMEOUT' }` | Show subtle toast ("Turn auto-played") + update strike dots |
| `match:player_status` | `{ seat, connected: boolean, forfeited: boolean }` | Toggle online/offline indicator on player HUD |
| `match:ended` | `{ matchId, rankings: [{ seat, userId, rank, payout }], newWalletBalance }` | Play victory fanfare -> transition to `/match/:id/result` |

### Standard Error Codes
`UNAUTHORIZED` | `INSUFFICIENT_COINS` | `NOT_YOUR_TURN` | `INVALID_PHASE` | `ILLEGAL_MOVE` | `STALE_VERSION` | `ROOM_NOT_FOUND` | `ROOM_FULL` | `RATE_LIMITED` | `ALREADY_IN_MATCH`
