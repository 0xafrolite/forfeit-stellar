# Forfeit — deployment record

_Last updated: 22 Dec 2026. Testnet is the target; no mainnet without founder
approval after the MVP is fully functional._

## GitHub

- Repo: https://github.com/Okiki3/forfeit-stellar (public, created by owner
  22 Dec 2026 and selected for the Muse GitHub integration)
- Pushes are snapshot commits via the GitHub connector; local git history is
  also kept in this directory.

## Stellar testnet — BLOCKED by rent fees (22 Dec 2026)

- Contract ID: _pending — deploy currently impossible, see below_
- WASM: `contracts/forfeit/target/wasm32v1-none/release/forfeit.wasm`,
  18,259 bytes, sha256 `7fa8120bad6e7a86c318cb80ec54edc60e187ecebb34a0a6898096c640d3ad99`
  (build with `stellar contract build`; plain cargo build is refused by
  soroban-sdk 30's build script)
- Evidence: `simulateTransaction` for `uploadContractWasm` on testnet quotes
  `minResourceFee = 36,279,526,781` stroops ≈ **3,674 XLM**, above the
  4,294,967,295-stroop (~429.5 XLM) transaction fee cap. Two capped attempts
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

## Stellar futurenet — interim live proof

Full loop runs live on futurenet while testnet rent is prohibitive. This is
**not** the hackathon submission network; it proves the deployed contract and
demo script end to end. Latest run record: `scripts/deployment-futurenet.json`
(contract ID + every tx hash). Reproduce: `NETWORK=futurenet make demo`.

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
