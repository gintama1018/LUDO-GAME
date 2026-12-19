-- Ludo Thunder MVP — Initial PostgreSQL 16 Schema (with contra-account zero-sum invariant)
-- Uses PostgreSQL 13+ built-in gen_random_uuid() (no external extension dependency).

-- 1. USERS
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name    VARCHAR(32) NOT NULL,
    avatar_id       SMALLINT NOT NULL DEFAULT 1,
    role            VARCHAR(16) NOT NULL DEFAULT 'PLAYER' CONSTRAINT users_role_check CHECK (role IN ('PLAYER', 'ADMIN')),
    status          VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CONSTRAINT users_status_check CHECK (status IN ('ACTIVE', 'BANNED')),
    ban_reason      TEXT,
    games_played    INT NOT NULL DEFAULT 0,
    games_won       INT NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. AUTH IDENTITIES (GOOGLE, PHONE_OTP, and local DEV only)
CREATE TABLE IF NOT EXISTS auth_identities (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider        VARCHAR(16) NOT NULL CONSTRAINT auth_identities_provider_check CHECK (provider IN ('GOOGLE', 'PHONE_OTP', 'DEV')),
    provider_uid    VARCHAR(128) NOT NULL,
    email           VARCHAR(255),
    phone           VARCHAR(20),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT auth_identities_provider_uid_unique UNIQUE (provider, provider_uid)
);

CREATE INDEX IF NOT EXISTS idx_auth_identities_user ON auth_identities (user_id);

-- 3. WALLET ACCOUNTS (1 per user + singleton system accounts)
CREATE TABLE IF NOT EXISTS wallet_accounts (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    account_type    VARCHAR(24) NOT NULL CONSTRAINT wallet_accounts_type_check CHECK (
                        account_type IN ('USER_COINS', 'MATCH_ESCROW', 'SYSTEM_BONUS', 'SYSTEM_FEE')
                    ),
    balance         BIGINT NOT NULL DEFAULT 0,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT wallet_accounts_balance_check CHECK (account_type = 'SYSTEM_BONUS' OR balance >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS wallet_system_account_type_uidx
    ON wallet_accounts (account_type)
    WHERE user_id IS NULL;

-- 4. IMMUTABLE DOUBLE-ENTRY LEDGER
CREATE TABLE IF NOT EXISTS ledger_entries (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tx_group_id     UUID NOT NULL,
    account_id      UUID NOT NULL REFERENCES wallet_accounts(id),
    direction       VARCHAR(8) NOT NULL CONSTRAINT ledger_entries_direction_check CHECK (direction IN ('DEBIT', 'CREDIT')),
    amount          BIGINT NOT NULL CONSTRAINT ledger_entries_amount_check CHECK (amount > 0),
    balance_after   BIGINT NOT NULL,
    entry_type      VARCHAR(32) NOT NULL CONSTRAINT ledger_entries_entry_type_check CHECK (
                        entry_type IN (
                            'SIGNUP_BONUS',
                            'DAILY_BONUS',
                            'MATCH_ENTRY',
                            'MATCH_REWARD',
                            'MATCH_REFUND',
                            'STORE_PURCHASE',
                            'ADMIN_ADJUST',
                            'BOT_WIN_SWEEP',
                            'BOT_STAKE'
                        )
                    ),
    reference_id    UUID,
    idempotency_key VARCHAR(128) NOT NULL UNIQUE,
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_account_created ON ledger_entries (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_reference ON ledger_entries (reference_id);
CREATE INDEX IF NOT EXISTS idx_ledger_tx_group ON ledger_entries (tx_group_id);

-- Enforce negative balance_after ONLY for SYSTEM_BONUS contra-account.
CREATE OR REPLACE FUNCTION enforce_ledger_balance_after()
RETURNS TRIGGER AS $$
DECLARE
    acct_type VARCHAR(24);
BEGIN
    SELECT account_type INTO acct_type FROM wallet_accounts WHERE id = NEW.account_id;
    IF acct_type IS NULL THEN
        RAISE EXCEPTION 'Referenced wallet account % does not exist', NEW.account_id
            USING ERRCODE = '23503';
    END IF;
    IF acct_type <> 'SYSTEM_BONUS' AND NEW.balance_after < 0 THEN
        RAISE EXCEPTION 'Negative balance_after (%) is only permitted for SYSTEM_BONUS, got %',
            NEW.balance_after, acct_type
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_balance_after ON ledger_entries;
CREATE TRIGGER trg_ledger_balance_after
    BEFORE INSERT OR UPDATE ON ledger_entries
    FOR EACH ROW
    EXECUTE FUNCTION enforce_ledger_balance_after();

-- Prevent in-place edits to committed ledger rows.
CREATE OR REPLACE FUNCTION prevent_ledger_update()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'ledger_entries is immutable and cannot be updated'
        USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_immutable
    BEFORE UPDATE ON ledger_entries
    FOR EACH ROW
    EXECUTE FUNCTION prevent_ledger_update();

-- 5. MATCHES (Cold Record)
CREATE TABLE IF NOT EXISTS matches (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mode            VARCHAR(16) NOT NULL CONSTRAINT matches_mode_check CHECK (mode IN ('QUICK_2P', 'QUICK_4P', 'PRIVATE')),
    room_code       VARCHAR(8),
    entry_fee       BIGINT NOT NULL DEFAULT 0 CONSTRAINT matches_entry_fee_check CHECK (entry_fee >= 0),
    prize_pool      BIGINT NOT NULL DEFAULT 0 CONSTRAINT matches_prize_pool_check CHECK (prize_pool >= 0),
    status          VARCHAR(16) NOT NULL CONSTRAINT matches_status_check CHECK (status IN ('ACTIVE', 'COMPLETED', 'CANCELLED')),
    winner_user_id  UUID REFERENCES users(id),
    total_turns     INT NOT NULL DEFAULT 0,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_matches_status_started ON matches (status, started_at DESC);

-- 6. MATCH PLAYERS
CREATE TABLE IF NOT EXISTS match_players (
    match_id        UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    seat_index      SMALLINT NOT NULL CONSTRAINT match_players_seat_check CHECK (seat_index BETWEEN 0 AND 3),
    user_id         UUID REFERENCES users(id),
    is_bot          BOOLEAN NOT NULL DEFAULT FALSE,
    display_name    VARCHAR(32) NOT NULL,
    color           VARCHAR(8) NOT NULL CONSTRAINT match_players_color_check CHECK (color IN ('RED', 'GREEN', 'YELLOW', 'BLUE')),
    final_rank      SMALLINT CONSTRAINT match_players_rank_check CHECK (final_rank IS NULL OR final_rank BETWEEN 1 AND 4),
    payout_amount   BIGINT NOT NULL DEFAULT 0,
    forfeited       BOOLEAN NOT NULL DEFAULT FALSE,
    captures_made   SMALLINT NOT NULL DEFAULT 0,
    PRIMARY KEY (match_id, seat_index)
);

CREATE INDEX IF NOT EXISTS idx_match_players_user ON match_players (user_id, match_id);

-- 7. MATCH AUDIT LOG
CREATE TABLE IF NOT EXISTS match_events (
    match_id        UUID PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
    events_json     JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. ADMIN AUDIT LOGS
CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_user_id   UUID NOT NULL REFERENCES users(id),
    action          VARCHAR(32) NOT NULL,
    target_user_id  UUID REFERENCES users(id),
    details         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
