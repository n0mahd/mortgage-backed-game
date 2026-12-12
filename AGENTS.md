# Mortgage Backed: Agent Guide

Multiplayer Monopoly parody with Wall Street mechanics (IPOs, loans, shares, chairman-run corporations) played in browsers and by AI agents over MCP. No-build classic `<script>` frontend + Express / Socket.IO / SQLite backend; the server owns every rule.

Docs: rules in `documents/game-rules.md` and `README.md`, UI in `documents/design-system.md`, accounts in `documents/accounts-and-game-management.md`, privacy in `documents/privacy.md`, roadmap in `documents/roadmap.md`, setup in `SETUP.md`. Operational/design memory lives in Mixtape (`mortgage-ops-and-dev`, `mortgage-ui-and-design`, `mortgage-game-rules-design`).

## Code Map

- **Backend (`backend/`):** `backend/server.js` (Express, Socket.IO auth/`join_room`, 4xx error handler), `backend/config.js`, `backend/db.js`, `backend/migrations.js`, `backend/auth.js`, `backend/helpers.js`, `backend/rateLimit.js`.
  - **Domain (`backend/domain/`):** `backend/domain/gameRules.js` (only public import for layered pure modules in `backend/domain/gameRulesInternal/`: `board`/`util` -> `ledger` -> `corporateFinance`/`loans` -> `corporations` -> `bankruptcy`/`auctions`/`trades`/`debt`/`ruleChanges` -> `movement` -> `corporationManagement` -> `mergers` -> `turns` -> `state` -> `applyAction`) and `backend/domain/actionCatalog.js`.
  - **Services (`backend/services/`):** `backend/services/gameActions.js` (sole `games` writer + `projectGameStateForClient`), `backend/services/rooms.js` (`canViewRoom`), `backend/services/roomEvents.js`, `backend/services/accounts.js`, `backend/services/roomManagement.js`, `backend/services/agentSeats.js`, `backend/services/rejoinRequests.js`, `backend/services/seatLinks.js`, `backend/services/hostTransfers.js`, `backend/services/roomEmails.js`, `backend/services/mailer.js`, `backend/services/push.js`, `backend/services/turnAlerts.js`, `backend/services/presence.js`, `backend/services/audit.js`.
  - **Routes & MCP:** `backend/routes/` (`auth.js`, `rooms.js`, `seatLinks.js`, `hostTransfers.js`, `games.js`, `push.js`) and `backend/mcp/` (`server.js`, `gameSummary.js`, `rules.js`).
- **Frontend (`src/` + root `*.html`):** one HTML page per screen (`index.html`, `auth.html`, `lobby.html`, `waiting.html`, `game.html`, `hotseat.html`, `home-screen.html`, `design-system.html`), `src/js/api.js`, `src/js/ui.js`, `src/js/game.js` + feature scripts/display mirrors in `src/js/game/`, `src/js/board.js`, and split CSS in `src/css/tokens.css`, `src/css/base.css`, `src/css/game.css`.
- **Tests & Skills:** `backend/tests/` (Jest), `tests/e2e/` (Playwright via `scripts/e2e-harness.js`), `scripts/check-static-assets.js`, `scripts/check-asset-versions.js`, `scripts/check-architecture.js`, `.agents/skills/verify-mortgage/SKILL.md` (update `.agents/skills/verify-mortgage/scripts/lib/bot.js` if renaming `data-game-action`/modal IDs), and `.agents/skills/ux-review/SKILL.md`.

## Rules

- **Single state-write path:** Game state changes only through `applyAction` via `applyGameAction` in `backend/services/gameActions.js`. Rules live strictly in `backend/domain/`; import `backend/domain/gameRules.js`, never `backend/domain/gameRulesInternal/` (`npm run test:architecture` enforces layer boundaries and every backticked repo path in this file).
- **Keep all 4 rule docs in step (same commit):** `documents/game-rules.md`, `README.md`, `backend/mcp/rules.js`, and `backend/domain/actionCatalog.js` (`backend/tests/unit/action-catalog.test.js` checks action parity).
- **Access & MCP:** Always check room reads with `canViewRoom` (never bare `room_members`). MCP agents act only as their own seat (no room create/join/host actions). Players alter each other's holdings only via accepted offers (except passed merger votes).
- **No build step & cache busting:** Classic scripts only; `src/js/game.js` shares global scope with `src/js/game/` (`apiFetch`, top-level `let` + unique handler names). Cloudflare caches `/src/` for 4 h — raise `?v=` on every HTML page loading any changed `src/` file above `origin/main` and live (`npm run test:static`, `npm run check:deploy`).
- **Design system & copy:** Light Banknote Tabletop (`documents/design-system.md`) — use tokens/classes only (no inline styles or raw hex), keep copy minimal (no duplicate facts), place turn actions in `renderActionButtons()`, optional moves in `renderMoveTools()`, host controls in `renderHostPanel()`, and verify 320/375/390px (`tests/e2e/mobile-layout.spec.js`).
- **Live screens:** Every screen showing server state needs one coalesced resync called on relevant socket events, socket (re)join, `watchForMissedUpdates` in `src/js/api.js`, and `reloadOnSignInChange` (non-hotseat). Cover new live screens like `tests/e2e/live-screens.spec.js`.
- **Keep this map true:** Update `AGENTS.md` in the same commit when files move or rules change.

## Verification & Definition of Done

- Quick: `npm run test:static && npm run test:architecture`
- Backend: `npm --prefix backend test -- --runInBand`
- E2E: `npm run test:e2e` (default dev ports `3011`/`3111`; pass `--web-port`/`--api-port`/`--db-path` alongside another server) | Full: `npm test` (small low-risk fixes may run narrow touched checks and state so).
- Before merge/deploy on user-data/auth/rule changes, run `privacy-check` gate (`--base origin/main --url https://mortgage.abdlh.com --own-domain abdlh.com`) and keep `documents/privacy.md` true.

## Dev vs. Production

- **Production (`https://mortgage.abdlh.com`):** M60e (`ssh m60e`), `mortgage-backend` on `127.0.0.1:3010`, `/mnt/ssd/projects/mortgage-backed` (deployed via `git archive` after `npm run check:deploy` + SQLite `.backup`; `NODE_ENV=production` refuses `PUSH_ALLOW_LOCAL_ENDPOINTS`). Never point dev servers or tests at prod; see Mixtape `mortgage-ops-and-dev`.
- **Development:** Runs on `omarchy-mini` (Pi retired `2026-11-26`), dev ports `3111` (API) / `3011` (web, bound `0.0.0.0` for Tailscale phone testing) with an isolated dev SQLite DB. Report dev command, Tailscale URL, checks run, and whether prod was touched.
