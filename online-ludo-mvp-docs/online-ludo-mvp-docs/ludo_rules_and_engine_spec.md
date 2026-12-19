# Pure TypeScript Ludo Game Engine Specification (`packages/engine`)

Build this package with **zero external runtime dependencies** (pure functions + immutable state transitions). Every rule below is unambiguous so backend and frontend never drift out of sync.

---

## 1. Coordinate & Track Indexing Model

Using **relative progress (`-1` to `56`)** per token makes the rules 10× cleaner than raw `(x, y)` coordinates, because every player follows identical progression math and only maps to a global tile index when checking captures.

### Player Seat Offsets (Clockwise Standard Board)
* **2-Player Mode:** Uses opposite diagonal corners — **Seat 0 (RED, offset 0)** vs **Seat 2 (YELLOW, offset 26)** for fair symmetric distance.
* **4-Player Mode:**
  * Seat 0 — `RED`:    `startOffset = 0`
  * Seat 1 — `GREEN`:  `startOffset = 13`
  * Seat 2 — `YELLOW`: `startOffset = 26`
  * Seat 3 — `BLUE`:   `startOffset = 39`

### Token Progress Mapping
```ts
progress === -1      // Inside Home Yard (needs a 6 to enter at progress = 0)
0 <= progress <= 50  // On shared 52-tile outer track:
                     //   globalTile = (startOffset + progress) % 52
51 <= progress <= 55 // Inside player's private 5-tile Home Column (cannot be captured)
progress === 56      // Finished in Center Home Triangle
```

### The 8 Safe Squares (Global Tile Indices `0..51`)
Tokens on these global tiles **can never be captured** (multiple colours can coexist peacefully):
```ts
export const SAFE_GLOBAL_TILES = new Set<number>([
  0,  // Red Start
  8,  // Red Star
  13, // Green Start
  21, // Green Star
  26, // Yellow Start
  34, // Yellow Star
  39, // Blue Start
  47, // Blue Star
]);
```

---

## 2. Exact Ruleset (Classic Indian Online Ludo Standard)

1. **Entering the Board:** A token at `progress === -1` can move **only on a roll of 6**, placing it at `progress = 0` (its own safe Start square).
2. **Normal Movement:** A token at `0 <= progress <= 55` can move `dice` steps **only if** `progress + dice <= 56`. Exact roll is required to land on `56` (Home).
3. **Captures:**
   * Only possible when the moving token lands on `0 <= toProgress <= 50`.
   * Compute `targetGlobalTile = (activePlayer.startOffset + toProgress) % 52`.
   * If `SAFE_GLOBAL_TILES.has(targetGlobalTile)` -> **No capture** (safe zone).
   * Otherwise, find all opponent tokens currently on `targetGlobalTile` (`0 <= oppToken.progress <= 50`).
   * **MVP Rule (Clean & Standard):** Any single opponent token on a non-safe tile is sent back to Yard (`progress = -1`). *(Optional configurable flag: `protectStackedPairs = false` by default in standard MPL/Ludo King Quick mode so games finish fast in 5–7 minutes.)*
4. **Bonus Turns (Extra Roll):** The active player keeps their turn (`activeSeat` unchanged) if ANY of the following occurred:
   * Rolled a `6` (and it was NOT their 3rd consecutive `6`).
   * Captured an opponent token.
   * Moved a token into Home (`toProgress === 56`) while still having other unfinished tokens.
5. **Triple-Six Rule:**
   * Rolling 1st `6` -> `consecutiveSixes = 1` (normal play + bonus turn).
   * Rolling 2nd `6` -> `consecutiveSixes = 2` (normal play + bonus turn).
   * Rolling 3rd `6` -> `consecutiveSixes` resets to `0`, **no move allowed**, turn immediately passes to next active non-forfeited seat.
6. **No Legal Moves:** If `legalTokenIndices.length === 0` after a roll, immediately pass turn to the next seat (wait 800ms on UI for player to see dice value).
7. **Auto-Move Optimization (UX):** If `legalTokenIndices.length === 1` (or all legal tokens are at the exact same `progress`, e.g., all 4 tokens in Yard on a `6`), server can either execute automatically after a 300ms pause OR accept the single click cleanly. Recommend **auto-executing when all legal options are functionally identical** to speed up 2P games.
8. **Winning Condition:**
   * **2P Mode:** First player with all 4 tokens at `progress === 56` (or last non-forfeited player) wins immediately (`phase = 'COMPLETED'`).
   * **4P Mode (MVP Fast Mode):** Game ends as soon as 1st place finishes (remaining ranks sorted by total token progress sum, then captures) OR continues until 3rd finishes — **recommended for MVP: End immediately on 1st place win** (or 1st + 2nd) to keep matches under 8 minutes and reduce drop-offs.

---

## 3. Pure Function Signatures (`packages/engine/src/index.ts`)

```ts
export function createInitialMatch(params: CreateMatchParams): MatchState;
export function getLegalTokenIndices(state: MatchState, dice: number): number[];
export function applyDiceRoll(state: MatchState, dice: number, nowMs: number): RollResult;
export function applyTokenMove(state: MatchState, tokenIndex: number, nowMs: number): MoveResult;
export function applyTurnTimeout(state: MatchState, rng: () => number, nowMs: number): TimeoutResult;
export function chooseBotMove(state: MatchState): number;
```

### Smart Bot Heuristic (`chooseBotMove`)
Score every legal token and pick the highest (takes <0.1ms):
* `+100` if move reaches Home (`toProgress === 56`)
* `+85` if move captures an opponent token
* `+50` if move lands on a Safe Square (`SAFE_GLOBAL_TILES`)
* `+45` if move enters Home Column (`toProgress >= 51`)
* `+35` if move deploys a token from Yard (`fromProgress === -1`)
* `+25` if token is currently in danger (an opponent is 1–6 tiles behind on a non-safe tile) and moving escapes danger
* `-20` if move leaves a Safe Square and lands within 1–6 tiles ahead of an opponent
* `+progress * 0.3` tie-breaker (prefer advancing lead token)

---

## 4. Mandatory Unit Test Matrix (Pass 100% Before Building UI)

1. Yard entry requires exact `6`; rolls `1..5` return `legalTokenIndices = []`.
2. Seat 0..3 global tile wrap-around math (`(39 + 15) % 52 === 2`).
3. 2-Player mode assigns opposite seats (`RED` offset 0 & `YELLOW` offset 26).
4. Token at `progress = 50` rolling `1` enters Home Column (`51`), NOT global tile `51`.
5. Exact roll required for Home (`56`): token at `54` rolling `3` is illegal; rolling `2` reaches `56`.
6. Capture on non-safe tile resets opponent token to `-1` and grants bonus turn.
7. Landing on all 8 `SAFE_GLOBAL_TILES` never triggers capture.
8. Landing on opponent inside Home Column is impossible (separate private tracks).
9. Rolling 1st and 2nd `6` grants bonus turn; 3rd consecutive `6` cancels turn & resets counter.
10. Bonus turn from capture does NOT increment `consecutiveSixes`.
11. Moving a token to `56` grants bonus turn unless it is the 4th (winning) token.
12. 4th token reaching `56` transitions match to `COMPLETED` and sets `winnerSeat`.
13. Rejecting `applyDiceRoll` when `phase !== 'AWAITING_ROLL'` or wrong seat.
14. Rejecting `applyTokenMove` for illegal `tokenIndex` or stale `stateVersion`.
15. Turn timeout increments `missedTurns` and auto-plays a legal move.
16. Manual move resets `missedTurns` back to `0`.
17. 3rd consecutive timeout sets `forfeited = true` and skips that seat in all future turns.
18. In 2P mode, forfeit immediately ends match and awards win to remaining player.
19. In 4P mode, forfeit removes player from turn rotation; match ends if only 1 player remains.
20. Fuzz test: Simulate **1,000 randomized full 2P and 4P matches** using `chooseBotMove` — assert every single match terminates in `< 600` turns with a valid winner and zero thrown exceptions.
