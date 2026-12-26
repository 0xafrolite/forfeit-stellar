# Forfeit security review (testnet)

Date: 22 Dec 2026, updated 26 Dec 2026. Scope: Soroban contract (`contracts/forfeit`), web app
(`web/`), deploy and E2E scripts (`scripts/`). Network: Stellar testnet
only. No mainnet contract exists and none may be deployed without founder
approval after this checklist.

This is an internal review by the build team. It is not an external audit
and must not be described as one.

Current testnet contract:
`CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ`
Owner: `GCHSHBCPJ3BBHJDF762YB4GXPK6FMTFVNLQGJDEX552YLORBLCS6EP7J`
Charity pool wallet: `GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M`
Asset fixed at deploy: native XLM SAC
`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`

## Findings

### Contract

| Severity | Finding | Status |
|---|---|---|
| High | Per-challenge asset parameter: a fee-on-transfer or short-delivering token used across two challenges could credit pots in full while delivering less, so one settlement could pay its shortfall from another challenge's stakes. A fake token could also be dressed up as the stake asset. | Fixed. Asset is fixed by the owner in the constructor and removed from `create_challenge`. `join` only credits the pot if the contract balance rises by exactly the stake. Fake-token regression test added. |
| High | Referee-review race: `settle` was callable in the first ledger after `end_time` while final check-ins were still pending, and `mark_failed` ignored pending proof. A slow referee plus a third party could irreversibly fail a participant who did the work. | Fixed. Pending counters on challenge and participant. `mark_failed` counts confirmed + pending + remaining. `settle` waits for review or a 3-day grace only while check-ins are pending, then pending counts as unconfirmed so funds never lock. |
| Medium | Storage TTL (about 29 days) could archive challenge or instance state mid-challenge on longer challenges. Restorable, but settlement would fail until restored. | Fixed. Entries extend to cover challenge life + review grace + 14-day buffer, capped at network max TTL. Every mutating call bumps challenge, participants and instance. |
| Medium | Unbounded participants, periods, duration and start horizon: settle/cancel loops could exceed Soroban resource limits and lock a pot; stakes could be locked for years. | Fixed, then redesigned 22 Dec scale round. Participant cap removed by founder decision. Settle and cancel are O(1): running finisher counters, settle finalizes claim and charity amounts and sends charity in one bounded step, finishers and cancelled participants pull funds with `claim()`, double claim rejected. Participants are per-address entries with index entries for paginated reads. Remaining caps: 366 periods, 90-day duration, start within 30 days, title 1 to 128 bytes. Boundary values tested. |
| Medium | No participant exit before start: a disappearing creator could hostage stakes until start. | Fixed. `leave()` refunds in full before start, participant auth only, rejoin allowed. |
| Low | Trap addresses: charity, referee or participant could be the contract or asset contract, trapping funds or making review impossible. Constructor had no validation. | Fixed. Validated in constructor, `set_charity_wallet`, `create_challenge` and `join`. |
| Low | Overflow paths relied on aborting panics; huge stakes could panic join. | Fixed. Checked arithmetic, `stake * max_participants` must fit i128, `Error::Overflow`. |
| Low | Events incomplete for indexers. | Fixed. `Initialized` and `Left` events, `Created` carries referee and end time. |

Checked and found OK: auth on every mutating call (impersonation matrix
tested), owner-only charity rotation, referee cannot join or touch funds,
creator cannot steal the pot, cancel only before start with exact
refunds, double join and late join rejected, check-in windows, confirm
and reject referee-only and pending-only, terminal settled/cancelled
states, settlement maths in every ending, checks-effects-interactions
ordering, no reentrancy path with the fixed SAC asset, typed storage keys,
cross-challenge isolation, direct donations uncredited and unpayable,
challenge spam is creator-funded.

### Web

| Severity | Finding | Status |
|---|---|---|
| High | Wallet connect showed only a text strip on mobile, no modal. Hand-rolled modal also had a paste-an-address path that allowed impersonation in the UI. | Fixed. App-owned wallet list modal, testnet pinned, address only from wallet approval, non-testnet wallets disconnected with a plain error. Web wallets use official Stellar Wallets Kit 2.8.0 modules directly. Wallet app deep links were removed 22 Dec 19:30 GMT by founder decision after iPad testing sent users to app stores; see wallet matrix. |
| Medium | Mobile wallet entries redirected to wallet websites and app stores when apps were missing, and wallet apps in mainnet mode rejected testnet pairing. | Fixed by removal, founder decision 22 Dec 19:30 GMT. Web wallets only, same modal on phone, tablet and desktop: Albedo and xBull secure window, Freighter extension marked Not installed when absent, Hana inside its in-app browser, LOBSTR signer only when injected. No deep links, no store redirects, no QR. App never asks for a seed phrase. |
| Medium | No security headers. | Fixed. CSP locked to self plus testnet RPC, Horizon, Friendbot and wallet frames; nosniff; frame deny; referrer policy; permissions policy; COOP popup-safe; HSTS in production. Verified against a production server. |
| Medium | Proof upload trusted file extension and MIME type; SVG script risk. | Fixed. Magic-byte sniffing, SVG and renamed scripts rejected, 20MB cap, safe file name display, preview URLs revoked. |
| Medium | Wallet could return a different transaction than the one simulated. | Fixed. Signed transaction is verified against the simulated call (source, sequence, operation fingerprint, auth entries, signature present) before submission. |
| Low | User text rendered without spoofing controls; external links missing rel attributes; demo localStorage state parsed without validation. | Fixed. Bidi-spoof stripping and length caps, address and hash validation before explorer links, rel noopener noreferrer everywhere, demo state validated field by field on load. |
| Low | XSS sinks. | None found. Zero `dangerouslySetInnerHTML`, `innerHTML` or `eval` in web source. CSP still allows inline scripts because Next.js hydration and the kit modal require it; acceptable while no user HTML exists, revisit with nonces if a server is added. |
| Info | `npm audit` cannot run in the build environment: registry returns 403 policy_denied. | Open. Direct dependencies are pinned exact and current (next 16.5.3, react 19.3.1, stellar-wallets-kit 2.8.0, stellar-sdk 17.5.0). Transitive vulnerabilities are unverified until the audit endpoint is allowed. Run `npm audit` in CI before mainnet. |

## Test coverage

- Contract unit tests: 42/42 pass, including security regressions, a
  property-style conservation loop over settlement combinations
  asserting claims + charity = pot, claim rules (double claim and
  claim before settle rejected), pagination and leave swap-remove,
  and a 220-participant simulation proving no cap and bounded settle.
- E2E on testnet (`scripts/e2e.mjs`, record in `scripts/e2e-results.json`):
  185 assertions across 12 scenarios. Split ending, charity ending,
  nobody finishes, cancel refund claims, leave refund, late join
  rejected, non-referee confirm failed on-chain, non-owner charity
  change failed on-chain, double join and double claim rejected, settle
  too early rejected, second settle pays nothing, and a 60-participant
  viral challenge past the old cap with 40 exact pull claims. Balance
  deltas exact to the stroop. Final contract balance 0.
- Web build passes. Live reads verified against the deployed contract.
  Real-wallet click-through (Freighter, Albedo, xBull, LOBSTR, Hana) is
  code-verified from kit module source, not yet exercised with real
  wallets in this environment. Founder device test still needed.

## Known limits and trust points

- Creator-chosen referee (founder decision, open problem): single
  referee chosen by the creator stays for now. No three referees and no
  referee bond, both rejected by the founder because alt wallets defeat
  referee count and a fixed bond is small against a viral pot. Creator
  can participate, referee cannot join. Exploit scenario: a creator
  pastes their own second wallet as referee, pretends it is a friend,
  declines honest proof, approves their own, picks split payout, and
  takes the pot. The contract cannot tell two wallets belong to one
  person. Mitigations today: referee wallet disclosed before anyone
  stakes, referee cannot join or touch funds directly, every decision
  is on-chain, proof is public to the group. Candidate directions,
  UNDECIDED, to think hard on before mainnet: charity-only forfeits
  for public challenges so declining people cannot profit the creator,
  and a dispute window where enough participant disputes void the
  challenge and refund everyone. A missing referee means pending proof
  counts as unconfirmed after the 3-day grace.
- Join contention at viral scale: participant indexes are assigned from
  the shared count, so many joins simulated at the same moment can fail
  footprint checks on-chain and need a retry. No stake moves on a
  failed join. The E2E script resimulates and retries; the web app tells
  users to wait a few seconds and try again. Footprint expansion for
  join transactions is a known optimisation not yet built.
- Owner charity trust: the owner can rotate the charity wallet
  mid-challenge, including to themselves. Every change emits an on-chain
  event and the wallet is public in the site footer. Finisher payouts are
  unaffected; forfeits, dust and nobody-finishes pots go to the wallet
  set at settle time.
- No upgrade or withdrawal path by design: a future bug or direct
  donations to the contract cannot be recovered.
- Demo mode is local browser state, labelled demo, moves no money, and is
  tamperable by the person running it. Live mode is the contract.
- Proof photos and videos are stored on the server volume, served
  only to the referee, creator and group by wallet signature, and
  deleted 24 hours after the challenge ends (lazy cleanup; see
  "Live proof storage" below). Object storage plus Postgres is the
  production plan before mainnet.
- Asset must stay a plain SAC (native XLM, later USDC). Pull payments
  are now built, so one blocked recipient cannot block other claims.
  An issued asset with freeze, clawback or trustline requirements could
  still block an individual claim.
- If nobody settles within about 14 days after the review grace, entries
  may archive and need a permissionless restore before settle. Funds are
  not lost.
- Product caps (90 days, 30-day start horizon) are safety bounds for
  the founder to confirm. There is no participant cap.

## Mainnet readiness checklist

Do not deploy to mainnet until every box is checked and the founder
approves in writing.

- [ ] External contract audit by an independent firm, findings fixed
- [ ] Legal review: gambling versus commitment-contract classification,
      jurisdiction gating, charity solicitation rules, terms and privacy
- [ ] USDC stakes (stable value); pull payments are built
- [ ] Owner and charity key management: hardware wallet or multisig,
      documented rotation and recovery, never hot keys from testnet
- [ ] Proof storage backend live: object storage, Postgres, private
      expiring links, 24h auto-delete job proven, abuse and CSAM handling
- [ ] `npm audit` in CI, dependency pinning and update policy
- [ ] Monitoring and alerting: contract events, charity wallet movements,
      failed settlements, TTL and rent watch, RPC failover
- [ ] Real-wallet E2E on desktop and mobile for every supported wallet
- [ ] Rate limits and spam controls on any backend endpoints
- [ ] Incident plan: pause is impossible by design (no upgrade path), so
      the plan is communication, charity transparency and a new contract

## Wallet matrix (22 Dec 2026, testnet, web wallets only)

Founder decision 22 Dec 19:30 GMT: mobile app deep links removed.
No WalletConnect app flow, no QR, no app store redirects, no
testnet preflight. Same modal on phone, tablet and desktop. The
app never asks for a seed phrase or private key; approval and
signing happen in the wallet own window or extension.

| Wallet | Device | Network | Works | Source |
|---|---|---|---|---|
| Albedo | Phone, tablet, desktop browser | Testnet | Yes, secure window approval, no install | Stellar Wallets Kit module |
| xBull | Phone, tablet, desktop browser | Testnet | Yes, secure window approval, no install | Stellar Wallets Kit module |
| Freighter | Desktop browser extension | Testnet when set in extension | Yes when installed, row marked Not installed when absent, no store redirect | Stellar Wallets Kit module |
| Hana | Hana in-app browser only | Testnet when set in wallet | Row appears only when Hana provider is injected | Kit supported wallets page |
| LOBSTR signer | Desktop browser extension | Testnet when set in extension | Row appears only when signer extension is present | Stellar Wallets Kit module |

Signing is pinned to the testnet passphrase. A wallet reporting a
different network is disconnected with a plain error. Hana in-app
browser still works through provider injection.

Wallet errors are never stringified raw: kit modules throw plain
{ code, message, ext } objects, so the app extracts message and
code, logs the full error to console, and shows plain copy per
failure type. Approval popups are tied to the tap by preloading
the kit chunk when the modal opens, and the connect wait times
out at 90 seconds with popup guidance instead of hanging.


## Live proof storage (22 Dec 2026)

Proof photos (max 5MB) and videos (max 20MB) are stored on a
Railway volume at /data/proofs, never public URLs. Upload requires
a wallet-signature token (30 minutes, HMAC) and the file SHA-256
must match the check-in fingerprint that wallet submitted
on-chain, so proof cannot be stored under another wallet or
swapped later. Fetching requires the same token and an on-chain
check that the requester is referee, creator or participant.
Magic-byte sniffing rejects SVG and renamed scripts. Files delete
24 hours after the challenge ends via cleanup on proof requests.
Known limit: cleanup is lazy, so a file can sit past 24 hours if
nobody touches proof endpoints; it is still never served after
expiry because reads check the end time first. Still photos are
normalized to JPEG client-side before hashing, and the file route
can serve a resized JPEG display copy made server-side with
sharp; the stored original and its on-chain fingerprint are
unchanged. Undecodable still images are rejected at upload, and
the client decode-checks fetched previews so failures show a
plain retry message instead of a broken image.

## Proof legitimacy controls (22 Dec 2026)

Daily code OCR is an advisory signal, not a verdict: tesseract.js reads
printed codes well, handwritten codes worse, video frames need ffmpeg
on the server or the result is Code unsure. Uploads are never rejected
solely on OCR. Duplicate hash, late upload and flag counts are shown to
the group and referee. Flagging a confirmed check-in is on-chain:
one flag per participant wallet per proof, threshold 1 for 2 or fewer
players else min(10, max(2, 10 percent)) capped at players minus 1.
At threshold the check-in reopens as Disputed, finisher counters roll
back, settlement grace applies, referee uphold restores it and is
final, overturn rejects it. Creator-chosen referee alt-wallet risk is
reduced by public group proof and dispute reopen, not eliminated: a
referee can still uphold fake proof, visible to the whole group.


## Private challenge passwords (26 Dec 2026)

Creators can mark a live challenge private with a join password.
Private challenges are filtered out of the discovery API list,
search and counts. Joining through the app requires the password,
checked server side with a rate limit (15 tries per minute per
challenge). Only a scrypt hash with a random 16 byte salt is stored,
on the proof volume, never the plain password, and nothing about
the password goes on-chain. Registration requires a wallet proof
token and the requester must be the on-chain creator; a challenge
can be registered private only once.

Known limit, accepted for testnet: this is app-level enforcement,
not contract-level. The Soroban contract has no password check, so
a determined person calling `join` directly on the contract could
join a private challenge without the password. They would stake
the same amount under the same rules, and the group would see them
in the participant list. Contract-level enforcement would need a
redeploy and would orphan live challenges; revisit before mainnet,
for example with a backend-signed join permit the contract verifies.
