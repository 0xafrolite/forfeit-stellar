# Forfeit: deployment record

_Last updated: 22 Dec 2026, 14:53 UTC. Testnet is the target; no mainnet without founder
approval after the MVP is fully functional._

## GitHub

- Repo: https://github.com/Okiki3/forfeit-stellar (public, created by owner
  22 Dec 2026 and selected for the Muse GitHub integration)
- Pushes are snapshot commits via the GitHub connector; local git history is
  also kept in this directory.

## Stellar testnet, BLOCKED by rent fees (22 Dec 2026)

- Contract ID: _pending, deploy currently impossible, see below_
- WASM: `contracts/forfeit/target/wasm32v1-none/release/forfeit.wasm`,
  18,259 bytes, sha256 `7fa8120bad6e7a86c318cb80ec54edc60e187ecebb34a0a6898096c640d3ad99`
  (build with `stellar contract build`; plain cargo build is refused by
  soroban-sdk 30's build script)
- Evidence: `simulateTransaction` for `uploadContractWasm` on testnet quotes
  `minResourceFee = 36,279,526,781` stroops ≈ **3,674 XLM**, above the
  4,294,967,295-stroop (~429.5 XLM) transaction fee cap.
  **Re-checked 22 Dec 2026, 14:53 UTC** (simulate only, throwaway
  friendbot-funded account, no transaction submitted; testnet ledger
  6,385,511): `minResourceFee = 38,228,334,596` stroops ≈ **3,822.83 XLM** -
  still ~8.9× over the cap, and higher than the earlier quote. Two capped attempts
  (300 XLM and ~429 XLM resource fee) failed on-chain with
  `insufficient_refundable_fee`:
  - `ba932401b4a55880f82f45c9076a79586758d65062090828ce63c609cedcb2b8`
  - `1656496e3ffe651ea4f746247032ee0650783ae27533a04b8eb89092616cb06f`
- Same upload simulates at ~24.6 XLM on mainnet and ~1.4 XLM on futurenet, so
  this is testnet state-rent pricing (rent is priced from a state-size window
  that resamples periodically), not a contract problem.
- Plan: re-simulate periodically and deploy to testnet as soon as the quoted
  fee fits under the cap. Reproduce/check with `make demo` (defaults to
  testnet; it will fail fast at upload while the rate is this high).

## Stellar futurenet, interim live proof

Full loop proven live on futurenet 22 Dec 2026 while testnet rent is
prohibitive. This is **not** the hackathon submission network; it proves the
deployed contract and demo script end to end. Reproduce:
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
