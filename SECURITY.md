# Forfeit security review (testnet)

Date: 22 Dec 2026. Scope: Soroban contract (`contracts/forfeit`), web app
(`web/`), deploy and E2E scripts (`scripts/`). Network: Stellar testnet
only. No mainnet contract exists and none may be deployed without founder
approval after this checklist.

This is an internal review by the build team. It is not an external audit
and must not be described as one.

Current testnet contract:
`CDFLS7Z3XI5UUSOINUTGKPW4QZC62Q2FYG7VWFYX5R5EVXQNTT5IOOOX`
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
| High | Wallet connect showed only a text strip on mobile, no modal. Hand-rolled modal also had a paste-an-address path that allowed impersonation in the UI. | Fixed. App-owned wallet list modal, testnet pinned, address only from wallet approval, non-testnet wallets disconnected with a plain error. Browser wallets use official Stellar Wallets Kit 2.8.0 modules directly; wallet apps use WalletConnect SignClient directly with registry deep links. Reown AppKit picker removed 22 Dec: its wallet-list API 403s origins missing from the project domain allowlist (empty allowlist verified), so the picker never rendered and failures were masked as cancelled. |
| Medium | Mobile wallet entries (Hana, LOBSTR, Freighter) redirected to wallet websites on Android Chrome: kit modules only detect injected extension or in-app providers, so the modal treated installed apps as not installed. | Fixed. Mobile modal lists only wallets that work on the device: Freighter, LOBSTR, Scopuly apps via WalletConnect SignClient deep links, Albedo and xBull in browser. Hana has no WalletConnect registry entry; it connects inside its in-app browser, one footer line offers copy-link. Project ID lives only in Railway env, never borrowed or hardcoded. CSP allows WalletConnect relay hosts. Origin allowlist 403 is detected and surfaced by name with dashboard steps. |
| Medium | No security headers. | Fixed. CSP locked to self plus testnet RPC, Horizon, Friendbot and wallet frames; nosniff; frame deny; referrer policy; permissions policy; COOP popup-safe; HSTS in production. Verified against a production server. |
| Medium | Proof upload trusted file extension and MIME type; SVG script risk. | Fixed. Magic-byte sniffing, SVG and renamed scripts rejected, 20MB cap, safe file name display, preview URLs revoked. |
| Medium | Wallet could return a different transaction than the one simulated. | Fixed. Signed transaction is verified against the simulated call (source, sequence, operation fingerprint, auth entries, signature present) before submission. |
| Low | User text rendered without spoofing controls; external links missing rel attributes; demo localStorage state parsed without validation. | Fixed. Bidi-spoof stripping and length caps, address and hash validation before explorer links, rel noopener noreferrer everywhere, demo state validated field by field on load. |
| Low | XSS sinks. | None found. Zero `dangerouslySetInnerHTML`, `innerHTML` or `eval` in web source. CSP still allows inline scripts because Next.js hydration and the kit modal require it; acceptable while no user HTML exists, revisit with nonces if a server is added. |
| Info | `npm audit` cannot run in the build environment: registry returns 403 policy_denied. | Open. Direct dependencies are pinned exact and current (next 16.5.3, react 19.3.1, stellar-wallets-kit 2.8.0, stellar-sdk 17.5.0, @walletconnect/sign-client 2.23.0, qrcode 1.5.4). Transitive vulnerabilities are unverified until the audit endpoint is allowed. Run `npm audit` in CI before mainnet. |

## Test coverage

- Contract unit tests: 34/34 pass, including security regressions, a
  property-style conservation loop over settlement combinations
  asserting claims + charity = pot, claim rules (double claim and
  claim before settle rejected), pagination and leave swap-remove,
  and a 220-participant simulation proving no cap and bounded settle.
- E2E on testnet (`scripts/e2e.mjs`, record in `scripts/e2e-results.json`):
  170 assertions across 11 scenarios. Split ending, charity ending,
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
- Proof photos are session-local in this build. Production plan: object
  storage plus Postgres, private expiring links for referee and group,
  hash on-chain, auto-delete 24 hours after the challenge ends. The 24h
  deletion is a product promise until that backend exists.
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

## Wallet matrix (22 Dec 2026, testnet)

| Wallet | Device | Network | Works | Source |
|---|---|---|---|---|
| Albedo | Mobile and desktop browser | Testnet | Yes, secure window approval | Stellar Wallets Kit module |
| xBull | Mobile and desktop browser | Testnet | Yes, secure window approval | Stellar Wallets Kit module |
| Hana | Mobile in-app browser, desktop extension | Testnet when set in wallet | Yes inside Hana browser or extension, no WalletConnect deep link exists | Kit supported wallets page |
| Freighter (Varial) app | Mobile | Pubnet and testnet | Only when app is set to Testnet, modal preflight warns first | https://github.com/stellar/freighter-mobile/blob/HEAD/docs/walletconnect-rpc-methods.md |
| LOBSTR app | Mobile | Pubnet by default, testnet when turned on | Only with testnet on in app, mainnet mode rejects testnet proposal with did-not-request toast, founder phone test 22 Dec | Founder screenshot, LOBSTR WalletConnect help articles |
| Scopuly app | Mobile | WalletConnect stellar namespace | Same testnet preflight as other app rows | WalletConnect explorer registry |
| Freighter, Hana, LOBSTR signer extensions | Desktop | Testnet when set in extension | Yes when installed, not-installed rows marked | Stellar Wallets Kit modules |
| WalletConnect QR | Desktop to phone | Testnet | Phone app must be set to Testnet before scanning | SignClient pairing, kit module source |

Pairing proposal matches kit 2.8.0 WalletConnect module: requiredNamespaces stellar, methods stellar_signXDR, chains stellar:testnet, events empty; optional signAndSubmit, signMessage, signAuthEntry. WalletConnect code stays ready for mainnet later by changing the chain config, no mainnet enabled now.
