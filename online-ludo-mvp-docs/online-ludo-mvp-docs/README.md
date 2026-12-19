# Online Ludo MVP — Senior Engineering & Product Documentation Pack

Version: 1.0 (Lean Render Launch Architecture)
Target Market: India (Mobile-First Web App)
Architecture: Authoritative Node.js/TypeScript + Socket.IO + Redis + PostgreSQL on Render (Singapore) + Cloudflare Pages

---

## Regulatory & Compliance Gate (Read Before Writing Wallet Code)

Under the **Promotion and Regulation of Online Gaming Act, 2025** (Rules effective May 2026), all real-money online games (skill, chance, or hybrid) are prohibited in India, and Indian banks/UPI/payment gateways (Razorpay, Cashfree, PayU) are legally barred from processing RMG transactions.

This documentation pack is engineered to be **compliance-ready** for:
1. **Recommended India Path:** Free-to-Play (F2P) Online Social Ludo monetised via Rewarded Ads, Cosmetic Skins (boards/dice/tokens), and VIP Subscriptions (virtual non-cashable coins only).
2. **International Path (Optional):** Licensed overseas jurisdictions only, with strict geo-blocking of Indian IP addresses and local gaming counsel sign-off.

The ledger and security architecture included here uses production double-entry accounting so virtual coins, in-app purchases, and audit logs remain tamper-proof regardless of monetisation model.

---

## Included Files

| File | Purpose | Primary Owner |
| :--- | :--- | :--- |
| `plan.txt` | 4-week sprint roadmap, strict MVP scope, Render/OSS stack, INR budget, risk register, go-live checklist | Tech Lead / PM |
| `system_design.md` | Full architecture diagrams, hot/cold state separation, reconnect protocol, anti-cheat, scaling path | Backend / Systems |
| `ui_ux_and_userflow.md` | Mobile-first UX rules, design tokens, 9 screen wireframes, 4 end-to-end user flows | Frontend / UI-UX |
| `api_and_db_spec.md` | PostgreSQL DDL schema, Redis keyspace, REST API contracts, typed Socket.IO event protocol | Full-Stack |
| `ludo_rules_and_engine_spec.md` | Deterministic pure-TypeScript Ludo state machine, board indexing math, edge cases, 25+ unit test cases | Game Engine Dev |

---

## Recommended Reading & Build Order

1. Read `plan.txt` to lock scope and budget with the client.
2. Build `packages/engine` strictly from `ludo_rules_and_engine_spec.md` and pass 100% of unit tests before building sockets or UI.
3. Provision Render Postgres + Redis + Backend using `api_and_db_spec.md` and `system_design.md`.
4. Build the mobile-first web client against `ui_ux_and_userflow.md`.
5. Run the pre-launch chaos & reconnect checklist in `plan.txt` before onboarding real users.
