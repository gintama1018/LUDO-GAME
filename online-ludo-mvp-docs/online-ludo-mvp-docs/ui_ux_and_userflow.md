# Online Ludo MVP — UI/UX Design Spec, Pages & User Flows

## 1. Mobile-First UX Principles (India Context)

Over 85% of Indian casual Ludo traffic comes from budget-to-mid-range Android smartphones (360×800 to 412×915 CSS px) on variable 4G/5G connections.

1. **Portrait-Only Thumb-Zone Ergonomics:** Every primary control (Dice Roll button, Movable Tokens, Quick Match CTA) sits in the lower 60% of the screen for effortless one-handed play.
2. **Sub-2-Second First Load:** Target `< 250 KB` gzipped JS/CSS bundle. Use vector SVG for the Ludo board and tokens instead of heavy PNG sprite sheets.
3. **Zero Ambiguity During Turns:**
   * Active player's corner glows + displays a radial 15-second countdown ring.
   * When dice lands, **only legally movable tokens pulse/scale up**; illegal tokens slightly dim.
   * **Single-Move Auto-Advance:** If only 1 token can legally move (or all movable tokens are stacked identically in home yard on a 6), highlight briefly (250ms) and auto-move to keep gameplay snappy.
4. **Haptic & Audio Micro-Feedback:** Subtle `navigator.vibrate()` (15ms on roll, 40ms on capture, double-pulse on win) + lightweight Web Audio API synthesized/tiny `.ogg` sounds with a 1-tap mute toggle.
5. **Graceful Network Transparency:** Never freeze silently. Show a clean non-blocking top pill (`Reconnecting... 3s`) if WebSocket drops and auto-dismiss on snapshot sync.

---

## 2. Visual Design System Tokens

* **Theme Direction:** Crisp Dark-Slate Arena with High-Contrast Classic Ludo Colours (reduces battery drain on OLED phones and makes tokens pop).
* **Backgrounds:**
  * App Canvas: `#0F172A` (Slate 900)
  * Elevated Card: `#1E293B` (Slate 800) with `1px solid #334155`
  * Board Surface: `#F8FAFC` (Warm crisp off-white for high contrast against tokens)
* **Classic Player Colours (WCAG AA Checked):**
  * Red: `#EF4444` (Deep border `#991B1B`)
  * Green: `#22C55E` (Deep border `#166534`)
  * Yellow: `#EAB308` (Deep border `#854D0E`)
  * Blue: `#3B82F6` (Deep border `#1E40AF`)
* **Typography:** `Plus Jakarta Sans` or `Inter` (loaded via Google Fonts / system fallback); `tabular-nums` strictly enabled for timers, coin balances, and room codes.
* **Touch Targets:** Minimum `44 × 44 px` tap hitbox on every button and movable token (add invisible padding around small board tiles so fat-finger taps never miss).

---

## 3. Complete MVP Page Inventory (9 Screens Total)

| # | Route | Screen Name | Core Responsibility |
| :--- | :--- | :--- | :--- |
| 1 | `/login` | **Splash & Auth** | Brand intro, Google Sign-In (or Mobile OTP), 18+/T&C consent checkbox |
| 2 | `/` | **Home / Lobby** | Coin balance pill, Active Match Rejoin banner, 2P Quick Match, 4P Quick Match, Play with Friends |
| 3 | `/queue/:mode` | **Matchmaking Overlay** | Searching animation, 12s progress indicator, Cancel button, opponent reveal transition |
| 4 | `/room/:code` | **Private Room Lobby** | 6-char room code, Copy & WhatsApp share buttons, 4 seat slots, Host "Start Game" CTA |
| 5 | `/match/:id` | **Live Game Arena** | 15×15 SVG Ludo board, 4 corner player HUDs, countdown ring, interactive dice dock, menu/mute |
| 6 | `/match/:id/result` | **Match Result** | Rank podium (1st–4th), coin reward summary, match stats (captures/sixes), Play Again / Home |
| 7 | `/wallet` | **Coins & Ledger** | Current virtual coin balance, Daily Free Bonus claim, immutable transaction history list |
| 8 | `/profile` | **Profile & Settings** | Display name, avatar picker (8 preset SVGs), Win/Loss stats, Sound/Vibration toggles, Match History, Logout |
| 9 | `/admin` | **Admin Panel (RBAC)** | Live CCU & active rooms counter, User search + Ban/Unban, Match audit inspector |

---

## 4. Key Mobile Wireframes (390 × 844 Viewport)

### Screen 2: Home / Lobby (`/`)
```
+---------------------------------------+
|  [Avatar] Sonu      [ (C) 2,450 + ]   |  <-- Sticky Top Bar (56px)
+---------------------------------------+
|  (!) Live Match in Progress  [REJOIN] |  <-- Only visible if active_match exists
+---------------------------------------+
|                                       |
|   +-------------------------------+   |
|   |   2-PLAYER QUICK MATCH        |   |  <-- Primary CTA Card
|   |   Fast 1v1 • Entry: 100 Coins |   |
|   |               [ PLAY NOW -> ] |   |
|   +-------------------------------+   |
|                                       |
|   +-------------------------------+   |
|   |   4-PLAYER CLASSIC            |   |  <-- Secondary CTA Card
|   |   4-Way Battle • Entry: 100   |   |
|   |               [ PLAY NOW -> ] |   |
|   +-------------------------------+   |
|                                       |
|   +---------------+ +-------------+   |
|   | CREATE ROOM   | | JOIN CODE   |   |  <-- Play with Friends Split Cards
|   | With Friends  | | [ K7M9PQ ]  |   |
|   +---------------+ +-------------+   |
|                                       |
+---------------------------------------+
|  [Home]      [Wallet]      [Profile]  |  <-- Bottom Nav Bar (60px)
+---------------------------------------+
```

### Screen 5: Live Game Arena (`/match/:id`)
```
+---------------------------------------+
| [< Leave]   Room #8492   [Sound][i]   |  <-- Slim Header (44px)
+---------------------------------------+
| [RED HUD]                 [GREEN HUD] |  <-- Top Players (Avatar + Timer Ring
|  Bot_Ravi (o)            (o) Ananya   |      + Connection Dot + Missed Strikes)
+---------------------------------------+
| +-----------------------------------+ |
| | [R Yard] |  |  |  | [G Yard]      | |
| |          |  |  |  |               | |
| |----------+  |  |  +---------------| |
| |          |  [HOME] |              | |  <-- 1:1 Square Responsive SVG Board
| |----------+  |  |  +---------------| |      (Full viewport width - 16px pad)
| | [B Yard] |  |  |  | [Y Yard]      | |
| |          |  |  |  |               | |
| +-----------------------------------+ |
+---------------------------------------+
| [BLUE HUD - YOU]         [YELLOW HUD] |  <-- Bottom Players
|  Sonu (YOUR TURN!)         (o) Aman   |
+---------------------------------------+
|         +-------------------+         |
|         |   [ 3D DICE: 6 ]  |         |  <-- Dedicated Thumb-Zone Dice Dock
|         |   TAP TO ROLL     |         |      (Large 72x72 touch target +
|         +-------------------+         |       15s linear progress bar)
+---------------------------------------+
```

---

## 5. Core End-to-End User Flows

### Flow 1: First-Time Onboarding (< 15 Seconds to First Match)
```
[Land on /login]
   -> Tap "Continue with Google" (or enter 10-digit Mobile + 6-digit OTP)
   -> Backend verifies token -> creates `users` + `wallet_accounts`
      -> credits 500 Welcome Virtual Coins (idempotent ledger entry `signup_bonus:{userId}`)
   -> Redirect to `/` (Home Lobby) with 500 coins visible
   -> Tap "2-Player Quick Match" -> Immediately enters Matchmaking
```

### Flow 2: Quick Match + Seamless Bot Fallback
```
[Tap "2P Quick Match"]
   -> Client checks coin balance >= entry_fee -> emits `queue:join { mode: '2P', tier: 100 }`
   -> Server pushes user into Redis queue -> opens Matchmaking Overlay ("Finding opponent...")
   -> Case A (Human found in <12s):
        Server creates match, atomically debits entry coins, emits `queue:matched { matchId }`
   -> Case B (12s elapsed, queue incomplete):
        Server fills remaining seat(s) with server-side Bot -> emits `queue:matched { matchId }`
   -> Both clients navigate to `/match/:id` -> render board -> 3-2-1 countdown -> Turn 1 starts
```

### Flow 3: Private Room (WhatsApp-First Virality)
```
[Host taps "Create Room"]
   -> Server generates 6-char code `K7M9PQ` (15m TTL) -> opens `/room/K7M9PQ`
   -> Host taps "Share on WhatsApp" -> opens `https://wa.me/?text=Join%20my%20Ludo%20match!%20Code:%20K7M9PQ%20https://domain.in/room/K7M9PQ`
   -> Friend clicks link -> (auto-logs in if needed, preserving redirect URL) -> auto-joins seat 2
   -> Host sees seat 2 turn green -> taps "Start Match" (enabled once >= 2 players seated)
   -> Match begins immediately with 0 entry fee (friendly) or agreed virtual stake
```

### Flow 4: Mid-Match Network Drop & Recovery
```
[Player is on Turn 14 -> Enters elevator -> 4G drops]
   -> Socket.IO disconnects -> UI shows non-blocking yellow pill: "Connection lost. Reconnecting..."
   -> Server marks player `OFFLINE`, broadcasts gray dot to opponents, keeps match alive
   -> If player's turn expires during drop -> Server auto-plays 1 legal move & marks Strike 1/3
   -> 8 seconds later -> 4G returns -> Socket.IO reconnects -> Client emits `match:sync { matchId }`
   -> Server returns authoritative `MatchState` snapshot + `serverNowMs`
   -> UI snaps tokens cleanly to current coordinates, hides banner, player resumes seamlessly
```

---

## 6. UI State & Edge-Case Checklist

* **Double-Tap Prevention:** Disable Roll button immediately on tap (`isRolling = true`) until `match:dice_rolled` or error ack returns (max 3s safety timeout).
* **Stacked Tokens on Same Tile:** When 2+ tokens occupy the same square, render them slightly offset in a neat 2×2 micro-cluster with a tiny `×2` badge so no token is ever hidden underneath another.
* **Safe Square Clarity:** Mark all 8 safe squares with distinct star icons and subtle tinted fill so players immediately recognize protected tiles.
* **Leave Match Confirmation:** Tapping Back/Leave during an active match opens a confirmation dialog: *"Leaving will forfeit this match and its entry coins. Stay / Forfeit."*
