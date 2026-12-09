# Design System: "Light Banknote Tabletop"

The visual and interaction rules for every screen of Mortgage Backed Monopoly. The palette, voice, and
brand rationale come from `documents/brand-book.md`; this page covers how they become UI.

- Tokens: `src/css/tokens.css`. Load it before `src/css/base.css` on every page.
- Components: `src/css/base.css` (shared shell, forms, sheets, auth/lobby/waiting/landing on every page) and `src/css/game.css` (game, board, market, and tabletop on `game.html`, `hotseat.html`, and `design-system.html`).
- Presentation helpers: `src/js/ui.js` (`formatMoney`, `playerInitials`, `renderDicePair`, `showToast`, `escapeHtml`, `copyText`),
  and the dialog helpers (`setupDialogs`, `openDialog`, `confirmDialog`, `promptDialog`, `showSheetError`, `reportActionError`).
- Specimen: `design-system.html` renders every component against real tokens.
- Turn alerts: `src/js/turn-notifications.js` (state and Web Push), `home-screen.html` with
  `src/js/home-screen.js` (Add to Home Screen handoff).

## Who it's for and what it must do

People play live with friends, mostly on phones, often while talking over each other. Every game screen
answers three questions in this order: whose turn is it, how much money do I have, and what can I do next.
The thing the game needs from you sits under your thumb.

## Concept

A sunlit board game on a banknote tabletop. The page is cool mint felt, cards and sheets are warm ivory
paper, money is engraved, and properties are title deeds with their street colour. One element is allowed
to be bold: the **turn ticket**, a forest-green note with a guilloché texture, a thin brass engraved
frame, and your cash in large Besley numerals. Everything around it stays quiet, native, and flat.

**Light only.** There is no dark theme and there never will be: this is a game, not a dev portal.
`tokens.css` declares `color-scheme: only light` and every page has
`<meta name="color-scheme" content="only light">`, so Android Chrome and Samsung Internet never
auto-darken the paper. Never add `prefers-color-scheme: dark` rules. `tests/e2e/ux-guardrails.spec.js`
checks all of this.

## Color

| Token | Hex | Use |
|---|---|---|
| `--paper` / `--paper-deep` | `#E7EFEA` / `#DCE7E0` | Page background (mint felt) / pressed rows, tracks |
| `--note` | `#FCF9F2` | Grouped surfaces, inputs, sheets' cards (ivory paper) |
| `--deed` | `#FFFFFF` | Title deeds, chips and cards that sit on the paper |
| `--ink` / `--ink-2` / `--ink-3` | `#14241C` / `#3D5045` / `#56675C` | Text: primary, secondary, tertiary |
| `--rule` / `--rule-strong` | `#D5DED5` / `#B6C5BA` | Row hairlines / input borders |
| `--forest` | `#1B4332` | Chrome: tab bar, turn ticket, invite code |
| `--emerald` | `#2D6A4F` | Primary action |
| `--mint-wash` | `#DCEFE2` | Secondary buttons, selected rows |
| `--gold` / `--gold-bright` / `--gold-wash` | `#7E5A12` / `#C89B3C` / `#F5ECD6` | Antique brass: monopolies, jail card, auctions, the square you're on, a vote waiting |
| `--brass` / `--gold-ink` / `--gold-press` | `#B8892D` / `#654A0E` / `#B8892D` | Engraved brass rules / text on gold-wash / pressed brass buttons |
| `--street-*` | board colours | Street colours as tokens (`--street-brown` … `--street-utility`), the same values as `PROP_COLORS` |
| `--on-dark` | `#FFFFFF` | Text on forest, emerald, danger and player-color fills |
| `--danger` / `--danger-wash` | `#B42318` / `#FBE7E4` | Bankruptcy, money owed, End Game |

Rules:
- Red means money is at risk. Never use it for decoration or for a neutral "cancel".
- Gold marks something valuable or time-sensitive. One gold element per view is the norm.
- Board property colors (`PROP_COLORS` in `board.js`) and player colors (`PLAYER_COLORS`) are game data,
  not brand colors. Show them as deed bands, swatches, and avatars only.
- Primary buttons are forest/emerald on paper; brass (`.btn-gold`) is the primary only on forest plates.
- The one outside color is Safari's own blue (`--safari-blue`, `#007AFF`), scoped to `.home-screen-steps`
  and used only on the Share and Add to Home Screen glyphs, so people recognise the controls they're
  looking for in Safari. Don't use it anywhere else.

## Type

- **Besley** (self-hosted variable font, OFL, `src/assets/fonts/`) for money, room codes, screen titles,
  and sheet titles. Use `font-variant-numeric: lining-nums proportional-nums`. **Never enable `tnum` on
  Besley**: its tabular zero is drawn at the wrong weight.
- **System UI** (`--font-ui`: SF Pro on iOS, Roboto on Android) for everything else, so the app reads as
  native. Tabular figures are fine here (log times, rent chips).
- Scale follows iOS text styles: caption 13, footnote 14, subhead 15, body 17, title3 20, title2 24,
  title1 32, display 44.
- Sentence case everywhere. No all-caps labels, no letter-spaced eyebrows. Room codes are the one
  letter-spaced element, because people read them aloud.

## Layout

- Mobile first: one column, `--page-max` 560px. At 900px and up the tab bar becomes a segmented control
  under the app bar and the game becomes two columns (turn on the left, players on the right).
- **Desktop split tabletop** (1024px and up, in `src/css/game.css`): the live board fills the left
  and the chosen tab (Game, Market or Recent events) is the rail on the right, one column. The Board tab
  still opens the full board with its players and events. `game.js` keeps `body[data-section]` on the
  chosen tab. The board's own Roll button hides in the split (the rail's dock has it).
- Spacing is a 4pt grid (`--s1`…`--s10`). Page gutters are 16px.
- Respect safe areas: `viewport-fit=cover` plus `--safe-top`/`--safe-bottom` on fixed chrome.
- Corner radius encodes hierarchy: sheet 22 > group 14 > control 12 > deed 6; chips are pills.
- Shadows only on things that float above content (dock, sheets, toasts).

```
Game screen (phone)
┌──────────────────────────────┐
│ ‹  Room name     CODE  ⇄  🔔 │ app bar: back, room, code, devices,
│                              │ turn alerts (sticky, translucent)
├──────────────────────────────┤
│ ▓ Your turn            ⚀ ⚁  │ turn ticket: whose turn, dice,
│ ▓ $612       Since last +$40 │ your cash, stub with the money
│ ▓ Debt $300 │ Can borrow $90 │ since your last turn, KPI strip
│ [▭][▭][■][▭][▭]              │ neighbourhood ribbon: 5 squares
│ ┌ Vermont Ave · for sale ──┐ │ square card: the square landed on,
│ │ Rent $6 · Set $12 · …    │ │ rent ladder or a stamp (−$20)
│ [auction / debt warning]     │ warnings, pause, auction
│ [Build][Trade][Borrow][IPO]  │ move tools: only the open moves
│ Players  (you, then others)  │ one list, expand to details
│ Host controls (host only)    │ dashed, away from turn actions
├──────────────────────────────┤
│ [Auction] [Buy Vermont · $100]│ action dock (your turn only):
│                              │ Roll Dice, Buy/Auction, End Turn
├──────────────────────────────┤
│ Game Market Recent ev. Board │ tab bar
└──────────────────────────────┘
```

## Components

**Buttons** (`.btn` plus a variant). Height 48 by default, 54 in the dock, 44 minimum for `.btn-sm`.
Press state scales to 0.97; there are no hover-only affordances.
- `.btn-primary` / `.btn-success`: the one action the screen wants. At most one per view, plus the dock.
- `.btn-secondary`: tinted mint, for alternatives (Auction, Decline, Cancel).
- `.btn-warning`: gold tint, for actions that cost money or pause play (Pay $50, Pause Game).
- `.btn-danger`: outlined red, for destructive actions (End Game, Declare Bankruptcy).
- `.btn-ghost`: text-only, in app bars.
- `.btn-gold`, `.btn-on-dark`: only on forest backgrounds (landing hero, invite code).

**Action dock** (`.turn-dock`, rendered by `renderActionButtons`). Fixed above the tab bar on your turn,
holding only the moves the game needs next, each saying what it does and costs: `Roll Dice`; on an
unowned property `Auction` + `Buy Park Place · $350` (verb, object, price); then `End Turn` (or `Pay $X & End Turn`, `Declare Bankruptcy`).
In Jail, `Roll Doubles` above `Pay $50` + `Use Card`. Nothing disabled is shown, and there is no dock
off your turn or during an auction. Never put optional moves or host controls in the dock.

**Move tools** (`.move-tools` of `.move-tool`, `renderMoveTools`). One row of icon tools with a
one-word label: Build, Trade, Borrow, IPO, Corps (and Vote while a rule vote waits on you). Only the
moves you can take now appear; none is shown disabled. `.is-featured` (gold) marks Build when you own a
full set and anything waiting on you, with a `.move-tool-count` for how many.

**KPI strip** (`.ticket-kpis`, `renderTicketKpis`). Under the cash on the ticket: Debt, Can borrow and,
on your turn when loans or a debt are settled, After End Turn. Cells with nothing to say are left out.

**Neighbourhood ribbon** (`.hood`, `renderNeighborhood` in `turn-panel.js`). Five squares around the
token in play, each a small deed (street colour band, short name, price or owner, tokens). The square
in play has a brass ring. Tapping a square opens its details under the ribbon (rent ladder when for
sale) with `Full board ↗`. Hidden from 1024px, where the board is beside the rail.

**Title deed** (`renderSquareCardShell` + `renderRentLadder` + `renderDeedFacts`). The square card and
the Buy sheet share it: band, rent ladder, then chips for set progress, what it adds to borrowing (90%
of its price) and your cash after buying.

**Host panel** (`renderHostPanel`). Pause/Resume and End Game, host only, dashed outline at the bottom
of the game tab.

**App bar icons** (`.app-bar-icon`). 44px square tap targets in emerald with a 24px inline SVG and an
`aria-label` that names the action. The game app bar holds at most three: "Play on another device"
(`#move-device-btn`) and the turn alerts bell (`#turn-alerts-btn`), after the room code chip. The bell is
an outline when alerts are off and fills (`.is-on`) when they're on for this device, so state shows
without words. Below 360px wide the icons narrow to 36px and the code chip tightens so the room name
keeps its room. A fourth control goes in a sheet, not the bar.

**Turn alerts sheet** (`#turnAlertsModal`, rendered by `renderTurnAlerts` in `game.js`). A standard sheet
whose copy depends on the device (`TurnNotifications.status()`):
- Under the hint, `.turn-alerts-steps` lists what this device still needs, numbered (a mint circle;
  emerald with a tick once done), each a bold line with an optional footnote.
- iPhone Safari: `.modal-hint` says alerts need the game on the Home Screen; steps: add it, open it
  from the Home Screen, turn on alerts there and tap Allow. `.turn-alerts-note` (a quiet note
  surface) says it's a shortcut to the site, not an App Store app. Actions: Add to Home Screen
  (primary), Not now.
- Off: one step, Allow notifications (in the Home Screen app, a ticked "On your Home Screen" first).
  No step repeats the button under it. Actions: Turn on alerts (primary), Not now.
- On: Send a test alert, Turn off alerts, Done, all secondary: nothing urgent is left to do.
- Blocked in the Home Screen app: steps through iPhone Settings (Notifications, Mortgage Backed,
  Allow Notifications, come back to the bell). Blocked in a browser, or unsupported: one sentence on
  where to fix it, and Done.
Results of an action show in `.turn-alerts-status` (emerald, footnote) rather than a toast, because the
sheet is still open.

**Turn alerts offer** (`#turnAlertsPrompt`, `maybeShowTurnAlertsPrompt` in `device-alerts.js`). A mint
card at the top of the Game tab, once per device, for players whose alerts are off or who are on iPhone
Safari: a bold title ("Know when it's your turn"), one line ("Alerts when the app is running in the
background"), and Turn on alerts beside Not now. Turn on alerts opens the Turn alerts sheet, whose
steps say what this device needs (Home Screen first on iPhone Safari). Either button, or turning alerts on
from the bell, retires it for good on that device (`localStorage` `turn_alerts_prompt_done`). Never shown
in hotseat games, to a watching host, after the game ends, or where notifications are blocked.

**Add to Home Screen page** (`home-screen.html`). A plain page, not a sheet, because people leave Safari's
chrome to follow it: the real app icon at 72px, a `.page-title` ("Add to Home Screen" plus one sentence
saying what it is), then the steps as one `.group` list (`.home-screen-steps`): Tap Share, Tap Add to Home
Screen, Open Mortgage from your Home Screen, Turn on alerts. Each row leads with a 40px glyph tile showing
what to look for (Safari's Share and plus-square glyphs in Safari blue, our app icon, the emerald bell).
The order is a real sequence, so the list is an `<ol>`; the glyphs carry it, so there are no number
markers. A tertiary footnote says the address works once and expires in 10 minutes. Opened from the Home
Screen, the same page shows "Opening your game" while it signs in; if the code has expired it says
"Sign in again" in ordinary text with a primary button to the home page. That's a next step, not money at
risk, so it isn't red.

**Turn ticket** (`.turn-ticket`). The signature element: `--banknote`, the guilloché (`--guilloche`)
over the forest gradient, and the only place your cash and net worth appear. On your turn: your
avatar, "Your turn" / "In Jail" (with `.jail-tries`, three dots) / "Doubles!", and the dice. Before you
roll, a tear-off `.ticket-stub` shows "Since your last turn" as one line with the net, opening to one
line per payment when there were several. Off your turn a `.turn-strip` in the current player's colour
("Bob's turn" and their dice) sits above a compact note (`.is-compact`) with your cash; your cash is never
shown under another player's colour. At game over the ticket holds the standings (`.ticket-standings`),
from the state, so they survive a reload. Don't reuse the banknote elsewhere except the invite code,
the hotseat hand-off, the Board tab's turn strip, and the landing hero, which share its meaning: this is
the money moment.

**Square card** (`.square-card`, `renderSquareCard` in `square-card.js`). The square the current player
landed on this turn, as a title deed under the ticket: a band in its colour with the name and a short
kind line ("Railroad · for sale", "Bob's · 2 of 3 reds", "Yours · brown set") and the owner's avatar;
then the rent ladder (`.rent-ladder`, the rent that would apply lit) when it's for sale, or a rotated
`.square-stamp` with the money that moved for that landing from your side (−$20 red, +$8 green, grey for
a bystander). Tax squares get a plain card with the stamp; other squares none. No prose.

**Board tab** (`renderBoard` in `board.js`, `.board-view`). A real square board, GO bottom-right, play
clockwise, sized to fit: the screen's width on phones, the window's height on desktop (players and
recent events beside it). No scaling transforms: everything inside scales with `--u`, one edge
square's width. Rules that keep it readable:
- Text stays upright on every side. Desktop squares show name and price; phone squares drop the name.
- The set colour is only ever the band on the square's inner edge.
- Ownership is the owner tag (`.board-owner-tag`): initials, or a corporation's ticker, in the owner's
  player colour, replacing the price. It's squared off so it never reads as a round token.
- Buildings: a green house with the count (`.board-house`) or a red H (`.board-hotel`).
- Tokens sit in their own layer on the square's inner edge and step square by square after a roll.
- The centre holds a small banknote strip (whose turn, dice, Roll Dice when that's the only move,
  else "Go to turn"), then the square in focus (the mover's, or one you point at or tap) as one line,
  then the last card. Keep it to that. Nothing floats over it; the Game tab turns gold and reads "Your turn".

**Sheets** (`.modal > .modal-content`). Bottom sheets on phones with a grabber, centered dialogs at 720px
and up. Title in `.modal-header` (Besley), optional `.modal-hint`, actions in `.sheet-actions`, stacked
full width with the primary action first.

**Corporations sheet** (`#corporationModal`, `.corp-sheet`, rendered by `openCorporationModal` in
`corporations.js`). Two levels. The list has one `.corp-summary` card per corporation: ticker, policy
badge, share price, the viewer's role and stake, an ownership bar (`.corp-owners-bar`, one segment per
shareholder in their player colour) and a gold line for anything waiting on the viewer. Tapping a card
shows its detail: the ticker plate and three stat tiles (`.corp-stats`), then panels for Overview (called "Manage" for the
chairman), Owners, Properties and Debt. On phones the panels are tabs (a four-across `.segmented`);
from 720px the sheet widens to 920px, the tabs hide and every panel shows in two columns, so nothing
needs scrolling. The rent policy is a two-way toggle (`.policy-toggle`): the current policy is the
forest half, the other half is the switch when the viewer may use it. Actions inside the detail keep
the corporation and tab in view when the sheet re-renders.

**Grouped lists.** Rows sit in one `.group`-style surface separated by hairlines (players, log, deeds,
rooms, steps), not in separate cards. Cards are reserved for things that stand alone (auction, trade
offer, corporation).

**Players list** (`.seat-list`, `renderSeatList` in `property-display.js`). One grouped list: your row
first as "Your deeds" (your cash is on the ticket), then each player's avatar, name, deed swatches and
cash, with In Jail, Jail card or Bankrupt badges; the current player's row has a jade edge. A row with deeds opens to deed lines (`.deed-line`): a
6px band in the property's colour, the short name, houses, a gold `Set` badge or `n/3`, and the rent it
charges now.

**Property dots** (`propertyDot(id)`, `.property-dot`). Everywhere else a property is named in a list
(IPO and trade pickers, auction, corporation assets, loan details), a small square in its
board color goes before the name so groups are recognisable at a glance.

**Segmented control** (`.segmented` with `.segmented-option` buttons, `role="tablist"`/`"tab"`). Tabs
inside one page section, always one row: the Market's Trade, Send cash and Deals (open offers, then
past deals with their filter); the Debt sheet's Borrow, Active, Refinance and Autopay. The selected
option is forest with white text. A `.segmented-count` pill shows how many items wait in a pane.

**Chips** (`.chip-row` of `.chip-option`, `aria-pressed`). A sideways-scrolling row of filters or quick
values: Recent events filters, loan amount presets. **Term chips** (`.term-chips` of `.term-chip`,
`role="radio"`): the six loan terms, 5t to 30t, over a `.sr-only` select that keeps the value.

**Leverage gauge** (`.leverage-gauge`, `borrowingLimitHtml` in `debt-outlook.js`). "You can borrow up
to $X", a `<meter>` of what is borrowed against what the borrower owns (with the loan being typed), and
"34% of the $400 you own · Max 90%". Never "book value".

**Ticker plate** (`.corp-ticker-plate`, `renderCorporationStats`). A company's price as `1% = $1.40`
with a sparkline of the prices this tab has seen, its worth, then three tiles: Properties, Cash, Debt.
Share prices elsewhere read per 1,000 shares (`ShareDeals.perShare`: `$11.70/1k sh`), never `$0.0117`.

**Rules pill** (`#rules-btn`, `.rules-pill`). House rules live in a drawer (`#rulesModal`) opened from
the app bar pill, which shows the loan rate and a brass dot while a vote waits for you.

**Vote marks** (`.vote-mark` with `is-yes`, `is-no`, `is-wait`, `is-out`). One per player in a
unanimous vote (`.rule-voters`, the Rules drawer): a filled emerald ✓, a filled red ✕, an
empty dashed ring for not voted yet, and a grey ⊘ for a bankrupt player with no vote, whose row is
greyed and struck through. Each mark has an `aria-label`.

**Tab alerts** (`.nav-tab.is-turn`, `.nav-tab .tab-badge`). Alerts sit on the tab they lead to,
never floating over the page. On your turn, away from Game, the Game tab turns gold-bright with
forest-deep text and reads "Your turn". A rule vote waiting for you puts a brass dot on the Rules pill
until you open the drawer. Both are read out once through the `#tab-alerts` status line.

**Badges** (`.badge`, `.badge-gold`, `.badge-danger`, `.badge-info`). Pills in sentence
case.

**Dialogs** (`.modal` > `.modal-content`). `setupDialogs()` in `ui.js` gives every `.modal`
`role="dialog"`, `aria-modal="true"`, a name from its `.modal-header`, and a 44px close button
(`.modal-close`) that stays top-right while the sheet scrolls. Escape, the backdrop and the × all
"cancel" through the sheet's own `[data-close-modal]` / `[data-dialog-cancel]` button, so page logic
runs. `data-modal-static` marks a dialog that needs an answer (the rejoin prompt). The header and the
`.sheet-actions` row are sticky, so the title and the main button never scroll away. Focus moves in on
open and back on close.

**No browser popups.** Never call `alert()`, `confirm()` or `prompt()` (the guardrails spec greps for
them). Ask with `confirmDialog({ title, message, confirmLabel, danger })` (`#confirmDialog`) or
`promptDialog(...)`; say a refusal inside its sheet with `showSheetError(modal, message)`
(`.sheet-error[role="alert"]`); everything else is a toast. `submitGameAction` reports failures with
`reportActionError`: the open sheet, or a toast.

**Feedback.** `showToast(message, tone)` for transient confirmations (top of screen, under the status
bar). `.turn-warning.danger` for blocking problems inline; plain `.turn-warning` (gold) when money is owed but End Turn will cover it. `.error-message` under form fields.
`.empty-state` text tells people what to do next.

**Dice** (`renderDicePair`). CSS pips, not Unicode die glyphs, which render inconsistently on Android.

## Motion

- One orchestrated moment: the dice tumble when a new roll arrives (`.dice-pair.is-rolling`).
- Responsive motion only otherwise: sheets slide up, toasts drop in, buttons press.
- `prefers-reduced-motion` zeroes `--dur` and `--dur-fast`.
- No scroll-reveal, marquees, or looping animation.

## Writing

**Say less.** Players skim; every extra sentence makes the ones that matter harder to find. Start a
screen, card or sheet from a title and its buttons, then add a line only if a player would otherwise
be stuck or make a costly mistake.
- No description under a title that already says it ("Know when it's your turn" needs no "Turn on
  alerts so you know when it's your turn").
- Never state a fact twice on one screen. Cash, a square, a status or a price appears once; pick the
  place that matters and remove the others.
- Show state, don't narrate it: a tick, a filled icon, a badge, a number or a colour beats "Alerts are
  on for this device" or "You are in jail".
- If a label needs a sentence to explain it, change the label ("Buy $200", not "Action" plus a hint).
- No asides, definitions of jargon, tips or encouragement. Use the plain word instead of the jargon.
- Engine words never reach players. Say **company** (not LLC or corporation), **company cash** (not
  treasury), **shares for sale** (not treasury shares), **worth** (not NAV or book value), **fair
  value** for offers, **went bust** (not insolvent), **bankrupt** (not liquidation), **owe** (not
  claim), **chairman** (not controlling shareholder). Real plurals, never `share(s)`. Server refusals
  follow the same words (`backend/domain`): "It's Sam's turn.", "Not enough cash: you need $40 more.",
  "Finish the auction first.", and a broken ledger is "Something went wrong, so nothing changed."
- Errors say what happened, that nothing changed, and what to do: "Couldn't take the loan. Nothing
  changed."

- A step never repeats the button right under it ("Tap Turn on alerts below").
- Keep consequences people can't see elsewhere, in money terms: "Ending your turn pays $120 on loans".
- Review with a screenshot at 390px, not just the code: duplication shows up on screen.

- Plain verbs and the same name through a flow: "Create IPO" opens "Create IPO", "Buy Property" buys it.
- Money is always `formatMoney`: `$1,500`, cents only when they matter.
- The satirical voice (see the brand book) lives in marketing copy and empty states, never in a button
  or an error. Errors say what happened and what to do.
- Existing button labels that tests match on stay Title Case (`End Turn`, `Roll Dice`, `Roll Doubles`).
  New labels use sentence case.
- Name things the way the phone does. It's "Add to Home Screen", Apple's wording, never "install" or
  "download the app": the game isn't an App Store app, and people should know nothing is being installed.
  The feature is "turn alerts": "Turn on alerts", "Send a test alert", "Turn off alerts".

## Building new UI

1. Use existing classes before writing CSS. Add new component CSS to the matching section of
   `src/css/base.css` or `src/css/game.css`, using tokens only (no raw hex, no inline styles except data-driven colors such as
   `--property-color` or `--token-color`).
2. Turn actions go in `renderActionButtons()`; optional moves go in the move tools (`renderMoveTools()`); host-only controls go
   in `renderHostPanel()`. New dialogs are a `.modal` with a `.modal-header` and a `.sheet-actions` row
   whose cancel button has `data-close-modal` or `data-dialog-cancel`.
3. Check it at 320px, 375px, and 390px wide, and at 1280px. App bar controls are `.app-bar-icon`s with
   an inline SVG and an `aria-label` (plus the Rules pill); there's room for three icons after the room
   code, no more. `tests/e2e/mobile-layout.spec.js` guards against horizontal overflow and dock
   placement; `tests/e2e/ux-guardrails.spec.js` guards light-only, dialogs, overflow and jargon.
4. Bump the `?v=` cache key of every CSS and JS file you change, in every HTML page that loads it.
