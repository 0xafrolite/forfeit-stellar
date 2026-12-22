# Forfeit - beat yourself to a challenge

**Forfeit - beat yourself to a challenge. Win your challenge, get your money
back. Lose, and it goes to the other participants or the charity pool.**
Pick a challenge, put money in with friends, check in every day with proof,
a referee the creator picks approves or rejects it, and winners get paid
automatically. Under the hood the pot sits in a Soroban escrow contract on
Stellar, so nobody holds the money and nobody can forget to pay out.

Built for **Stellar Hacks: Full Orbit** (DoraHacks, deadline 29 Dec 2026 20:00 UTC,
target submission 28 Dec). Standalone project.

> ⚠️ **No real money.** The web demo is simulated locally. The contract is
> proven live on Stellar testnet (valueless XLM), contract
> `CB4WS4TDM23GQQHXRWM3N4IMARU3H3H2SYL2WSZJ3SEI4T5IRMYZ442J`, full loop
> settled 22 Dec 2026 (see `DEPLOYMENT.md`). No mainnet until it is fully
> functional and reviewed.

## Status / handoff

_Last updated: 22 Dec 2026, founder corrections round 2 (build day 1). This section is
the living handoff, update it at every milestone so anyone (human or agent) can
continue cold. Repo: https://github.com/Okiki3/forfeit-stellar_

### Done
- [x] Product spec + architecture: [`FORFEIT_OVERVIEW_ARCHITECTURE.md`](./FORFEIT_OVERVIEW_ARCHITECTURE.md)
- [x] Toolchain: rustc 1.100.1 + stellar CLI 30.1.0 (`~/.cargo/bin`), soroban-sdk 30.1.0
- [x] Soroban escrow contract (`contracts/forfeit/`), **16/16 unit tests pass**
  (`cargo test`, verified 22 Dec), WASM built via `stellar contract build`
  (18,259 bytes, sha256 `7fa8120b…d3ad99`)
- [x] Live demo script (`scripts/demo.mjs`): friendbot-fund, deploy, create,
  4 join/stake, check-ins, referee confirms, 1 flakes, mark_failed, settle,
  balance verification, prints every tx hash. `NETWORK=testnet|futurenet`.
- [x] Railway project `forfeit-stellar` + `web` service (root directory `/web`),
  connected to this GitHub repo, **auto-deploy on push**:
  https://web-production-7b601819.up.railway.app
- [x] GitHub repo live: https://github.com/Okiki3/forfeit-stellar
  (first snapshot push `c8221f85`, 22 Dec)
- [x] **Full loop proven live on testnet** (22 Dec): contract
  `CB4WS4TDM23GQQHXRWM3N4IMARU3H3H2SYL2WSZJ3SEI4T5IRMYZ442J`, 4 stake 20 XLM,
  check-ins + referee confirms, 1 flakes, settle pays 3 finishers, dust to
  charity, contract emptied. The WASM upload quoted 3,975.99 XLM resource fee
  (testnet rent, about 9.3x the 429.5 XLM uint32 inner fee cap) and landed
  via a CAP-66 fee-bump transaction, now built into `scripts/demo.mjs`.
  Tx hashes in `DEPLOYMENT.md` / `scripts/deployment.json`. Web app wiring
  point for the contract ID: `web/lib/onchain.ts`.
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

### In progress
- [ ] Live wallet staking in the web app against the testnet contract
  (proof section already wired to the testnet contract ID in
  `web/lib/onchain.ts`; the playable challenge flow is still the free demo)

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
  exact honest copy about what is live where.

## How it works

1. **Create**, organiser sets goal, stake, duration, check-ins required, referee,
   settlement mode (split / charity), charity address.
2. **Stake**, each participant locks the stake in the Soroban escrow before start.
   Example: 4 friends × 20 XLM = 80 XLM pot.
3. **Check in**, each period, submit proof. Only the proof hash goes on-chain;
   the photo stays off-chain.
4. **Confirm**, the referee confirms or rejects each check-in on-chain.
5. **Fail**, miss so many periods that the required check-ins become unreachable
   and anyone can mark you failed. Your stake stays in the pot.
6. **Settle**, after the end, anyone triggers settlement:
   - *Split mode:* finishers split the whole pot (80 ÷ 3 finishers ≈ 26.67 XLM each,
     integer dust to charity).
   - *Charity mode:* finishers get their stake back; forfeits go to charity.
   - *Nobody finishes:* whole pot to charity. The contract never keeps funds;
     there is no admin withdrawal or upgrade path.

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

- **Stellar testnet contract:** `CB4WS4TDM23GQQHXRWM3N4IMARU3H3H2SYL2WSZJ3SEI4T5IRMYZ442J` (live 22 Dec 2026, full loop settled, see `DEPLOYMENT.md`)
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
