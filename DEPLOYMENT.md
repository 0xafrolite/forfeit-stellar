# Forfeit: deployment record

_Last updated: 22 Dec 2026, scale round (no participant cap, pull claims). Testnet is live
(see below); no mainnet without founder approval. See SECURITY.md._

## GitHub

- Repo: https://github.com/Okiki3/forfeit-stellar (public, created by owner
  22 Dec 2026 and selected for the Muse GitHub integration)
- Pushes are snapshot commits via the GitHub connector; local git history is
  also kept in this directory.

## Stellar testnet, proof legitimacy deploy (22 Dec 2026, current)

Daily code OCR checks, group proof feed, flagging with on-chain dispute reopen, proof type setting. Contract tests 42/42, proof check tests 39/39, E2E all scenarios pass including dispute scenario l (15 assertions). WASM 38,192 bytes.

Public list cleanup (22 Dec 2026 evening): the six E2E scenario
challenges on this contract (#1 to #6) are hidden from the public
Challenges list by the discovery title filter. Seed challenges
#7 "50 push ups daily", #8 "Wake up at 6am for 7 days" and
#9 "Post one video daily" were created and joined by three testnet
wallets each via `scripts/seed-live.mjs` (create txs ad7903cc,
bced12cd, 2dffd579). Previous contract challenges open read-only as
archived, for example `/live/8?contract=previous`.

## Stellar testnet, scale deploy (22 Dec 2026, superseded)

Founder decision: no participant cap, viral challenges must work.
Contract redesigned so settle and cancel are O(1) in participant count:
running finisher counters, settle finalizes claim amount and sends the
charity amount in one bounded step, finishers pull payouts with
`claim()`, cancelled challenges refund by individual claim, double
claim rejected. Participants are per-address entries with index entries
for `get_participants_page` reads. Creator-chosen single referee stays,
creator can participate, referee cannot join. Referee alt-wallet
exploit is an open problem documented in `SECURITY.md`.

- Contract: `CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ`
  https://stellar.expert/explorer/testnet/contract/CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ
- Owner: `GCHSHBCPJ3BBHJDF762YB4GXPK6FMTFVNLQGJDEX552YLORBLCS6EP7J` (reused)
- Charity pool wallet: `GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M` (reused, footer unchanged)
- WASM: 32,159 bytes, sha256 `e74160bd2421431954ada0e033d0d9ba528159a0c0e414cb13359bdc1da26694`
- Upload tx: `8e7bd9e488a568cf00411d379c31040972b03ddf3f9374eefd258b2177cd7099`
- Deploy tx: `aa55dcf40ea23256ecb5110299d9ce68a020d38ce1201b49a1935df27155abe3`
- Owner set_charity_wallet tx: `5eb3e5880055fb624600f74084466b875d618a645ce403808cdfa0488f7bb765`
- E2E: 170 assertions, 11 scenarios, all pass, final contract balance 0.
  Viral scenario: 60 participants joined one challenge past the old
  50 cap, 40 finishers, pot 600,000,060 stroops, share 15,000,001
  stroops claimed exactly by each finisher, charity dust 20 stroops,
  settle `27105af3...`, creator claim `c3c02c5d...`. Split settle
  `aec75f72...`, charity settle `b657c88c...`, nobody-finishes settle
  `43da1dc1...`, cancel `c702f0cb...`, non-referee confirm FAILED
  `e7de738e...`, non-owner charity change FAILED `4cbb3c4e...`.
  Full record in `scripts/e2e-results.json`, reproduce with
  `node scripts/e2e.mjs` (deploys a fresh contract each run, pools 32
  Friendbot accounts for the deploy rent quote, join contention
  retries included).
- Join contention note: many joins simulated at the same moment can
  fail footprint checks because participant indexes come from the
  shared count. Retrying after resimulation succeeds, no stake moves
  on a failed join.

The security hardening contract below is superseded by this deploy.

## Stellar testnet, security hardening deploy (22 Dec 2026, superseded)

Contract audit fixes deployed and proven end to end. Full findings in
`SECURITY.md`, scenario record in `scripts/e2e-results.json`, reproduce
with `node scripts/e2e.mjs` (deploys a fresh contract each run).

- Contract: `CBGAN36LXZUSTXZ5S652RVZ4YCP7BBEBHEUFLVYXA7IFQKVZQFFNMAWQ`
  https://stellar.expert/explorer/testnet/contract/CBGAN36LXZUSTXZ5S652RVZ4YCP7BBEBHEUFLVYXA7IFQKVZQFFNMAWQ
- Owner: `GCHSHBCPJ3BBHJDF762YB4GXPK6FMTFVNLQGJDEX552YLORBLCS6EP7J` (reused)
- Charity pool wallet: `GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M` (reused, footer unchanged)
- Asset fixed in constructor: XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`, verified via `get_asset`
- WASM: 24,972 bytes, sha256 `b0a8065441a388dc8d49d3d409621344f26636cda80fdcdd9270811d3ceb0103`
- Upload tx: `c3e970dc277d5bb4d70491f390644a30be5a7f961769f1c90052d3789ab29835`
- Deploy tx: `3eaa4ba49a2ef66c8a7103a097a4115509078ae9e33e7bd26a8919f6e32b850e`
- Owner set_charity_wallet tx: `c5c85bee788f37f40219128ef9fac1cbb31f1ac621e8bcd166e3d86452a09c51`
- E2E: 62 assertions, 63 txs. Split settle `7848ac9f...`, charity settle
  `9019c0a3...`, nobody-finishes settle `964d8633...`, cancel `a087883f...`,
  leave `ab0c677f...`, non-referee confirm FAILED `4f20bf8d...`, non-owner
  charity change FAILED `ebd1aa23...`, second settle pays 0 `b0808d50...`.
  Balance deltas exact to the stroop, final contract balance 0,
  challenge_count 5 (E2E history visible on the live contract).
- Rent note: first deploy of a new WASM hash quoted about 142,247 XLM min
  resource fee because the constructor extends instance and code entries
  to max TTL and testnet rent is steep. The E2E script pools Friendbot
  accounts into a deployer to cover it. Later deploys of the same WASM
  quote about 316 XLM once code TTL is extended. `scripts/demo.mjs` does
  not pool, so use the E2E script as the proven deploy path for a fresh
  WASM hash.

The charity-policy contract below is superseded by this deploy.

## Stellar testnet, charity pool policy deploy (superseded) (22 Dec 2026, round 3)

Founder decision: the charity pool is the project's own public wallet,
set only by the owner. The contract was changed (charity fixed in the
constructor, owner-only `set_charity_wallet` with a `CharityWalletSet`
event, no charity parameter in `create_challenge`, 18/18 tests pass) and
redeployed to testnet. Full loop settled again. Reproduce: `make demo`.
Full record: `scripts/deployment.json`.

- Contract: `CDDYDBFPL2FCP5NSL3CA54VCACBA3WFMC3UNIOPCGT2IXX7PERRQLUD5`
  https://stellar.expert/explorer/testnet/contract/CDDYDBFPL2FCP5NSL3CA54VCACBA3WFMC3UNIOPCGT2IXX7PERRQLUD5
- Owner: `GCHSHBCPJ3BBHJDF762YB4GXPK6FMTFVNLQGJDEX552YLORBLCS6EP7J`
- Charity pool wallet: `GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M`
  https://stellar.expert/explorer/testnet/account/GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M
  Dedicated testnet wallet for now, publicly shown in the website footer.
  The founder replaces it with his own wallet via the owner-only
  `set_charity_wallet` call (instructions in `README.md`); every change
  emits an on-chain event so it is tracked.
- WASM: 19,888 bytes, sha256 `f80bff1b1d03d461b129fab418e81a6d60a19b69d9ffbac0121af784d4824a5a`
- Upload WASM tx (CAP-66 fee bump): `26601f45f4bf7a0c3db3f65428943585e9bfce531e8b771adbfbd6de6df8286b`
- Deploy tx (constructor sets owner + charity pool wallet): `d6e0180201f96360b0112764151ab5fc87ea4945e4a206f3f8b5736d8b6266bf`
- Owner set_charity_wallet tx: `1bbff2635a446ba0050e4227778fb9fec432e80d27e05f9bdeed4594d9b83619`
- Create challenge tx: `abd3519afd7ea873d6a3a9b32472f003e57ac832af2712af41a755038985ddd4`
- Join txs: ada `86829ac22384f17a487751095799ab49836e5cb7ad0258662e0b7585774bb99d`, sam `83d41790d6d4bc61f344c0df213e8db7a7ef01081bf599770840548fba9516b3`,
  presh `9fadefdb6494021a640a6a37b9041844a5549797c0e38f1700690d752b8c9dfe`, king `cdb2b3465f1e96dd057d1b8d80002210b8dd2a053617ad0a05549c9f6f232190`
  (80 XLM pot)
- 10 check-in + 10 referee-confirm txs in `scripts/deployment.json`;
  king checked in period 0 then flaked periods 1-2
- Mark-failed tx: `1a5c228b875f64bb13e6abe2354f380d346081b338246cd2f9406e811f7fd552`
- Settle tx: `c02b47a1576e24cb9259ade9d7cefc3100505b19749824f5c884bc08360e1b5b`
- Result verified by balances: finishers paid 26.6666666 XLM each from
  the pot, charity pool wallet received 2 stroops dust (balance
  10,000.0000002 XLM including Friendbot funding), contract balance 0.

The previous testnet contract below had a per-challenge charity address
chosen by the creator. It is superseded by the contract above and kept
only as history.

## Stellar testnet, first deploy (22 Dec 2026, superseded)

Full loop proven live on testnet 22 Dec 2026. Reproduce: `make demo`
(defaults to testnet). Full record: `scripts/deployment.json`.

- Contract: `CB4WS4TDM23GQQHXRWM3N4IMARU3H3H2SYL2WSZJ3SEI4T5IRMYZ442J`
  https://stellar.expert/explorer/testnet/contract/CB4WS4TDM23GQQHXRWM3N4IMARU3H3H2SYL2WSZJ3SEI4T5IRMYZ442J
- XLM SAC: `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- WASM: `contracts/forfeit/target/wasm32v1-none/release/forfeit.wasm`,
  18,259 bytes, sha256 `7fa8120bad6e7a86c318cb80ec54edc60e187ecebb34a0a6898096c640d3ad99`
  (build with `stellar contract build`; plain cargo build is refused by
  soroban-sdk 30's build script). The code entry was not present on testnet
  before this upload (checked via `getLedgerEntries`).
- Upload WASM tx (fee-bump, see below):
  `54f52f58ca56cf6a910468ad91253a3f600c075116e54fa3f9c3c42c8ffa8ee3`
  (ledger 6,385,678, fee charged 34,573,852,329 stroops = 3,457.39 XLM)
- Deploy tx: `cb0dc0437eedfc96904e7a2ecdff849e45607520e3faec11d35b86f8508e3115`
  (ledger 6,385,679, fee charged 28,049,714 stroops = 2.80 XLM)
- Create challenge tx (challenge id 1):
  `503149e801f25566710d3268e1955fecbb821fee5b332b4be9ea87ae8f35d3bf`
- Join txs: ada `8d793c4b17fa492a2999ee1646d05549e21f77f90c856ab6a3518e4b3d446818`,
  sam `2aca493da3b5b443fd96db008de2ae1d61839cf3f5fdbb7992c2b247758048fe`,
  presh `c58757246a784c8b8d8c6300238565b62ce4ade2bfe071b653ed3b7960122922`,
  king `72510d9714e921db1163e1074a8d17ab4422097f1b72c70a1759b9e4e71d5746`
  (contract balance after joins verified: 800,000,000 stroops = 80 XLM pot)
- 10 check-in + 10 referee-confirm txs (full hashes in
  `scripts/deployment.json`); king checked in period 0 then flaked periods 1-2
- Mark-failed tx: `a175af80f08627bd541a7f26778306dd925d3381231ba96c03aa8b7772554e35`
- Settle tx: `fdf2348f0a3c66c0d6fa592e56df70d27840ab3c4df8a8aa92fc3e8097f2d443`
- Result verified by balances (each account started at 10,000 testnet XLM,
  stake 20 XLM): ada 9,951.6721971, sam 9,977.5599865, presh 9,977.5599944,
  king 9,964.141886, charity 10,000.0000002 (2 stroops dust), contract 0.
  Finishers each received 26.6666666 XLM from the pot; net balances are lower
  than on futurenet because testnet rent makes every entry-writing tx cost
  several XLM in fees right now.

### How the upload got past the fee cap (CAP-66 fee bump)

Testnet state rent is still extreme, so a plain upload tx cannot pay for
itself: the inner tx fee field is uint32, capped at 4,294,967,295 stroops
(about 429.5 XLM). Simulate quotes for `uploadContractWasm` on testnet:
about 3,674 XLM earlier on 22 Dec, 38,228,334,596 stroops (3,822.83 XLM) at
14:53 UTC, and 39,759,929,822 stroops (3,975.99 XLM, about 9.3x the cap) at
15:06 UTC, ledger 6,385,664, protocol 30. Two earlier capped attempts failed
on-chain with `insufficient_refundable_fee`:
`ba932401b4a55880f82f45c9076a79586758d65062090828ce63c609cedcb2b8` and
`1656496e3ffe651ea4f746247032ee0650783ae27533a04b8eb89092616cb06f`.
Same upload simulates at about 24.6 XLM on mainnet and about 1.4 XLM on
futurenet, so this is testnet rent pricing, not a contract problem.

The fix is CAP-66 (protocol 23, live on testnet at protocol 30): a fee-bump
transaction may pay a Soroban resource fee above the uint32 cap. The inner tx
fee stays nominal, `sorobanData.resourceFee` (int64) carries the full amount,
and the outer fee-bump fee (int64) covers resource fee plus inclusion.
`scripts/demo.mjs` now does this automatically whenever the simulated
resource fee exceeds the cap: it assembles the inner tx with a zeroed
resource fee (the JS SDK builder refuses totals above uint32), patches the
real resource fee (simulation quote plus a 10% rent-drift buffer, unused
refundable portion is refunded) into the envelope XDR, signs, wraps it in a
fee bump paid by the same account, and submits. Fee charged for the upload
was 3,457.39 XLM of valueless testnet XLM from Friendbot, below the quote
because the unused refundable rent came back.

Alternatives checked and ruled out:

- WASM size: the release profile was already maximal (`opt-level = "z"`,
  `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = "symbols"`,
  `debug = 0`). `strip = true` rebuilds to the identical 18,259 bytes and
  hash. `overflow-checks = false` is refused by the Stellar CLI safety check
  ("overflow-checks is not enabled for profile release"), so it stays on.
  Section sizes: code 11,049 bytes, contractspecv0 5,451 bytes, data 879,
  exports 209, the rest small. Even deleting the whole spec section would
  leave the upload near 2,800 XLM at current rent, still about 6.5x over the
  cap, so size was never the blocker. Contract tests stay 16/16.
- Shorter initial TTL: there is no TTL option on `stellar contract upload` or
  `stellar contract deploy` (checked `--help`, stellar CLI 30.1.0), and the
  protocol charges at least the minimum persistent TTL (about 120 days) of
  rent on entry creation, so a short-TTL upload is not available.
- Paying less than the simulation quote: the refundable (rent) portion must
  be covered up front or the tx fails with `insufficient_refundable_fee`, as
  the two earlier capped attempts showed.
- A different RPC endpoint cannot change this: rent is priced from network
  state, not by the RPC provider.

App wiring note: the web app should read the testnet contract ID above in
`web/lib/onchain.ts` (currently the futurenet proof). That UI change is
handled separately from this deployment record.

## Stellar futurenet, interim live proof

Full loop proven live on futurenet 22 Dec 2026 earlier the same day, before
the CAP-66 fee-bump route landed the testnet deploy above. Testnet is the
submission network; futurenet remains a second live proof. Reproduce:
`NETWORK=futurenet make demo`. Full record: `scripts/deployment-futurenet.json`.

- Contract: `CDZXXNBLL7JN7VBIBYTRFXQNTO7Q44XIEVYNCZXFGC6X4U5HCNSSUSQK`
  https://stellar.expert/explorer/futurenet/contract/CDZXXNBLL7JN7VBIBYTRFXQNTO7Q44XIEVYNCZXFGC6X4U5HCNSSUSQK
- Upload WASM tx: `140cc7272f320397b4994a70a88b896fd9d136106687deb354d06f36badf7a64`
- Deploy tx: `1245df9a4953c82e51f2c2766247aefea89283a17d99503e729f58f98da302f3`
- Create challenge tx: `31eded894cb6aa0c6b6cadc97785f10c2f48b9ca0f8355f8456c51cf3162224e`
- Join txs: ada `da980fb6…`, sam `d542b3f0…`, presh `fd22a680…`, king `870ed107…`
  (contract balance after joins verified: 800,000,000 stroops = 80 XLM pot)
- 10 check-in + 10 referee-confirm txs (full hashes in the JSON record);
  king checked in period 0 then flaked periods 1-2
- Mark-failed tx: `f309f9438902c54b366dcef7c17ac1b396f63f44fef7c21fa379544bca6aa812`
- Settle tx: `b192c7a9578bf0fa82cc22ecd98b79dd6f9118fbc0dcbcd42e18d369cc63224a`
- Result verified by balances: 3 finishers ≈ +6.65 XLM net each (20 stake back
  + 6.666… share of king's forfeit, minus tx fees), king −20 XLM,
  charity +2 stroops dust, contract balance 0.

## Railway (web app)

- Project: `forfeit-stellar` (`11a811ac-7339-435c-b55b-b7aea8b6ec90`)
- Environment: `production` (`f1e3155a-812f-4118-8903-41df9dafde52`)
- Service: `web` (`84fd89a9-b1e8-44b9-8836-49c6ffbe393f`)
- Live URL: https://web-production-7b601819.up.railway.app
- Source: GitHub repo `Okiki3/forfeit-stellar` @ `main`, root directory `/web`,
  auto-deploy on push (connected 22 Dec 2026; first deployment `c684d523` from commit `c8221f85`)

## Demo keys

Generated per run into `scripts/.demo-keys*.json` (gitignored, valueless
testnet/futurenet only). Never commit them; never reuse on mainnet.
