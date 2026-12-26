# Forfeit

**Beat yourself to a challenge. Win your challenge, get your money back.
Lose, and it goes to the other participants or the charity pool.**

Forfeit is a social accountability staking app on Stellar. Friends stake
on a shared goal, check in with proof every period, and a referee the
creator picks confirms or rejects the proof. Finish and you claim your
payout. Miss your check-ins and your stake is forfeited to the finishers
or to a public charity pool. The pot sits in a Soroban escrow contract,
so no person holds the money and nobody can forget to pay out.

- **Live app (Stellar testnet):** https://web-production-7b601819.up.railway.app
- **Testnet contract:** [`CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ`](https://stellar.expert/explorer/testnet/contract/CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ)
- **Charity pool wallet (testnet):** [`GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M`](https://stellar.expert/explorer/testnet/account/GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M)

Built for **Stellar Hacks: Full Orbit** on DoraHacks. Submission target
28 December 2026, deadline 29 December 2026 at 20:00 UTC.

> Testnet only. Stakes are valueless test XLM and no real money moves.
> A clearly labelled demo mode also runs the full loop locally in the
> browser, with no wallet needed.

## How it works

1. **Create.** The creator sets the goal, stake, start date and time,
   number of check-in periods, check-ins required to finish, the referee
   wallet, the proof type (photo, video, or either), and the settlement
   mode. Challenges can be created ahead of time. A challenge can be
   public, listed for anyone to join, or private: hidden from the
   public list, with a join password friends need even with the direct
   link. The creator picks any stake amount, and every participant
   stakes that same amount.
2. **Stake.** Each participant locks the stake in the escrow contract
   before the challenge starts. Joining closes when the challenge
   starts. There is no participant cap. Example: 4 friends stake
   20 XLM each, so the pot is 80 XLM.
3. **Check in.** Each period, participants submit photo or video proof.
   Only a SHA-256 fingerprint of the proof goes on-chain.
4. **Review.** The referee confirms or rejects each check-in. The
   referee is named before anyone stakes, can only confirm or reject
   proof, cannot join as a participant, and can never touch the funds.
5. **Fail.** Miss so many periods that the required check-ins become
   unreachable and anyone can mark that participant failed. The stake
   stays in the pot.
6. **Settle and claim.** After the end, anyone can finalise settlement.
   Finishers then pull their own payout with a claim transaction:
   - *Winners split the pot:* finishers split the whole pot, including
     forfeits. Three finishers from the example above claim about
     26.67 XLM each, with integer dust going to the charity pool.
   - *Losers pay charity:* finishers get their stake back and forfeits
     go to the charity pool.
   - *Nobody finishes:* the whole pot goes to the charity pool.
   - *Cancelled before start:* participants claim a full refund. Leaving
     before the start also refunds the full stake.

Settlement and cancellation are constant-time in participant count.
Payouts are pull claims, so a large challenge never needs one giant
transaction to pay everyone.

## Proof system

Proof is designed to make cheating harder than doing the challenge:

- **Daily code.** Each check-in period has a rotating code, for example
  `FORFEIT-4821`, shown only to the challenge group for the current
  period. Participants show the code on paper or a screen inside their
  photo or video, so old or borrowed media does not pass.
- **Auto-checks on upload.** The server checks whether the code is
  visible (OCR over the photo or video frames), whether the upload is
  on time, and whether the same file was already used by another
  player or on another day. Results show as plain badges. Auto-checks
  are advisory and never reject proof on their own. The referee decides.
- **Group proof feed.** Everyone in the challenge can see everyone
  else's proof, in a compact paginated feed. Tap a preview to view the
  photo or play the video.
- **Flagging and disputes.** Any participant can flag proof once, with
  a reason. When flags reach a threshold based on group size, an
  already accepted check-in reopens on-chain as disputed, settlement
  waits, and the referee must uphold or overturn it. Overturning
  rejects the check-in and the player can resubmit in the same period.
  Upholding is final for that proof.
- **Media limits and privacy.** Photos up to 5MB, videos up to 20MB.
  Proof files are stored off-chain and are only served to the referee,
  the creator, and challenge participants, proven by wallet signature.
  A file is accepted only when its fingerprint matches the check-in
  that wallet submitted on-chain, so proof cannot be swapped later.
  Files delete 24 hours after the challenge ends.

Physical challenges such as push ups or dancing should use video
proof. The creator picks the proof type at creation.

## Charity pool

The charity pool is the project's own public wallet. It is set by the
contract owner at deploy time, and participants, creators, and referees
cannot choose it. There is no charity parameter when creating a
challenge. The owner can rotate the wallet only through an owner-only
contract call that emits an on-chain event, and the current wallet is
published in the website footer and above, so every charity payout can
be tracked on-chain.

## Wallets

Connect with a web wallet, on phone, tablet, or desktop. No app install
is required:

- **Albedo** and **xBull** approve in a secure wallet window.
- **Freighter** works through its browser extension.
- **Hana** works inside its in-app browser, and the LOBSTR signer works
  when its extension is present.

The app never asks for a seed phrase or private key. Approval and
signing happen in the wallet's own window, pinned to Stellar testnet.

## Try it

Open the live app and either run the labelled demo, or connect a web
wallet and join an open testnet challenge. Current seeded challenges
include "50 push ups daily", "Wake up at 6am for 7 days", and "Post one
video daily". The Challenges page lists live challenges with Latest,
Trending, and Ending soon sorting, plus search and pagination.

## Architecture

```
web/                  Next.js and TypeScript app (demo mode, live mode, proof API)
contracts/forfeit/    Soroban escrow contract in Rust, with unit tests
scripts/              Testnet deploy, demo, end-to-end and seed scripts
Makefile              make test / make demo / make web
```

- **The contract is the source of truth for money.** The web app and
  its API can never move funds. They render state, store proof media,
  and submit transactions signed by the user's wallet.
- **Challenge discovery** reads the contract server side and caches
  briefly, so the public list stays fast without unbounded browser
  requests.
- **Proof media** is stored on a persistent volume. Only fingerprints,
  check-in status, and settlement state live on-chain.
- **Design system** for the web app is documented in
  [`web/DESIGN.md`](./web/DESIGN.md).

## Run locally

Contract tests (needs Rust, see https://rustup.rs):

```bash
make test            # cd contracts/forfeit && cargo test
```

Web app:

```bash
make web             # cd web && npm install && npm run dev
make web-build       # production build
```

Live testnet demo (funds throwaway testnet accounts, deploys a fresh
contract, runs the full loop, prints transaction hashes):

```bash
make demo
```

Demo keys are generated locally into `scripts/.demo-keys.json`, which is
gitignored. They are testnet-only and valueless.

## Verification

- Contract unit tests: **42/42 pass**, including settlement modes,
  pull claims, dispute reopen and uphold, late-join rejection, and a
  220-participant simulation.
- Proof check tests: **39/39 pass**, covering code detection, duplicate
  detection, flag rules, and dispute thresholds.
- End-to-end scenarios run against Stellar testnet, including split,
  charity, nobody-finishes, cancel, leave, and dispute endings, with
  exact payout amounts.
- Deployment record: [`DEPLOYMENT.md`](./DEPLOYMENT.md).
- Security review and trust model: [`SECURITY.md`](./SECURITY.md).
- Product and architecture notes:
  [`FORFEIT_OVERVIEW_ARCHITECTURE.md`](./FORFEIT_OVERVIEW_ARCHITECTURE.md).

## Honest limits

- **Testnet only.** Stakes are valueless test XLM. A production version
  would use a stable asset such as USDC on Stellar.
- **Referee trust.** The referee cannot steal funds, but a dishonest
  referee could confirm fake proof or reject honest proof. Daily codes,
  public group proof, flagging, and dispute reopen make that visible
  and contestable, but they do not remove the trust completely. The
  referee is disclosed before joining. Only stake with groups you
  trust. Stronger review models are on the roadmap.
- **Proof checks are advisory.** OCR reads printed codes better than
  handwriting and can be unsure. It flags proof for human review and
  never decides alone.
- **Demo mode is a local simulation** and is labelled as such. It never
  fakes transaction hashes or wallet connections.
- **No mainnet yet.** Real-money launch needs an external contract
  audit, legal review of commitment-staking and charity rules, and
  production key management. None of that is claimed here.

## Roadmap

1. Demo video and hackathon submission.
2. Stablecoin stakes and smoother wallet onboarding.
3. Stronger proof review for very large challenges, so one referee is
   never the bottleneck.
4. External audit, legal review, then a careful mainnet decision.

## License

MIT.


## Private challenges

A creator can make a live challenge private and set a join password.
Private challenges do not appear in the public Challenges list or
search. Friends open the link, enter the password, then join with the
same stake as everyone else. The share button copies the link and
password together for the creator.

The password is never stored in plain form and never goes on-chain.
The server keeps only a scrypt hash with a random salt, checks guesses
with a rate limit, and only the on-chain creator can register a
challenge as private, proven by wallet signature. Honest limit:
enforcement lives in the app, not the contract. The contract is
public, so someone calling it directly, outside the app, could still
join a private challenge. Their stake and the payout rules are the
same either way. See SECURITY.md.
