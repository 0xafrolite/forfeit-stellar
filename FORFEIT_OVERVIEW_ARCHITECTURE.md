# Forfeit: Full Overview & Architecture

**Tagline:** Put money where your mouth is.
**Hackathon:** Stellar Hacks: Full Orbit (DoraHacks)
**Deadline:** 29 December 2026, 20:00 UTC, target submission 28 December
**Status:** Concept approved by founder, 22 December 2026. Standalone project; no Afrolite Hub integration.

---

## 1. The product in one paragraph

Forfeit is a social accountability app. You create a challenge: "6am club for 7 days", "gym 4× this week", "post a video every day for 14 days", friends join by staking money into a Soroban smart-contract escrow on Stellar, and everyone checks in daily with timestamped proof confirmed by a referee. Finish the challenge and you split the pot with the other finishers. Fail, and your stake is forfeited to them (or to charity, if the challenge is set that way). Nobody holds the money, nobody can "forget" to pay out, and your streak record becomes a verifiable on-chain reputation: *I do what I say.*

## 2. Problem

- Goal-setting apps rely on willpower and notifications. Both fail.
- Accountability works when there is a real, immediate cost to quitting and other people watching.
- Existing commitment products (StickK, Beeminder, StepBet) prove people will pay for this, but they are card-based, US-centric, slow to settle, and a company holds the money.
- Friend-group versions ("loser pays for dinner") collapse because one person holds the pot, tracking is manual, and payouts get disputed or forgotten.

## 3. Solution & core loop

1. **Create**, organiser sets goal, duration, check-in schedule, stake amount, referee, settlement mode.
2. **Stake**, each participant locks the stake in the Soroban escrow contract before the start time.
3. **Check in**, each period (e.g. daily before 07:00), participant submits proof (photo/code). Only a hash goes on-chain; the photo stays off-chain.
4. **Confirm**, referee (or group vote in v2) confirms or rejects the check-in on-chain.
5. **Fail**, miss a required check-in and the contract marks you failed. Your stake stays in the pot.
6. **Settle**, after the end time, anyone can trigger settlement. Finishers split the pot equally; if nobody finishes, the pot goes to the project charity pool wallet. Every payout is a verifiable Stellar transaction.
7. **Repeat**, streaks and completion history build an on-chain reputation profile. Weekly challenges become a habit loop.

### Settlement modes
- **Split mode (default):** finishers split the whole pot, including forfeited stakes. Example: 4 friends × 20 XLM = 80 XLM pot. One sleeps in → three finishers receive ~26.67 XLM each.
- **Charity mode:** forfeited stakes go to the project charity pool wallet (one public wallet set only by the owner, shown in the site footer and tracked on-chain; creators, participants and referees cannot choose it); finishers get their own stake back. Softer, good for public/brand challenges.
- **No-finishers rule:** entire pot to charity. The contract never keeps funds and there is no admin withdrawal.

## 4. Who it is for

- Friend groups doing fitness, wake-up, study, coding, language, or content-posting challenges.
- Creators and communities running public streak challenges with followers.
- Teams/cohorts (bootcamps, courses) where completion matters.
- Later: brands and gyms sponsoring challenges (sponsor adds a bonus pot).

## 5. Why Stellar

- **Tiny stakes need tiny fees.** A $5-$20 stake with daily check-ins only works if transactions cost fractions of a cent and settle in seconds.
- **Escrow without a custodian.** Soroban contract holds stakes and enforces settlement rules exactly as agreed at creation.
- **Stable stakes.** MVP uses testnet XLM for simplicity; production uses USDC on Stellar so a stake is worth the same at payout as at entry.
- **Verifiable proof.** Check-in hashes, failures, and payouts are public transactions judges/users can inspect on Stellar Expert.
- **Borderless friend groups.** Participants in different countries join the same pot without card/PayPal friction.

## 6. MVP scope (hackathon, 7 days)

### Must have
- Create challenge (title, stake, duration in days, check-ins required, referee, settlement mode)
- Join challenge by staking testnet XLM into escrow
- Daily check-in submission (proof hash on-chain, photo/code off-chain)
- Referee confirm/reject
- Automatic failure marking for missed periods
- Permissionless settlement + finisher payouts / charity payout / expiry handling
- Challenge page: pot, participants, streak grid, status, transaction links
- Seeded demo: 4 demo participants, one fails, settlement pays finishers, runnable by judges in one command
- Public repo, README with run instructions, contract ID + sample tx hashes, demo video

### Explicitly out of scope for MVP
- Mainnet / real money
- Native mobile apps (responsive web only)
- Group-vote verification, AI photo verification, wearable integrations
- Public challenge discovery/marketplace, chat, social graph
- Token, yield on escrow, sponsor pots (roadmap only)

## 7. Architecture

```
┌──────────────────────────────────────────────────────────────┐
│  Web app (Next.js + TypeScript, responsive)                  │
│  - Challenge create / join / check-in / referee screens      │
│  - Streak grid, pot, leaderboard, tx links                   │
│  - Wallet connect (Freighter / Stellar Wallets Kit)          │
│  - Demo mode: pre-funded testnet accounts, one-click flows   │
└───────────────┬──────────────────────────┬───────────────────┘
                │ signed txs               │ proof photos, metadata
                ▼                          ▼
┌──────────────────────────────┐  ┌────────────────────────────┐
│  Stellar testnet             │  │  Off-chain services        │
│  - Soroban escrow contract   │  │  - API (Next.js routes)    │
│    (Rust): challenges,       │  │  - Postgres: profiles,     │
│    stakes, check-ins,        │  │    challenge metadata,     │
│    failures, settlement      │  │    proof photo URLs,      │
│  - XLM via Stellar Asset     │  │    notifications           │
│    Contract (SAC)            │  │  - Object storage: photos  │
│  - Soroban RPC + Horizon     │  │  - Keeper/cron: reminders, │
│    reads, event indexing     │  │    settlement prompts      │
└──────────────────────────────┘  └────────────────────────────┘
```

### Design principles
- **Contract is the source of truth for money.** The backend can never move funds; it only stores metadata, photos, and notifications.
- **Judge-runnable.** `make demo` (or one npm script) deploys/uses the testnet contract, funds demo accounts via Friendbot, seeds a challenge, runs check-ins, fails one participant, settles, and prints tx hashes.
- **Honest scope.** README states what is mocked (referee is a demo account; photos are not AI-verified) and what is real (escrow, stakes, settlement on testnet).

### 7.1 Smart contract (Soroban, Rust)

Single escrow contract for MVP (simpler to audit and explain than a factory).

**State**
```rust
struct Challenge {
    id: u64,
    creator: Address,
    referee: Address,
    stake: i128,              // per participant, in stroops
    asset: Address,           // XLM SAC (MVP) / USDC SAC (prod)
    start_time: u64,
    end_time: u64,
    period_secs: u64,         // e.g. 86_400 for daily
    required_checkins: u32,
    max_participants: u32,
    mode: SettlementMode,     // Split | Charity
    status: Status,           // Open | Active | Settled | Cancelled
    pot: i128,
    participant_count: u32,
}

struct Participant {
    address: Address,
    checkins_confirmed: u32,
    last_confirmed_period: i64, // -1 = none
    failed: bool,
    claimed: bool,
}
```

**Functions**
| Function | Caller | Rules |
|---|---|---|
| `create_challenge(...)` | creator | Validates times, stake > 0, required_checkins ≤ periods. Stores metadata hash. |
| `join(challenge_id)` | participant | Before start; transfers stake into contract; one entry per address. |
| `submit_checkin(challenge_id, proof_hash)` | participant | During an open period; records pending proof hash for that period. |
| `confirm_checkin(challenge_id, participant, period)` | referee only | Marks period confirmed; increments count. |
| `reject_checkin(...)` | referee only | Clears pending proof; participant may resubmit within the period. |
| `mark_failed(challenge_id, participant)` | anyone | If a required period has ended with no confirmed check-in, sets `failed = true`. |
| `settle(challenge_id)` | anyone | After end_time. Computes finishers (not failed, confirmed ≥ required). Split mode: pot ÷ finishers. Charity mode: stakes back to finishers, forfeits to charity. No finishers: all to charity. Dust/remainder to charity. |
| `cancel(challenge_id)` | creator | Only before start; refunds all stakes. |
| `get_challenge / get_participant` | anyone | Read helpers for the frontend. |

**Safety rules**
- `require_auth()` on every state-changing caller; referee-only confirmations.
- Checks-effects-interactions: update state before token transfers; settlement is idempotent (`status` flips before payouts).
- Integer maths only; remainder/dust explicitly routed to charity so no funds strand in the contract.
- No admin key, no upgrade path, no withdrawal function in MVP, funds only move by the rules above.
- Storage TTL extension on writes so challenge state is not archived mid-challenge.
- Events emitted for create/join/checkin/confirm/fail/settle so the frontend and judges can trace everything.

### 7.2 Frontend (Next.js + TypeScript)
- Pages: home (pitch + live demo challenge), create challenge, challenge detail (pot, participants, streak grid, check-in button, referee panel), profile (streak history), how-it-works.
- Wallet: Stellar Wallets Kit (Freighter/Varial etc.) for real users; **demo mode** with pre-funded testnet keypairs so judges need no wallet setup.
- Reads: Soroban RPC simulation for contract state; Horizon for transaction links/status.
- Every money action shows the resulting tx hash linking to Stellar Expert (testnet).

### 7.3 Off-chain backend (thin)
- Postgres tables: `users` (address, display name), `challenges_meta` (on-chain id, title, description, image), `proofs` (challenge, participant, period, photo URL, proof hash, status), `notifications`.
- Proof flow: photo uploaded → server computes `sha256(photo_bytes || challenge_id || participant || period || daily_code)` → hash submitted on-chain → referee views photo off-chain and confirms on-chain. Daily rotating code in the photo defeats reusing old photos.
- Keeper/cron: sends check-in reminders, flags missed periods (calls `mark_failed`), prompts settlement after end time. Keeper has no custody and no special contract rights.
- Event indexer (light): polls contract events to update streak grids and leaderboards without trusting the database for money state.

### 7.4 Repository layout
```
forfeit/
├── contracts/forfeit/        # Rust Soroban escrow contract + unit tests
├── apps/web/                 # Next.js frontend + API routes
├── scripts/                  # deploy, seed demo, settle demo (TypeScript)
├── docs/                     # architecture, demo script, judging notes
├── Makefile                  # make demo / make test / make deploy-testnet
└── README.md                 # what it is, how to run, contract ID, tx hashes
```

## 8. User flows

**Organiser:** connect wallet → create challenge → share invite link → watch streak grid → (referee confirms check-ins) → settle → share results.
**Participant:** open link → stake → daily check-in with photo + code → see confirmations → claim/receive payout at settlement.
**Referee:** open referee panel → view pending proofs → confirm/reject. Cannot touch funds.
**Judge:** open live demo → one-click seeded challenge → run settlement → click tx hashes → clone repo → `make demo` reproduces it.

## 9. Anti-cheat & trust model

- Referee confirmation is the MVP trust point; referee cannot steal funds, only confirm/reject check-ins. Choose someone the group trusts.
- Daily code + timestamp + proof hash prevents photo reuse and backdating.
- Sybil entries cost a full stake each and still must pass referee checks; splitting the pot with yourself gains nothing unless others fail.
- Roadmap: group-vote verification (majority of participants), AI photo checks, wearable/app integrations (steps, screen time), location check-ins.

## 10. Business model (post-hackathon)

- 2-3% fee on forfeited stakes only (finishers who all succeed pay nothing in split mode if no one forfeits, fee comes from forfeits; exact model to test).
- Sponsored challenges: gyms/brands add a bonus pot; Forfeit takes a campaign fee.
- Premium: private groups, custom verification, team/cohort dashboards.
- No token needed. Revenue is a simple, legible fee on money that was forfeited anyway.

## 11. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Gambling regulation | Position as commitment/accountability, not betting: you stake on your own behaviour, no odds, no house, charity mode available. Legal review + jurisdiction gating before mainnet real-money launch. |
| Verification disputes | Referee model, clear rules at creation, proof hashes, reject/resubmit window. |
| XLM price movement | Production stakes in USDC on Stellar; MVP testnet XLM only. |
| Smart-contract bugs | Small single contract, unit tests for every transition, testnet-only MVP, audit before mainnet. |
| Nobody finishes | Pot to charity by design; challenge still settles cleanly. |
| Low initial users | Start with friend groups and creator-led public challenges; invite link is the growth loop. |

## 12. Judging fit (Stellar Hacks: Full Orbit)

- **Working product (30):** full loop on testnet, stake, check-in, fail, settle, payout tx hashes, one-command demo.
- **Innovation (25):** consumer/social accountability, not another agent wallet/invoice/ajo clone; streak reputation as a new on-chain primitive.
- **Market fit (25):** proven demand from commitment apps; friend groups, creators, cohorts; repeat weekly use.
- **Code quality (20):** small auditable contract, tests, honest README, reproducible demo.

## 13. Seven-day build plan (22-29 Dec 2026)

| Day | Focus | Done when |
|---|---|---|
| 1 (22 Dec) | Contract skeleton + tests: create/join/stake | Unit tests pass locally |
| 2 (23 Dec) | Check-ins, referee confirm, mark_failed | Full lifecycle test passes |
| 3 (24 Dec) | Settlement maths (split/charity/no-finishers) + testnet deploy | Contract live on testnet, seed txs recorded |
| 4 (25 Dec) | Web app: create/join/challenge page/streak grid | Demo challenge visible end-to-end |
| 5 (26 Dec) | Check-in proof flow, referee panel, demo mode accounts | Judge can run the loop without a wallet |
| 6 (27 Dec) | Polish, README, demo seed script, record demo video | `make demo` reproduces everything |
| 7 (28 Dec) | Final checks, submit on DoraHacks with buffer | Submitted a day early |
| 29 Dec 20:00 UTC | Deadline |, |

## 14. Roadmap after the hackathon

1. USDC stakes + passkey/smart-account onboarding (no seed phrase for non-crypto friends).
2. Group-vote and AI-assisted verification; wearable integrations.
3. Public/creator challenges with sponsor bonus pots.
4. Streak reputation profile usable across challenges; completion badges.
5. Mobile app with notifications and camera check-ins.
6. Legal review, audit, mainnet launch in permitted jurisdictions.

## 15. Open decisions for founder

- Name check: "Forfeit" is descriptive; alternatives if trademark/domain issues: ForfeitClub, StakeStreak, PutUp.
- Default settlement mode for demo: split (more exciting) vs charity (softer).
- Demo challenge theme for video: 6am club (relatable) vs gym vs daily posting.
- Whether to register on DoraHacks now and create the public repo today (recommended: yes, repo history proves work was done during the hackathon window).
