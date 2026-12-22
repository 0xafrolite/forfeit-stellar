# Forfeit - beat yourself to a challenge

**Forfeit - beat yourself to a challenge. Win your challenge, get your money
back. Lose, and it goes to the other participants or the charity pool.**
Pick a challenge, put money in with friends, check in every day with proof,
a referee the creator picks approves or rejects it, and winners claim
their payout. Under the hood the pot sits in a Soroban escrow contract on
Stellar, so nobody holds the money and nobody can forget to pay out.

Built for **Stellar Hacks: Full Orbit** (DoraHacks, deadline 29 Dec 2026 20:00 UTC,
target submission 28 Dec). Standalone project.

> ⚠️ **No real money.** The web demo is simulated locally. The contract is
> proven live on Stellar testnet (valueless XLM), contract
> `CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ`, full loop
> settled 22 Dec 2026 (see `DEPLOYMENT.md`). No mainnet until it is fully
> functional and reviewed.

## Status / handoff

_Last updated: 22 Dec 2026, scale round: no participant cap, pull claims, pagination (build day 1). This section is
the living handoff, update it at every milestone so anyone (human or agent) can
continue cold. Repo: https://github.com/Okiki3/forfeit-stellar_

### Done
- [x] Compact challenge cards (22 Dec founder feedback): live, demo and
  landing preview cards cut from about 340px to about 130px on mobile.
  One badge row, clamped title, one meta line, one inline stats row.
  Referee and exact dates moved to detail pages. Compact list heading,
  tabs and sort/search controls.
- [x] Product spec + architecture: [`FORFEIT_OVERVIEW_ARCHITECTURE.md`](./FORFEIT_OVERVIEW_ARCHITECTURE.md)
- [x] Demo participant renamed to Afrolite; founder real name removed from repo and site
- [x] Toolchain: rustc 1.100.1 + stellar CLI 30.1.0 (`~/.cargo/bin`), soroban-sdk 30.1.0
- [x] Soroban escrow contract (`contracts/forfeit/`), **34/34 unit tests pass**
  (`cargo test`, verified 22 Dec), WASM built via `stellar contract build`
  (32,159 bytes, sha256 `e74160bd...6694`)
- [x] Live demo script (`scripts/demo.mjs`): friendbot-fund, deploy, create,
  4 join/stake, check-ins, referee confirms, 1 flakes, mark_failed, settle,
  balance verification, prints every tx hash. `NETWORK=testnet|futurenet`.
- [x] Railway project `forfeit-stellar` + `web` service (root directory `/web`),
  connected to this GitHub repo, **auto-deploy on push**:
  https://web-production-7b601819.up.railway.app
- [x] GitHub repo live: https://github.com/Okiki3/forfeit-stellar
  (first snapshot push `c8221f85`, 22 Dec)
- [x] **Full loop proven live on testnet** (22 Dec): current contract
  `CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ` (scale
  deploy, E2E scenarios in `scripts/e2e-results.json`). Earlier
  testnet deploys proved the 4 x 20 XLM loop and are recorded as history
  in `DEPLOYMENT.md`. Testnet rent makes WASM uploads quote far above the
  inner fee cap; CAP-66 fee-bump transactions pay the resource fee, built
  into the scripts. Web app wiring point: `web/lib/onchain.ts`.
- [x] **Full loop proven live on futurenet** (22 Dec, earlier same day): contract
  `CDZXXNBLL7JN7VBIBYTRFXQNTO7Q44XIEVYNCZXFGC6X4U5HCNSSUSQK`, 4 stake 20 XLM,
  check-ins + referee confirms, 1 flakes, settle pays 3 finishers, dust to
  charity, contract emptied. Tx hashes in `DEPLOYMENT.md` /
  `scripts/deployment-futurenet.json`.

- [x] Next.js web app (`web/`): landing, create challenge, challenge page
  (pot, streak grid, join, check-in with in-browser SHA-256 proof hash,
  referee confirm/reject panel, settlement breakdown), seeded demo mode
  clearly labelled simulated, Freighter connect attempt. `npm run build`
  passes (Next.js 16.5.3); live on Railway (above), routes `/`, `/create`,
  `/challenge/[id]` verified HTTP 200.
- [x] Polish pass (22 Dec, founder feedback): clean light redesign (one
  primary green, warm neutrals, amber used sparingly), mobile-first layout
  with 48px tap targets and sticky streak-grid names, guided 2-minute judge
  tour on the demo challenge (`?tour=1`), on-chain proof section linking the
  futurenet contract and key transactions, reputation board at `/profile`,
  avatars and streak flames, share/invite link button, challenge presets and
  realistic placeholders (for example "50 push ups daily"), SEO/social meta,
  favicon, accessibility basics (skip link, focus states, reduced motion).
  All copy audited for accuracy: futurenet proof is labelled futurenet,
  testnet is never claimed live until it is.

- [x] Founder corrections round 2 (22 Dec): plain user copy everywhere
  (founder tagline above), all hackathon/internal/dev language removed from
  the user-facing site, demo top banner removed, clean professional footer,
  full design system with type, spacing, color, radius and component tokens
  documented in [`web/DESIGN.md`](./web/DESIGN.md) and applied on every page.
- [x] Founder corrections round 3 (22 Dec): proper navbar (logo left, nav
  and wallet grouped right on desktop; hamburger menu on mobile, no
  spread-out links), compact players and streaks grid that fits a phone
  (32px day cells, D1 to D7 labels, compact legend), and the charity pool
  policy below. Contract redeployed to testnet with the charity wallet
  fixed at contract level by the owner; full loop settled again (see
  `DEPLOYMENT.md`). Joining closes when the challenge starts, in the
  contract and in the web UI; the create form sets a future start date.

- [x] Founder feature round 5 (22 Dec): challenges list page at
  `/challenges` with Active, Upcoming and Ended tabs with counts, cards
  showing pot, stake, players, referee, status and plain timing
  ("Starts in 6 days", "Starts in 5 hours", "Started 2 days ago, ends
  in 5 days", "Ended 3 days ago") plus exact date and time. Seeded demo
  challenges cover all three states (2 active, 2 upcoming, 2 ended) and
  user-created challenges appear in the right group. Create form now
  takes a start date and time (default tomorrow 6:00am local) with a
  live countdown interpretation, so challenges can be created ahead of
  time. Upcoming challenges show joining open with a countdown and
  cannot check in before they start. Nav and landing link to the list.

- [x] Live challenge discovery (22 Dec): the Challenges page lists
  live testnet challenges from the contract, not only the demo.
  `/api/challenges` reads `challenge_count` and `get_challenge` for
  the newest 200 challenges server side (`web/lib/discovery.ts`),
  cached 30 seconds, with search, status tabs with counts, and
  pagination at 10 per page. Sorts: Latest (newest challenge number
  first, the default, so a just-created challenge sits at the top),
  Trending (players in, proof waiting for the referee, pot size,
  small recency lift; ended challenges are down-weighted), and
  Ending soon. A challenge created in the browser is also saved
  locally and merged into the list straight away, deduped by number
  once the chain list catches up. Cards show Live badge and number,
  pot, stake, players, referee wallet, status and plain timing, and
  open `/live/<id>`.

- [x] Wallet connect modal (22 Dec): Connect wallet opens a proper
  modal on desktop (centered) and mobile (bottom sheet), listing
  Stellar wallets only (Freighter, Albedo, xBull, LOBSTR, Hana) with
  plain copy: "Forfeit runs on Stellar testnet. Pick a Stellar wallet."
  Freighter connects through its extension approval and checks the
  wallet is on testnet; Albedo approves in its popup; app wallets open
  the wallet app or install page, then the user confirms their address.
  Connected state shows a shortened address with copy, explorer
  (testnet) and disconnect menu, persisted in local storage. No fake
  connection states, and EVM wallets are not offered because they
  cannot sign Stellar transactions. Note: Stellar Wallets Kit was
  evaluated first, but its package install was blocked by an
  execution-risk check in this environment, so the modal is a custom
  design-system implementation in `web/components/WalletButton.tsx`.
  Live staking transactions from the connected wallet are still the
  next step.

- [x] Security hardening round (22 Dec): full contract and web audit in
  [`SECURITY.md`](./SECURITY.md). Asset fixed by owner in constructor,
  referee-review grace so pending proof cannot be failed by a race, TTL
  covers challenge life, safety caps (90 days, start within
  30 days), `leave()` refund before start, 29/29 contract tests at that round. Official
  Stellar Wallets Kit modal on desktop and mobile. Live staking wired:
  create, join, leave, check-in, referee review, mark failed, settle and
  cancel against the testnet contract from the connected wallet, demo
  kept separate and labelled. E2E proof on testnet: 62 assertions, split,
  charity, nobody-finishes, cancel and leave endings exact to the stroop,
  attack transactions failed on-chain (`scripts/e2e-results.json`).

- [x] Mobile wallet connect fix (22 Dec, founder bug report): tapping
  Hana, LOBSTR or Freighter in the kit modal on Android Chrome
  redirected to wallet websites. Root cause, verified in kit 2.8.0
  module source: those modules only detect an injected provider
  (browser extension or wallet in-app browser), so on a phone
  browser they are unavailable and the modal showed install links.
  Fix: kit hides unsupported wallets on mobile
  (`hideUnsupportedWallets`), the header Connect button first shows
  a plain sheet separating wallet apps from in-browser wallets
  (Albedo, xBull), and the official kit WalletConnect module is
  wired for Hana, LOBSTR and Freighter apps. Update 22 Dec 17:16
  GMT: founder provided the Reown project ID and
  `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` is now set in Railway web
  variables (value lives only in Railway, `.env.example` stays a
  placeholder) and the web service was redeployed from GitHub main;
  live bundle verified carrying the enabled WalletConnect path and
  CSP allows the WalletConnect relay hosts. Tapping Connect on a
  phone should now open the wallet app for approval; founder phone
  click-through with Hana is the remaining check. Hana in-app
  browser path remains as fallback. No tap sends users to a
  wallet marketing website. Kit 2.8.0 is the latest stable release
  (v3 is beta), checked 22 Dec. Sources:
  https://www.stellarwalletskit.dev/wallets/wallet-connect.html and
  https://www.stellarwalletskit.dev/wallets/supported-wallets-v3.html

- [x] Referee identity clarity (22 Dec, founder question): demo referee
  name is now labelled everywhere as a demo label only, with plain copy
  that it proves nobody's identity and anyone using that browser can
  test the referee buttons; the demo create form no longer asks for a
  referee wallet address. Live create explains the referee is a wallet
  address set at creation, only that wallet can confirm or reject
  proof, and the referee claims the role by opening the challenge link
  and connecting that exact wallet. Live challenge page shows referee
  controls only when the connected wallet matches the referee address,
  otherwise it states which wallet to connect, and a "Copy referee
  invite" button shares ready-made instructions with the link.
  Role based UI: live referee accept/decline controls render only when
  the connected wallet equals the referee address; participants and
  viewers see proof status and the referee address, no buttons. Demo
  defaults to Participant view with referee actions hidden, plus a
  clearly labelled "Demo view: Participant / Referee" toggle to test
  the referee flow intentionally. Creator cancel is creator wallet
  only in live mode; mark failed and payout are permissionless and
  labelled as anyone-can-trigger, not referee actions.
  (Hana and LOBSTR listed as browser extension injection,
  WalletConnect needs your own project ID),
  https://support.hanawallet.io/en/articles/9909964-what-is-hana-wallet
  (Hana mobile browser for dApp access).

- [x] Scale round (22 Dec, founder decision): participant cap removed
  entirely, viral challenges can take unlimited joins. Contract redesigned
  so settle and cancel are O(1) in participant count: running finisher
  counters, settle finalizes claim amount and sends charity amount in one
  bounded step, finishers pull payouts with `claim()`, cancelled
  challenges refund by individual claim, double claim rejected.
  Participants are per-address storage entries with index entries for
  `get_participants_page` reads (page size capped at 100 per read, that
  is a read limit, not a participant cap). 34/34 contract tests pass,
  including a 220-participant simulation. Testnet E2E: 170 assertions,
  60 participants joined one challenge past the old cap, 40 finishers
  claimed exact shares, contract ended at 0. Web participant lists,
  streak grid and referee queue paginate 10 per page with search by
  name or wallet address. Known contention: many joins landing at the
  same moment can fail footprint checks and need a retry, because
  participant indexes are assigned from the shared count. No stake moves
  on a failed join.
- [x] Referee exploit open problem (22 Dec, founder decision): single
  creator-chosen referee stays for now, no three referees, no referee
  bond, creator can participate, referee cannot join. Open risk is
  documented in `SECURITY.md`: a creator could use an alt wallet as
  referee, decline honest proof and take the pot in split mode.
  Candidate directions charity-only public forfeits and a dispute
  refund window are recorded there as undecided. Think hard before
  mainnet.

- [x] Connect wallet rebuilt (22 Dec 18:51 GMT, founder escalation):
  tapping "Open wallet app" gave a red "Connection was cancelled"
  toast and no wallet picker ever appeared. Root cause, with
  evidence: the kit WalletConnect module delegates its picker to
  Reown AppKit (configured inside the kit for EVM mainnet), and
  AppKit fetches its wallet list from api.web3modal.org, which
  returns 403 Forbidden for this site origin because the Reown
  project domain allowlist is empty (verified by curl with the
  site Origin header; allowedOrigins is []). The picker therefore
  never rendered, and our error mapping masked the failure as
  "cancelled". Fix: AppKit removed from the flow entirely. One
  clean wallet list modal owned by the app: wallet rows with real
  icons, subtitle "Stellar testnet. Test money, no real value."
  Mobile rows: Freighter, LOBSTR, Scopuly wallet apps through
  WalletConnect SignClient directly (@walletconnect/sign-client
  2.23.0 pinned) with registry deep links
  (freighterwallet://wc?uri=..., lobstr://wc?uri=...,
  scopuly://wc?uri=...), then Albedo and xBull in browser. Hana
  has no WalletConnect registry entry, so no app deep link exists;
  inside the Hana in-app browser Hana is a normal row, outside it
  one footer line offers copy-link for the Hana browser. Desktop
  rows: Freighter, Albedo, xBull, Hana, LOBSTR extensions through
  official kit modules directly (setWallet + getAddress, kit auth
  modal unused, not-installed rows marked), plus WalletConnect QR
  scan. Signing: kit modules for browser wallets, SignClient
  stellar_signXDR on stellar:testnet for wallet apps, session
  restored and validated on reload, disconnect ends the session.
  Errors are specific (declined, expired, not installed, wrong
  network, origin_not_allowed with dashboard steps), never a fake
  cancelled. Founder dashboard action still recommended: add
  https://web-production-7b601819.up.railway.app under Configure
  Domains at dashboard.reown.com so Reown APIs accept the origin.
  Sources: kit 2.8.0 wallet-connect module source in node_modules,
  WalletConnect explorer registry
  (explorer-api.walletconnect.com/v3/wallets, stellar chains),
  https://github.com/stellar/freighter-mobile/blob/HEAD/docs/walletconnect-rpc-methods.md
  Founder phone click-through remains the final check.

- [x] Wallet app testnet preflight (22 Dec 19:21 GMT founder phone
  test): tapping LOBSTR opened the app, which showed "This service
  did not request a Stellar WalletConnect connection." Diagnosis:
  our SignClient proposal was correct in shape (requiredNamespaces
  stellar, methods stellar_signXDR, chains stellar:testnet) except
  events listed accountsChanged where the kit module sends an empty
  list; now aligned with kit 2.8.0 module source. The real cause
  is wallet network mode: Freighter mobile docs list
  stellar:pubnet and stellar:testnet as supported chains, and
  Stellar developer docs state Varial Mobile only connects on the
  network it is set to, so include stellar:testnet and set the app
  to Testnet. LOBSTR likewise needs testnet turned on in the app;
  in mainnet mode it rejects a testnet-only proposal with that
  toast. Fix: tapping a wallet app row now shows a short preflight,
  set the app to Testnet in Settings then Network, Continue opens
  the app, Back returns to the list where Albedo and xBull work on
  testnet with no setup. Waiting view explains the toast. Wallet
  matrix: mobile Albedo and xBull browser rows work on testnet;
  Hana works inside its in-app browser; Freighter, LOBSTR and
  Scopuly apps work only with the app set to Testnet; desktop
  Freighter, Albedo, xBull, Hana and LOBSTR signer extensions work
  when installed and set to Testnet; desktop QR needs the phone
  app set to Testnet before scanning. Sources:
  https://github.com/stellar/freighter-mobile/blob/HEAD/docs/walletconnect-rpc-methods.md
  https://developers.stellar.org/docs/build/agentic-payments/x402
  https://developers.stellar.org/docs/build/guides/freighter/connect-testnet

- [x] Web wallets only (22 Dec 19:30 GMT, founder decision): founder
  tested iPad and the wallet app rows redirected to app stores when
  the app was not installed, with poor device detection. Mobile app
  deep links, WalletConnect app flow, QR row, testnet preflight and
  store redirects are removed entirely. One clean web wallet modal
  serves phone, tablet and desktop: Albedo and xBull approve in a
  secure wallet window with no app install, Freighter extension row
  marked Not installed when absent, Hana only inside its in-app
  browser, LOBSTR signer only when its extension is present. The app
  never asks for a seed phrase; approval and signing happen in the
  wallet own window, testnet pinned, wrong network plain error.
  Direct WalletConnect and qrcode dependencies removed, CSP relay
  hosts trimmed, Albedo and xBull frames kept.
- [x] Wallet error fix (22 Dec 20:05 GMT, founder bug): connect
  error showed "could not connect: [object Object]". Root cause:
  Stellar Wallets Kit modules throw plain objects
  { code, message, ext } (kit parseError), and Albedo rejects with
  { message, code } where code -4 means dialog closed or rejected;
  String(err) on those prints [object Object]. Fix in
  `web/lib/wallet.ts`: describeWalletError extracts message, code
  and nested error fields for connect and signing, full error goes
  to console, user copy is plain per failure type (closed before
  approval, not installed, technical failure with code). Kit chunk
  preloads when the modal opens so the Albedo/xBull approval popup
  stays tied to the tap on mobile browsers, connect wait is
  bounded at 90 seconds with popup-blocked guidance instead of a
  hang, modal shows a connecting state with popup guidance.
  Sources: kit 2.8.0 module source in node_modules
  (albedo.module.js, xbull.module.js, sdk/utils.js parseError),
  @albedo-link/intent transport and intent-errors (code -4).
  Systemic root cause found same evening: connect called
  kit.getAddress(), which in kit 2.8.0 only returns the cached
  activeAddress and throws { code: -1, message: "No wallet has
  been connected." } before any connection, so every row failed
  instantly and no approval window ever opened. Correct call is
  kit.fetchAddress(), which asks the selected module and opens
  the approval window. Fixed in connectRow, verified against
  kit sdk/kit.js source. Modal flicker fixed same evening:
  extension availability detection (Freighter waits out a 2
  second timeout when absent) now runs once on page load and
  Connect pointer-down and is cached, so the modal opens with
  the final list. If detection is still running it shows
  skeleton rows at row height, never an optimistic list where
  LOBSTR vanishes and Freighter greys out seconds later.

- [x] Live proof viewing (22 Dec): referee sees square media preview,
  tap opens full photo or plays video, Approve/Reject below. Photo
  max 5MB, video max 20MB, magic-byte validation, wallet-signature
  access control, 24 hour post-end deletion.

### In progress
- [ ] Founder real-wallet click-through on iPad, Android and desktop (web wallets: Albedo or xBull, no app install)
- [ ] Demo video (script in the submission pack)

### Blockers
- None for testnet deployment. Testnet rent pricing still quotes thousands of
  XLM for a WASM upload (3,975.99 XLM on 22 Dec, about 9.3x the 429.5 XLM
  uint32 inner fee cap), but CAP-66 fee-bump transactions pay resource fees
  above that cap, and `scripts/demo.mjs` now wraps automatically. Details and
  evidence in `DEPLOYMENT.md`. No mainnet without founder approval.

### Next after MVP
1. Demo video + DoraHacks submission (target 28 Dec 2026)
2. USDC stakes, passkey onboarding, group-vote/AI verification (roadmap in the spec)
3. Legal review + audit before any mainnet/real-money launch

### Key decisions (do not re-litigate)
- Name stays **Forfeit** (founder decision, 22 Dec 2026).
- **Creator-chosen referee**: the creator picks a trusted friend as referee; the referee
  is disclosed before anyone stakes, can only confirm/reject check-ins, and can never
  touch funds. Founder accepts the alt-account risk ("anyone who cheats is only doing
  themselves"). No group voting in MVP.
- Testnet first; mainnet only later, if fully functional and founder-approved.
- No Afrolite Hub integration, standalone hackathon entry.
- **No em dashes anywhere in this project** (founder rule, 22 Dec 2026):
  frontend, backend, docs and comments. Use a comma, colon, period or simple
  hyphen instead.
- Clean UI rule: restrained palette (one primary, neutrals, one accent used
  sparingly), generous whitespace, big tap targets, realistic placeholders,
  exact honest copy about what is live where. Mobile navigation uses a
  hamburger menu.
- **Charity pool policy** (founder decision, 22 Dec 2026): the charity pool
  is the project's own public wallet, set only by the owner. Participants,
  challenge creators and referees cannot choose the charity wallet; there
  is no charity parameter in `create_challenge`. The wallet is fixed in
  the contract constructor at deploy and can only be rotated by the owner
  via `set_charity_wallet`, which emits a `CharityWalletSet` event so every
  change is tracked on-chain. The wallet address is written publicly in
  the website footer and on the On-chain proof section so everyone can
  see what was done with the money.
  - Current testnet charity pool wallet: `GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M`
    https://stellar.expert/explorer/testnet/account/GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M
    (dedicated testnet wallet generated for the demo; the founder can
    replace it with his own wallet at any time, see owner instructions
    below.)
  - Current testnet contract owner: `GCHSHBCPJ3BBHJDF762YB4GXPK6FMTFVNLQGJDEX552YLORBLCS6EP7J`
- **Late joining stays closed** (founder decision, 22 Dec 2026): if a
  challenge has started, no one can join. The contract rejects joins at
  or after `start_time` (covered by the `late_join_rejected` test) and
  the web UI says plainly: "Joining closes when the challenge starts."
- **Live proof storage** (built 22 Dec): live proof photos (max 5MB)
  and videos (max 20MB) upload to a Railway volume mounted at /data
  on the web service (PROOF_STORAGE_DIR=/data/proofs). Only the
  SHA-256 fingerprint goes on-chain. A file is accepted only when
  its fingerprint matches the check-in that wallet submitted
  on-chain, and only the referee, creator or a challenge
  participant, proven by a wallet signature, can fetch it. Files
  delete 24 hours after the challenge ends (cleanup runs on proof
  requests). Demo proof stays in the browser session only. Still
  photos are normalized to a resized JPEG in the browser before
  the fingerprint is taken, and viewing serves a server-made
  resized JPEG display copy, so large or EXIF-rotated phone
  photos do not show as broken previews. The referee queue is a
  compact 80px-thumbnail list, 10 per page with search, and only
  the visible page previews are fetched.

## How it works

1. **Create**, organiser sets goal, stake, start date, duration, check-ins
   required, referee, settlement mode (split / charity). Joining closes
   when the challenge starts. There is no charity choice: charity payouts
   always go to the project charity pool wallet set by the owner.
2. **Stake**, each participant locks the stake in the Soroban escrow before start.
   Example: 4 friends × 20 XLM = 80 XLM pot.
3. **Check in**, each period, submit proof. Only the proof hash goes on-chain;
   the photo stays off-chain.
4. **Confirm**, the referee confirms or rejects each check-in on-chain.
5. **Fail**, miss so many periods that the required check-ins become unreachable
   and anyone can mark you failed. Your stake stays in the pot.
6. **Settle and claim**, after the end, anyone finalizes settlement, then each finisher claims their payout:
   - *Split mode:* finishers split the whole pot (80 ÷ 3 finishers ≈ 26.67 XLM each,
     integer dust to charity).
   - *Charity mode:* finishers get their stake back; forfeits go to the
     project charity pool wallet.
   - *Nobody finishes:* whole pot to the charity pool. The contract never
     keeps funds; there is no withdrawal or upgrade path. The only owner
     power is setting the public charity pool wallet.

## Architecture

```
web/                  Next.js + TypeScript app (demo mode + wallet connect)
contracts/forfeit/    Soroban escrow contract (Rust) + unit tests
scripts/              Testnet deploy + live demo (Node, @stellar/stellar-sdk)
Makefile              make test / make demo / make web
```

- **Contract is the source of truth for money.** The web app/backend can never move
  funds; it only renders state and submits signed transactions.
- **Demo mode** in the web app is a clearly-labelled local simulation so judges can
  run the full loop without wallet setup. It never fakes tx hashes. The live loop
  runs against the testnet contract (see `DEPLOYMENT.md`).

## Run it

### Contract tests
```bash
# needs Rust (rustup), see https://rustup.rs
make test            # cd contracts/forfeit && cargo test
```

### Web app
```bash
make web             # cd web && npm install && npm run dev
# or production build:
make web-build
```

### Live testnet demo (deploy + full loop, prints tx hashes)
```bash
make demo            # funds throwaway testnet accounts via Friendbot,
                     # deploys the contract, 4 join, check-ins, 1 fails, settle
```
Demo keys are generated locally into `scripts/.demo-keys.json` (gitignored,
testnet-only, valueless).

## Deployment

- **Stellar testnet contract:** `CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ` (live 22 Dec 2026, full loop settled, see `DEPLOYMENT.md`)
- **Charity pool wallet (testnet):** `GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M`
  https://stellar.expert/explorer/testnet/account/GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M
- **Contract owner (testnet):** `GCHSHBCPJ3BBHJDF762YB4GXPK6FMTFVNLQGJDEX552YLORBLCS6EP7J`

### Owner: set your own wallet as the charity pool

Only the owner key can do this. The change emits a `CharityWalletSet`
event on-chain, then update `CHARITY_WALLET` in `web/lib/onchain.ts` and
push so the footer shows the new wallet:

```bash
stellar contract invoke --id CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ \
  --source-account <owner-key> --network testnet \
  -- set_charity_wallet --new_wallet <YOUR_WALLET_ADDRESS>
```

Verify any time with `get_charity_wallet` and `get_owner` read calls on
the contract.
- **Web app (Railway):** https://web-production-7b601819.up.railway.app (auto-deploys from `main`, root `/web`)

## What's mocked / honest limitations

- **Testnet only**, stakes are valueless test XLM; production would use USDC on
  Stellar so stake value is stable.
- **Referee trust model**, the referee cannot steal funds, but a dishonest referee
  (or a creator using an alt account as referee) could confirm fake proof. The
  referee is disclosed before joining; only stake with groups you trust.
  Group-vote verification is roadmap, not MVP.
- **No AI photo verification**, proof photos are checked by the referee; only the
  hash is on-chain.
- **Demo mode is simulated locally** and labelled as such in the UI.
- Real-money launch would need gambling/commitment-contract legal review,
  jurisdiction gating, and a contract audit. None of that is claimed here.

## License

MIT (hackathon open-source submission).

## Proof legitimacy (22 Dec 2026)

- Daily code: each live check-in period has a code like FORFEIT-4821,
  derived server side with HMAC and only shown to the challenge group
  for the current period. Show it on paper or a screen in the proof.
- Auto-checks on upload: OCR reads the code from photo or video frames
  (tesseract.js, advisory only, never auto-rejects), on-time window,
  duplicate file across players or days. Badges show in the group feed
  and referee queue: Code found, Code not found, Code unsure, On time,
  Duplicate warning. Handwritten codes read worse than printed text.
- Group proof feed: everyone in the challenge sees everyone proof,
  paginated 10 at a time with search, tap to view or play. Proof
  deletes 24 hours after the challenge ends.
- Flagging: any participant can flag proof once with a reason. Threshold
  is 1 flag for 2 or fewer players, else min(10, max(2, 10 percent of
  players)). At threshold an accepted check-in reopens on-chain as
  Disputed, settlement waits, and the referee must uphold or overturn.
  Overturn rejects it and the player can resubmit in the same period.
  Uphold is final for that proof.
- Proof type: creator picks photo, video, or either at creation.
  Physical challenges should use video. Photo max 5MB, video max 20MB.
- Contract tests 42/42. Proof check tests 39/39. Testnet E2E all
  scenarios pass including dispute reopen and uphold.

- Public list cleanup (22 Dec 2026, founder screenshots): scripted
  test challenges titled "E2E ..." no longer show on the Challenges
  page or in `/api/challenges` Latest/Trending. The discovery filter
  hides any title starting with the word E2E and reports
  `hiddenTestCount`; normal user titles are never hidden. Realistic
  seed challenges were created on the current contract with
  `node scripts/seed-live.mjs`: #7 "50 push ups daily" (5 XLM, starts
  22 Dec 23:40 UTC, 7 days, split), #8 "Wake up at 6am for 7 days"
  (10 XLM, starts 23 Dec 21:40 UTC, 7 days, split), #9 "Post one
  video daily" (5 XLM, starts 25 Dec 21:40 UTC, 5 days, charity).
  Creator plus two players joined each, so pots and player counts
  are real testnet stakes. The contract stores a title only; the
  one-line descriptions live in `scripts/seed-live.mjs`. Future E2E
  runs deploy a fresh contract: never point the site at it without
  the E2E filter and a fresh seed, or the public list fills with
  spam test names again.
- Old links after a contract upgrade open read-only as an archived
  challenge (previous contract read, never written). Challenge
  numbers restart per contract, so an old link can also ask for the
  archive explicitly: `/live/8?contract=previous`.
- Page HTML is served no-store so a phone never loads a cached page
  pointing at code chunks from an old build. A plain error boundary
  with reload covers any remaining render crash, and logs the error
  message, digest and stack to the console, never silently.
- Live challenge page crash, fixed 22 Dec 2026: the auto-load proof
  `useEffect` sat after the loading, archived and not-found early
  returns in `web/components/LiveChallenge.tsx`, so the hook count
  changed once data arrived and React threw on every live challenge
  page. All hooks and role/period derivation now sit above every
  early return. Rule for future rounds: never add a hook below a
  conditional return in this component. Verified by rendering
  /live/7, /live/8 and /live/9 with real testnet data in a headless
  DOM after the fix.
