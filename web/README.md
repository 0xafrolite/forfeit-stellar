# Forfeit — web frontend

Next.js (App Router, TypeScript) frontend for Forfeit, the social
accountability staking MVP for Stellar Hacks: Full Orbit.
Demo-mode-first: all state is simulated locally (React state +
`localStorage`), no real funds move, and no transaction hashes or
contract IDs are shown until the live Stellar testnet deploy provides
real ones.

## Run

```bash
npm install
npm run dev     # http://localhost:3000
npm run build   # production build
npm start       # serve the production build
```

## Routes

- `/` — landing: pitch, how it works, settlement modes, why Stellar,
  seeded demo challenge card, your saved challenges.
- `/create` — create a challenge (title, goal, stake XLM, duration,
  required check-ins, referee, settlement mode, charity). Saved to
  `localStorage`; routes to the new challenge page.
- `/challenge/[id]` — pot/stake/clock stats, referee disclosure,
  participants + streak grid, referee panel (confirm/reject pending
  proof), check-in submission with a real in-browser SHA-256 proof
  hash, join flow, projected/final settlement breakdown in exact
  stroop maths, simulated-day controls, settle, reset demo.
  The seeded demo lives at `/challenge/demo-6am-club`.

## Layout

- `lib/forfeit.ts` — domain types mirroring the Soroban contract
  (Challenge / Participant / Checkin / SettlementMode), integer-stroop
  settlement maths (split + dust to charity, charity mode,
  nobody-finishes), XLM parsing/formatting, SHA-256 helper.
- `lib/seed.ts` — seeded "6am Club — 7 days" demo challenge.
- `lib/store.ts` — `localStorage`-backed challenge store + reset demo.
- `app/` — pages and hand-written CSS (`globals.css`, system font
  stack, no runtime network dependencies).
- `components/` — challenge cards, Freighter detection button
  (detection only; never fakes a connected wallet).

## Honest limitations (MVP)

- Demo mode only: staking, check-ins, referee calls and settlement are
  simulated in the browser. Live mode (Freighter connect, Soroban
  escrow calls, Stellar Expert tx links) wires up with the testnet
  contract deploy.
- Seeded day-6 proof hashes are labelled placeholders; hashes for
  check-ins submitted in the app are real SHA-256 digests.
- Proof photos are described by text/file name, not uploaded.
- One browser = one demo universe; challenges are not shared between
  devices until the backend/indexer lands.
