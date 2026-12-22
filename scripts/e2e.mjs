#!/usr/bin/env node
/**
 * Forfeit: end to end proof on Stellar TESTNET only.
 *
 * Deploys a fresh contract (constructor fixes owner, charity pool wallet
 * and the native XLM SAC asset), then runs scripted scenarios with fresh
 * Friendbot accounts and short periods:
 *   a. Split ending: 4 stake, 3 finish, 1 flakes. Settle pays only the
 *      charity dust; finishers pull exact shares with claim().
 *   b. Charity ending: settle pays the forfeit to charity exact,
 *      finishers claim their stake back exact.
 *   c. Nobody finishes: settle pays the whole pot to charity exact,
 *      claims are rejected.
 *   d. Cancel before start: cancel pays nobody, every participant
 *      claims an exact refund.
 *   e. Leave before start: exact refund, then cancel plus refund claim
 *      for who remains; the leaver cannot claim.
 *   f. Late join rejected.  g. Non-referee confirm rejected, referee works.
 *   h. Non-owner set_charity_wallet rejected, owner succeeds (same wallet).
 *   i. Double join and referee join rejected.
 *   j. Settle too early and claim before settle rejected, second settle
 *      pays nothing again, double claim and non-finisher claim rejected.
 *   k. Over-cap viral challenge: 60 participants by default (past the
 *      old 50 cap), creator participates, 40 finish, O(1) settle pays
 *      charity dust, 40 exact pull claims, paginated participant reads.
 *      Env: E2E_BIG_PARTICIPANTS sets the count (default 60, minimum
 *      60, maximum 200); E2E_SKIP_BIG=1 skips scenario k only.
 *   l. Dispute reopen inside scenario a: two of the four participants
 *      flag a finisher's confirmed proof (threshold 2), duplicate and
 *      own-proof flags are rejected, the check-in reopens as disputed
 *      (finisher count drops, pending rises), settle after the end is
 *      blocked for the review grace period, and the referee uphold
 *      restores the finisher before scenario a settles as scripted.
 *
 * There is no participant cap in the contract: join, leave, settle,
 * cancel and claim are O(1) per participant, and participant reads
 * are paginated (get_participants_page, page size capped at 100).
 *
 * Balance proofs are exact to the stroop: settle and cancel are paid for
 * by a separate settler or creator account, and leave and the small
 * scenario claims are fee sponsored by the settler (the participant
 * only signs the Soroban auth entry), so recipient deltas carry no fee
 * deduction. In scenario k the creator claim is fee sponsored
 * and the other finishers claim from their own accounts in parallel and the exact amount is proven by the claim return value
 * plus the contract and charity balance deltas. The contract balance is
 * tracked before and after every scenario and must return to baseline.
 *
 * Expected-fail calls that the contract itself rejects are proven by
 * simulation (the simulation error must name the expected contract error
 * code) and are not submitted. Auth-only rejections (non-referee confirm,
 * non-owner set_charity_wallet) cannot be proven by simulation, because
 * simulation assumes the required auth entry will be signed; those are
 * submitted signed only by the attacker and must fail on-chain, after
 * asserting from simulation that the required auth address is the
 * referee or owner respectively.
 *
 * Funding note: the constructor extends the instance and code entries to
 * the maximum TTL, so on testnet the deploy simulation quotes a resource
 * fee of roughly 210k XLM (state rent for the code entry, quote grows
 * with WASM size and testnet rent), far above
 * one Friendbot account. The script therefore pools 32 extra Friendbot
 * accounts into the fresh deployer before deploying. This is testnet
 * only and the pooled XLM is valueless. The reused owner only pays the
 * small set_charity_wallet fee afterwards.
 *
 * Owner and charity keys are reused from scripts/.demo-keys.json when
 * present, so the public charity pool wallet stays the same. Fresh
 * scenario keys go to scripts/.demo-keys-e2e.json (gitignored,
 * testnet-only, valueless). Every tx hash and assertion is recorded in
 * scripts/e2e-results.json. scripts/deployment.json is only updated if
 * every scenario passes (or k is explicitly skipped). NEVER point this at mainnet: the network is
 * hardcoded to testnet below.
 *
 * PUBLIC LIST WARNING: this script deploys a FRESH contract and its
 * scenario challenges are titled "E2E ...". If that contract becomes
 * the live site contract, the discovery API hides E2E titles from
 * the public Challenges list, but the list will be empty until real
 * challenges exist. Always run `node scripts/seed-live.mjs` after
 * pointing the site at a fresh E2E contract so judges see proper
 * challenge names, never spam test names.
 *
 * Usage: node e2e.mjs [path-to-forfeit.wasm]
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  authorizeEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

const HERE = dirname(fileURLToPath(import.meta.url));
const RPC_URL = 'https://soroban-testnet.stellar.org';
const FRIENDBOT = 'https://friendbot.stellar.org';
const NETWORK = Networks.TESTNET;
const XLM_SAC = Asset.native().contractId(NETWORK);
const EXPECTED_XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
if (XLM_SAC !== EXPECTED_XLM_SAC) throw new Error(`Unexpected XLM SAC ${XLM_SAC}, refusing to run`);
const PERIOD_SECS = 30;
const UINT32_MAX = 4294967295n;
// Scenario k (over-cap viral challenge) runs by default with 60
// participants. E2E_SKIP_BIG=1 skips it; E2E_BIG_PARTICIPANTS raises
// the count up to 200. Below 60 would not prove the old cap is gone.
const SKIP_BIG = process.env.E2E_SKIP_BIG === '1';
const BIG_PARTICIPANTS = Number(process.env.E2E_BIG_PARTICIPANTS || 60);
if (!SKIP_BIG && (!Number.isInteger(BIG_PARTICIPANTS) || BIG_PARTICIPANTS < 60 || BIG_PARTICIPANTS > 200)) {
  throw new Error(`E2E_BIG_PARTICIPANTS must be an integer from 60 to 200, got ${process.env.E2E_BIG_PARTICIPANTS}`);
}

const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const txLink = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;

// ---------------------------------------------------------------- results
const results = {
  network: 'testnet',
  rpc: RPC_URL,
  xlmSac: XLM_SAC,
  startedAt: new Date().toISOString(),
  status: 'running',
  contractId: null,
  owner: null,
  charityWallet: null,
  ownerCharityKeysReused: null,
  wasm: null,
  accounts: {},
  txs: [],
  scenarios: {},
  summary: [],
  bigScenario: { skipped: SKIP_BIG, participants: SKIP_BIG ? 0 : BIG_PARTICIPANTS },
};
for (const key of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']) {
  results.scenarios[key] = { status: 'pending', txHashes: [], assertions: [], notes: [] };
}
function writeResults() {
  writeFileSync(join(HERE, 'e2e-results.json'), JSON.stringify(results, null, 2));
}
function recordTx(scenario, label, hash, status) {
  results.txs.push({ scenario, label, hash, status, link: txLink(hash) });
  if (scenario && results.scenarios[scenario]) results.scenarios[scenario].txHashes.push(hash);
  writeResults();
}
function assertEq(scenario, name, actual, expected) {
  const a = String(actual);
  const e = String(expected);
  const pass = a === e;
  results.scenarios[scenario].assertions.push({ name, expected: e, actual: a, pass });
  log(`${pass ? 'PASS' : 'FAIL'} [${scenario}] ${name}: actual ${a}, expected ${e}`);
  writeResults();
  if (!pass) throw new Error(`Assertion failed [${scenario}] ${name}: actual ${a}, expected ${e}`);
}
function assertTrue(scenario, name, cond, detail = '') {
  results.scenarios[scenario].assertions.push({ name, expected: 'true', actual: String(cond), detail, pass: !!cond });
  log(`${cond ? 'PASS' : 'FAIL'} [${scenario}] ${name} ${detail}`);
  writeResults();
  if (!cond) throw new Error(`Assertion failed [${scenario}] ${name} ${detail}`);
}
function note(scenario, text) {
  results.scenarios[scenario].notes.push(text);
  log(`[${scenario}] ${text}`);
  writeResults();
}
// Run independent transactions (different source accounts) in bounded
// parallel batches, so 60 joins or claims do not swamp the RPC.
async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  }
  return out;
}

// ---------------------------------------------------------------- helpers
function findWasm() {
  if (process.argv[2]) return process.argv[2];
  if (process.env.WASM_PATH) return process.env.WASM_PATH;
  const roots = [
    join(HERE, '..', 'contracts', 'forfeit', 'target', 'wasm32v1-none', 'release'),
    join(HERE, '..', 'contracts', 'forfeit', 'target', 'wasm32-unknown-unknown', 'release'),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const hit = readdirSync(root).find((f) => f.endsWith('.wasm'));
    if (hit) return join(root, hit);
  }
  throw new Error('Contract WASM not found. Build it first (stellar contract build) or pass path as arg.');
}

async function fund(kp, label) {
  try {
    await server.getAccount(kp.publicKey());
    log(`reuse existing funded ${label} ${kp.publicKey()}`);
    return;
  } catch {
    // Not on-chain yet, use Friendbot.
  }
  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(`${FRIENDBOT}/?addr=${kp.publicKey()}`);
    if (res.ok) {
      log(`funded ${label} ${kp.publicKey()}`);
      return;
    }
    const body = await res.text();
    if (attempt === 6) throw new Error(`Friendbot failed for ${label}: ${res.status} ${body}`);
    log(`friendbot retry ${attempt} for ${label} after ${res.status}`);
    await sleep(5000 * attempt);
  }
}

const call = (contractId, fn, args) =>
  Operation.invokeContractFunction({ contract: contractId, function: fn, args });
const addr = (pub) => new Address(pub).toScVal();
const u64 = (n) => nativeToScVal(BigInt(n), { type: 'u64' });
const u32 = (n) => nativeToScVal(n, { type: 'u32' });
const i128 = (n) => nativeToScVal(BigInt(n), { type: 'i128' });
const str = (s) => nativeToScVal(s, { type: 'string' });
const mode = (m) => u32(m); // SettlementMode: Split = 0, Charity = 1
const proofHash = (s) => xdr.ScVal.scvBytes(createHash('sha256').update(s).digest());

function authEntryAddress(entry) {
  const cred = entry?.credentials;
  if (!cred) return null;
  if (typeof cred === 'string') return null; // source-account credentials
  const raw =
    cred.addressV2?.address ?? cred.address_v2?.address ?? cred.address?.address ?? cred.address;
  if (typeof raw === 'string') return raw;
  if (raw) {
    try {
      return Address.fromScAddress(raw).toString();
    } catch {
      return null;
    }
  }
  return null;
}

async function buildTx(sourceKp, operation) {
  const account = await server.getAccount(sourceKp.publicKey());
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(operation)
    .setTimeout(180)
    .build();
}

/**
 * Simulation resources are exact for the state at simulation time. A
 * concurrent tx touching the same entries (parallel joins) can grow the
 * write bytes past the simulated amount and fail the budget check, so
 * buffer instructions and read/write bytes as well as the fee.
 */
function bufferedSorobanData(sim, resourceFee, scaleNum, scaleDen) {
  const data = sim.transactionData.build();
  const r = data.resources;
  const scale = (n, add) => Math.ceil((Number(n) * scaleNum) / scaleDen) + add;
  return new SorobanDataBuilder(data)
    .setResources(scale(r.instructions, 100000), scale(r.diskReadBytes, 10000), scale(r.writeBytes, 10000))
    .setResourceFee(resourceFee)
    .build();
}

/**
 * Build, simulate, assemble, sign, send, wait. Options:
 *   authSigners: keypairs that sign Soroban auth entries (fee sponsorship:
 *     the tx source pays, someone else authorises the contract call).
 *   allowFail: return the failed outcome instead of throwing (used to
 *     prove auth rejections on-chain).
 */
async function invokeOnce(sourceKp, operation, label, scenario, opts = {}) {
  const tx = await buildTx(sourceKp, operation);
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label} simulation failed: ${sim.error}`);
  }
  let signedAuth = null;
  if (opts.authSigners?.length && sim.result?.auth?.length) {
    signedAuth = [];
    for (const entry of sim.result.auth) {
      const entryAddr = authEntryAddress(entry);
      const signer = opts.authSigners.find((k) => k.publicKey() === entryAddr);
      signedAuth.push(
        signer
          ? await authorizeEntry(entry, signer, sim.latestLedger + 200, NETWORK)
          : entry,
      );
    }
  }
  const minResourceFee = BigInt(sim.minResourceFee);
  // Buffer the resource fee: TTL-extending calls (set_charity_wallet bumps
  // the instance and code entries to maximum TTL) need more rent by the
  // time the tx lands than simulation quoted, and an exact-fee tx fails
  // with a refundable-fee budget error. The unused refundable portion is
  // returned by the network.
  const bufferedResourceFee = minResourceFee * 2n + 2000000n;
  let prepared;
  if (bufferedResourceFee + BigInt(BASE_FEE) <= UINT32_MAX) {
    const bufferedData = bufferedSorobanData(sim, bufferedResourceFee, 2, 1);
    const builder = TransactionBuilder.cloneFrom(tx, {
      fee: BASE_FEE, // base fee only; sorobanData resourceFee is added by the builder
      sorobanData: bufferedData,
      networkPassphrase: NETWORK,
    });
    const invokeOp = tx.operations[0];
    builder.clearOperations();
    builder.addOperation(
      Operation.invokeHostFunction({
        source: invokeOp.source,
        func: invokeOp.func,
        auth: signedAuth ?? (invokeOp.auth?.length > 0 ? invokeOp.auth : sim.result.auth),
      }),
    );
    prepared = builder.build();
    prepared.sign(sourceKp);
  } else {
    // CAP-66 fee bump, same approach as demo.mjs: the WASM upload resource
    // fee on testnet exceeds the uint32 inner tx fee cap.
    const resourceFee = (minResourceFee * 110n) / 100n;
    log(
      `${label}: minResourceFee ${minResourceFee} stroops exceeds uint32 cap, ` +
        `wrapping in fee-bump tx (resourceFee with 10% buffer: ${resourceFee})`,
    );
    const zeroedData = bufferedSorobanData(sim, 0, 11, 10);
    const builder = TransactionBuilder.cloneFrom(tx, {
      fee: BASE_FEE,
      sorobanData: zeroedData,
      networkPassphrase: NETWORK,
    });
    // Restore the operation with the simulation auth entries. This matters
    // for create-contract deploys as well as contract calls: dropping the
    // auth entry makes the host reject the call as unauthorized.
    if (tx.operations[0].type === 'invokeContractFunction' || tx.operations[0].type === 'invokeHostFunction') {
      const invokeOp = tx.operations[0];
      builder.clearOperations();
      builder.addOperation(
        Operation.invokeHostFunction({
          source: invokeOp.source,
          func: invokeOp.func,
          auth: signedAuth ?? (invokeOp.auth?.length > 0 ? invokeOp.auth : sim.result.auth),
        }),
      );
    }
    const inner = builder.build();
    const envelope = inner.toEnvelope();
    envelope.value.tx.ext.value.resourceFee = resourceFee;
    const patchedInner = new Transaction(envelope, NETWORK);
    patchedInner.sign(sourceKp);
    prepared = TransactionBuilder.buildFeeBumpTransaction(sourceKp.publicKey(), BASE_FEE, patchedInner, NETWORK);
    prepared.sign(sourceKp);
  }
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') {
    recordTx(scenario, label, sent.hash, 'SEND_ERROR');
    if (opts.allowFail) {
      log(`${label}: rejected at send, hash ${sent.hash}`);
      return { hash: sent.hash, status: 'SEND_ERROR', returnValue: null, sim };
    }
    throw new Error(`${label} send failed: ${JSON.stringify(sent.errorResult)}`);
  }
  let got = await server.getTransaction(sent.hash);
  for (let i = 0; i < 60 && got.status === 'NOT_FOUND'; i++) {
    await sleep(2000);
    got = await server.getTransaction(sent.hash);
  }
  recordTx(scenario, label, sent.hash, got.status);
  log(`${label}: ${got.status} ${sent.hash} ${txLink(sent.hash)}`);
  if (got.status !== 'SUCCESS' && !opts.allowFail) {
    const diag = (got.diagnosticEventsXdr ?? [])
      .map((ev) => {
        try {
          return JSON.stringify(ev, (key, v) => (typeof v === 'bigint' ? String(v) : v));
        } catch {
          return '';
        }
      })
      .filter((t) => t.includes('error'))
      .slice(0, 2)
      .join(' ');
    throw new Error(`${label} tx ${sent.hash} ended ${got.status} ${diag.slice(0, 600)}`);
  }
  return {
    hash: sent.hash,
    status: got.status,
    returnValue: got.returnValue ? scValToNative(got.returnValue) : null,
    sim,
  };
}

/**
 * Concurrent joins to one challenge assign participant indexes from the
 * shared count, so a tx simulated before a sibling join lands can write
 * an index key outside its footprint and fail with exceeded_limit. That
 * is contention, not a contract rejection: resimulate and retry.
 */
async function invoke(sourceKp, operation, label, scenario, opts = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await invokeOnce(sourceKp, operation, label, scenario, opts);
    } catch (err) {
      const contention = /exceeded_limit|outside of the footprint/.test(String(err?.message ?? err));
      if (!contention || opts.allowFail || attempt >= 8) throw err;
      log(`${label}: footprint contention on attempt ${attempt}, resimulating`);
      await sleep(1500 * attempt);
    }
  }
}

/** Prove a contract-level rejection by simulation, without submitting. */
async function simulateExpectError(sourceKp, operation, label, scenario, expectedCode, errorName) {
  const tx = await buildTx(sourceKp, operation);
  const sim = await server.simulateTransaction(tx);
  const isErr = rpc.Api.isSimulationError(sim);
  const errText = isErr ? String(sim.error) : '';
  note(scenario, `${label}: proven by simulation only, not submitted. Simulation error: ${errText.slice(0, 300)}`);
  assertTrue(scenario, `${label} simulation rejected`, isErr, errText.slice(0, 200));
  assertTrue(
    scenario,
    `${label} error is ${errorName} (code ${expectedCode})`,
    new RegExp(`#${expectedCode}\\b`).test(errText) || errText.includes(errorName),
    errText.slice(0, 200),
  );
  return errText;
}

/**
 * Prove an auth-only rejection: simulation must show the required auth
 * address is someone other than the attacker, then a tx signed only by
 * the attacker must fail.
 */
async function submitExpectAuthFail(attackerKp, operation, label, scenario, requiredAuthPub) {
  const tx = await buildTx(attackerKp, operation);
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label}: simulation unexpectedly errored: ${sim.error}`);
  }
  const required = (sim.result?.auth ?? []).map((entry) => authEntryAddress(entry) ?? '(source account)');
  note(
    scenario,
    `${label}: simulation succeeds only assuming auth from ${required.join(', ')}; ` +
      `submitting signed only by attacker ${attackerKp.publicKey()} must fail on-chain.`,
  );
  assertTrue(
    scenario,
    `${label} requires auth from ${requiredAuthPub}`,
    required.includes(requiredAuthPub),
    `required: ${required.join(', ')}`,
  );
  const res = await invoke(attackerKp, operation, label, scenario, { allowFail: true });
  assertTrue(scenario, `${label} rejected on-chain`, res.status !== 'SUCCESS', `status ${res.status} hash ${res.hash}`);
  return res;
}

let dummyKp = null;
async function balance(pub) {
  const tx = await buildTx(dummyKp, call(XLM_SAC, 'balance', [addr(pub)]));
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`balance sim failed for ${pub}: ${sim.error}`);
  return BigInt(scValToNative(sim.result.retval));
}
async function balances(pubs) {
  const vals = await Promise.all(pubs.map((p) => balance(p)));
  return Object.fromEntries(pubs.map((p, i) => [p, vals[i]]));
}
async function readCall(contractId, fn, args = []) {
  const tx = await buildTx(dummyKp, call(contractId, fn, args));
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn} sim failed: ${sim.error}`);
  return scValToNative(sim.result.retval);
}
const delta = (before, after, pub) => after[pub] - before[pub];

async function waitUntil(ts, label) {
  // Wait on ledger close time, not local clock: the latest ledger lags
  // local time by a few seconds, and contract time checks use ledger time.
  for (;;) {
    const latest = await server.getLatestLedger();
    const closeTime = Number(latest.closeTime);
    if (closeTime >= ts) {
      log(`ledger time ${closeTime} reached ${label} (${ts})`);
      return;
    }
    log(`waiting for ${label}: ledger time ${closeTime}, target ${ts}`);
    await sleep(Math.min(10000, Math.max(2000, (ts - closeTime) * 1000)));
  }
}

// ---------------------------------------------------------------- main
async function main() {
  const wasmPath = findWasm();
  const wasm = readFileSync(wasmPath);
  const wasmHashHex = createHash('sha256').update(wasm).digest('hex');
  results.wasm = { path: wasmPath, sizeBytes: wasm.length, sha256: wasmHashHex };
  log(`WASM ${wasmPath} (${wasm.length} bytes) sha256 ${wasmHashHex}`);
  log(`XLM SAC (testnet) ${XLM_SAC}`);

  // Owner and charity: reuse persisted keys so the public charity pool
  // wallet stays the same. Generate only if not persisted.
  const demoKeysFile = join(HERE, '.demo-keys.json');
  const saved = existsSync(demoKeysFile) ? JSON.parse(readFileSync(demoKeysFile, 'utf8')) : {};
  let owner;
  let charity;
  if (saved.owner?.secret && saved.charity?.secret) {
    owner = Keypair.fromSecret(saved.owner.secret);
    charity = Keypair.fromSecret(saved.charity.secret);
    results.ownerCharityKeysReused = true;
    log('reusing persisted owner and charity keys from scripts/.demo-keys.json');
  } else {
    owner = Keypair.random();
    charity = Keypair.random();
    results.ownerCharityKeysReused = false;
    log('WARNING: owner/charity keys were not persisted, generated fresh ones');
  }
  results.owner = owner.publicKey();
  results.charityWallet = charity.publicKey();
  log(`owner ${owner.publicKey()}`);
  log(`charity pool wallet ${charity.publicKey()}`);

  // Fresh scenario accounts.
  const freshRoles = [
    'deployer', 'creator', 'referee', 'settler', 'attacker', 'lateJoiner',
    'a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'c1', 'c2',
    'd1', 'd2', 'd3', 'e1', 'e2',
  ];
  const k = { owner, charity };
  for (const r of freshRoles) k[r] = Keypair.random();
  writeFileSync(
    join(HERE, '.demo-keys-e2e.json'),
    JSON.stringify(
      Object.fromEntries(freshRoles.map((r) => [r, { publicKey: k[r].publicKey(), secret: k[r].secret() }])),
      null,
      2,
    ),
  );
  log('fresh e2e keys written to scripts/.demo-keys-e2e.json (gitignored, testnet-only)');
  for (const r of ['owner', 'charity', ...freshRoles]) results.accounts[r] = k[r].publicKey();
  dummyKp = k.settler;
  writeResults();

  await fund(owner, 'owner');
  await fund(charity, 'charity');
  for (let i = 0; i < freshRoles.length; i += 5) {
    await Promise.all(freshRoles.slice(i, i + 5).map((r) => fund(k[r], r)));
  }

  // Pool extra Friendbot accounts into the deployer: the constructor TTL
  // extension makes the testnet deploy resource fee roughly 210k XLM.
  const poolRoles = Array.from({ length: 32 }, (_, i) => `pool${i + 1}`);
  for (const r of poolRoles) k[r] = Keypair.random();
  writeFileSync(
    join(HERE, '.demo-keys-e2e.json'),
    JSON.stringify(
      Object.fromEntries(
        [...freshRoles, ...poolRoles].map((r) => [r, { publicKey: k[r].publicKey(), secret: k[r].secret() }]),
      ),
      null,
      2,
    ),
  );
  for (const r of poolRoles) results.accounts[r] = k[r].publicKey();
  results.fundingPool = {
    count: poolRoles.length,
    perAccountXlm: 9990,
    destination: k.deployer.publicKey(),
    reason: 'Constructor extends instance and code entries to maximum TTL; testnet deploy resource fee quotes roughly 142k XLM, above one Friendbot account.',
  };
  writeResults();
  for (let i = 0; i < poolRoles.length; i += 6) {
    await Promise.all(poolRoles.slice(i, i + 6).map((r) => fund(k[r], r)));
  }
  async function poolPayment(role) {
    const tx = await buildTx(
      k[role],
      Operation.payment({ destination: k.deployer.publicKey(), asset: Asset.native(), amount: '9990' }),
    );
    tx.sign(k[role]);
    const sent = await server.sendTransaction(tx);
    if (sent.status === 'ERROR') throw new Error(`pool payment ${role} send failed: ${JSON.stringify(sent.errorResult)}`);
    let got = await server.getTransaction(sent.hash);
    for (let i = 0; i < 60 && got.status === 'NOT_FOUND'; i++) {
      await sleep(2000);
      got = await server.getTransaction(sent.hash);
    }
    recordTx(null, `pool funding ${role} to deployer`, sent.hash, got.status);
    if (got.status !== 'SUCCESS') throw new Error(`pool payment ${role} ended ${got.status}`);
    log(`pool payment ${role}: ${sent.hash}`);
  }
  for (let i = 0; i < poolRoles.length; i += 6) {
    await Promise.all(poolRoles.slice(i, i + 6).map((r) => poolPayment(r)));
  }
  const deployerBalance = await balance(k.deployer.publicKey());
  results.deployerBalanceBeforeDeployStroops = String(deployerBalance);
  log(`deployer balance before deploy: ${deployerBalance} stroops`);
  if (deployerBalance < 175000n * 10000000n) {
    throw new Error(`Deployer balance ${deployerBalance} stroops is below the 175000 XLM needed for upload plus deploy rent`);
  }
  writeResults();

  // Deploy fresh contract. A fresh deployer pays the upload rent so the
  // reused owner account is not drained; constructor owner is still the
  // persisted owner and charity is still the public pool wallet.
  const upload = await invoke(k.deployer, Operation.uploadContractWasm({ wasm }), 'upload wasm', null);
  const deploy = await invoke(
    k.deployer,
    Operation.createCustomContract({
      address: new Address(k.deployer.publicKey()),
      wasmHash: createHash('sha256').update(wasm).digest(),
      salt: randomBytes(32),
      constructorArgs: [addr(owner.publicKey()), addr(charity.publicKey()), addr(XLM_SAC)],
    }),
    'deploy contract',
    null,
  );
  const contractId = deploy.returnValue;
  results.contractId = contractId;
  results.uploadTx = upload.hash;
  results.deployTx = deploy.hash;
  log(`CONTRACT ID ${contractId}`);
  log(`https://stellar.expert/explorer/testnet/contract/${contractId}`);
  writeResults();

  // Constructor state reads.
  assertEq('h', 'get_owner is persisted owner', await readCall(contractId, 'get_owner'), owner.publicKey());
  assertEq('h', 'get_charity_wallet is public pool wallet', await readCall(contractId, 'get_charity_wallet'), charity.publicKey());
  assertEq('h', 'get_asset is XLM SAC fixed at deploy', await readCall(contractId, 'get_asset'), XLM_SAC);
  assertEq('a', 'contract balance baseline is 0', await balance(contractId), 0n);

  // h: non-owner set_charity_wallet rejected, owner succeeds with same wallet.
  await submitExpectAuthFail(
    k.attacker,
    call(contractId, 'set_charity_wallet', [addr(k.attacker.publicKey())]),
    'set_charity_wallet by non-owner (must fail)',
    'h',
    owner.publicKey(),
  );
  assertEq('h', 'charity wallet unchanged after attack', await readCall(contractId, 'get_charity_wallet'), charity.publicKey());
  const charityBeforeSet = await balance(charity.publicKey());
  const setCharity = await invoke(
    owner,
    call(contractId, 'set_charity_wallet', [addr(charity.publicKey())]),
    'set_charity_wallet by owner (same wallet)',
    'h',
  );
  results.setCharityWalletTx = setCharity.hash;
  assertEq('h', 'charity wallet still same after owner set', await readCall(contractId, 'get_charity_wallet'), charity.publicKey());
  assertEq('h', 'charity balance unchanged by owner set', await balance(charity.publicKey()), charityBeforeSet);
  results.scenarios.h.status = 'pass';

  // ------------------------------------------------ a, b, c overlapping
  const stakeA = 100000001n; // 10 XLM + 1 stroop, pot 400000004, dust 2
  const stakeB = 70000003n; // 7 XLM + 3 stroops
  const stakeC = 50000001n; // 5 XLM + 1 stroop
  const potA = stakeA * 4n;
  const potB = stakeB * 3n;
  const potC = stakeC * 2n;
  const shareA = potA / 3n;
  const dustA = potA - shareA * 3n;

  const startABC = Math.floor(Date.now() / 1000) + 90;
  const endABC = startABC + PERIOD_SECS; // 1 period, 1 required check-in
  async function createChallenge(scenario, title, stake, start, modeVal, periodSecs = PERIOD_SECS) {
    const res = await invoke(
      k.creator,
      call(contractId, 'create_challenge', [
        addr(k.creator.publicKey()),
        addr(k.referee.publicKey()),
        str(title),
        i128(stake),
        u64(start),
        u64(periodSecs),
        u32(1),
        u32(1),
        mode(modeVal),
      ]),
      `create_challenge ${title}`,
      scenario,
    );
    log(`challenge ${title} id ${res.returnValue} start ${start} end ${start + periodSecs}`);
    return res.returnValue;
  }
  const idA = await createChallenge('a', 'E2E split ending', stakeA, startABC, 0);
  const idB = await createChallenge('b', 'E2E charity ending', stakeB, startABC, 1);
  const idC = await createChallenge('c', 'E2E nobody finishes', stakeC, startABC, 0);

  const joinChallenge = (scenario, id, role) =>
    invoke(k[role], call(contractId, 'join', [u64(id), addr(k[role].publicKey())]), `join ${role} challenge ${id}`, scenario);
  // Pull payment with the settler paying the fee and the participant
  // signing only the auth entry, so the recipient delta is exact.
  // Sequential use only: parallel sponsored claims would collide on
  // the settler sequence number. Scenario k claims from each
  // finisher account instead and proves the amount by return value.
  const claimSponsored = (scenario, id, role) =>
    invoke(
      k.settler,
      call(contractId, 'claim', [u64(id), addr(k[role].publicKey())]),
      `claim ${role} challenge ${id} (settler pays fee)`,
      scenario,
      { authSigners: [k[role]] },
    );
  await Promise.all([
    joinChallenge('a', idA, 'a1'), joinChallenge('a', idA, 'a2'), joinChallenge('a', idA, 'a3'), joinChallenge('a', idA, 'a4'),
    joinChallenge('b', idB, 'b1'), joinChallenge('b', idB, 'b2'), joinChallenge('b', idB, 'b3'),
    joinChallenge('c', idC, 'c1'), joinChallenge('c', idC, 'c2'),
  ]);
  assertEq('a', 'contract balance after a+b+c joins equals summed pots', await balance(contractId), potA + potB + potC);

  // i: double join rejected (before start, simulation proof).
  await simulateExpectError(
    k.a1,
    call(contractId, 'join', [u64(idA), addr(k.a1.publicKey())]),
    'double join a1',
    'i',
    4,
    'AlreadyJoined',
  );
  await simulateExpectError(
    k.referee,
    call(contractId, 'join', [u64(idA), addr(k.referee.publicKey())]),
    'referee join',
    'i',
    6,
    'RefereeCannotJoin',
  );
  results.scenarios.i.status = 'pass';

  // j (first half): settle too early rejected (before end, simulation proof).
  await simulateExpectError(
    k.settler,
    call(contractId, 'settle', [u64(idA)]),
    'settle before end',
    'j',
    16,
    'SettlementTooEarly',
  );
  await simulateExpectError(
    k.a1,
    call(contractId, 'claim', [u64(idA), addr(k.a1.publicKey())]),
    'claim before settle',
    'j',
    21,
    'ClaimNotReady',
  );

  await waitUntil(startABC + 3, 'a/b/c start plus buffer');

  // f: late join rejected (after start, simulation proof).
  await simulateExpectError(
    k.lateJoiner,
    call(contractId, 'join', [u64(idA), addr(k.lateJoiner.publicKey())]),
    'late join after start',
    'f',
    7,
    'JoiningClosed',
  );
  results.scenarios.f.status = 'pass';

  // Check-ins: a1-a3 and b1-b2 finish. a4, b3, c1, c2 never check in.
  const checkin = (scenario, id, role) =>
    invoke(
      k[role],
      call(contractId, 'submit_checkin', [u64(id), addr(k[role].publicKey()), proofHash(`e2e:${id}:${role}`)]),
      `submit_checkin ${role} challenge ${id}`,
      scenario,
    );
  await Promise.all([
    checkin('a', idA, 'a1'), checkin('a', idA, 'a2'), checkin('a', idA, 'a3'),
    checkin('b', idB, 'b1'), checkin('b', idB, 'b2'),
  ]);

  // g (first half): non-referee confirm rejected on-chain.
  await submitExpectAuthFail(
    k.attacker,
    call(contractId, 'confirm_checkin', [u64(idA), addr(k.a1.publicKey()), u32(0)]),
    'confirm_checkin by non-referee (must fail)',
    'g',
    k.referee.publicKey(),
  );

  // g (second half): referee confirms work.
  for (const [scenario, id, role] of [
    ['a', idA, 'a1'], ['a', idA, 'a2'], ['a', idA, 'a3'], ['b', idB, 'b1'], ['b', idB, 'b2'],
  ]) {
    await invoke(
      k.referee,
      call(contractId, 'confirm_checkin', [u64(id), addr(k[role].publicKey()), u32(0)]),
      `confirm_checkin ${role} challenge ${id} by referee`,
      scenario === 'a' ? 'g' : scenario,
    );
  }
  note('g', 'Referee confirms succeeded for a1, a2, a3 (recorded under g) and b1, b2 (under b).');
  results.scenarios.g.status = 'pass';

  // l: dispute reopen inside scenario a. Four participants means a
  // flag threshold of 2. a2 flags a1's confirmed proof (below the
  // threshold, counters unchanged), duplicate and own-proof flags are
  // rejected, then a3's flag reaches the threshold and reopens the
  // check-in: a1 stops being a finisher and the check-in is pending
  // referee re-review. The referee uphold after the end, below,
  // restores a1 before scenario a settles as scripted.
  assertEq('l', 'get_dispute_threshold a is 2', await readCall(contractId, 'get_dispute_threshold', [u64(idA)]), 2);
  const disputeA1 = (role) =>
    invoke(
      k[role],
      call(contractId, 'dispute_checkin', [u64(idA), addr(k.a1.publicKey()), u32(0), addr(k[role].publicKey())]),
      `dispute_checkin a1 period 0 by ${role}`,
      'l',
    );
  const flag1 = await disputeA1('a2');
  assertEq('l', 'first flag return value is flag count 1', flag1.returnValue, 1);
  const chFlagged = await readCall(contractId, 'get_challenge', [u64(idA)]);
  assertEq('l', 'finisher_count still 3 below dispute threshold', chFlagged.finisher_count, 3);
  assertEq('l', 'pending_checkins still 0 below dispute threshold', chFlagged.pending_checkins, 0);
  await simulateExpectError(
    k.a2,
    call(contractId, 'dispute_checkin', [u64(idA), addr(k.a1.publicKey()), u32(0), addr(k.a2.publicKey())]),
    'duplicate dispute flag a2',
    'l',
    26,
    'DuplicateDisputeFlag',
  );
  await simulateExpectError(
    k.a1,
    call(contractId, 'dispute_checkin', [u64(idA), addr(k.a1.publicKey()), u32(0), addr(k.a1.publicKey())]),
    'dispute own proof a1',
    'l',
    25,
    'CannotDisputeOwnCheckin',
  );
  const flag2 = await disputeA1('a3');
  assertEq('l', 'second flag return value is flag count 2', flag2.returnValue, 2);
  const chDisputed = await readCall(contractId, 'get_challenge', [u64(idA)]);
  assertEq('l', 'finisher_count drops to 2 when dispute reopens a1', chDisputed.finisher_count, 2);
  assertEq('l', 'pending_checkins rises to 1 when dispute reopens a1', chDisputed.pending_checkins, 1);

  await waitUntil(endABC + 3, 'a/b/c end plus buffer');

  // l (second half): the disputed check-in counts as pending, so
  // settle after the end waits for the review grace period. The
  // referee uphold clears it and restores the finisher at once.
  await simulateExpectError(
    k.settler,
    call(contractId, 'settle', [u64(idA)]),
    'settle a blocked by disputed check-in grace',
    'l',
    16,
    'SettlementTooEarly',
  );
  await invoke(
    k.referee,
    call(contractId, 'confirm_checkin', [u64(idA), addr(k.a1.publicKey()), u32(0)]),
    'confirm_checkin a1 period 0 by referee (dispute uphold)',
    'l',
  );
  const chUpheld = await readCall(contractId, 'get_challenge', [u64(idA)]);
  assertEq('l', 'finisher_count restored to 3 after uphold', chUpheld.finisher_count, 3);
  assertEq('l', 'pending_checkins back to 0 after uphold', chUpheld.pending_checkins, 0);
  results.scenarios.l.status = 'pass';

  // Mark the flakes and the nobody-finishes participants failed.
  await Promise.all([
    invoke(k.settler, call(contractId, 'mark_failed', [u64(idA), addr(k.a4.publicKey())]), 'mark_failed a4', 'a'),
    invoke(k.creator, call(contractId, 'mark_failed', [u64(idB), addr(k.b3.publicKey())]), 'mark_failed b3', 'b'),
    invoke(k.attacker, call(contractId, 'mark_failed', [u64(idC), addr(k.c1.publicKey())]), 'mark_failed c1', 'c'),
    invoke(k.lateJoiner, call(contractId, 'mark_failed', [u64(idC), addr(k.c2.publicKey())]), 'mark_failed c2', 'c'),
  ]);

  // a: settle split. Settle itself pays only the charity dust;
  // finishers then pull exact shares with claim().
  {
    const pubs = ['a1', 'a2', 'a3', 'a4'].map((r) => k[r].publicKey());
    const watched = [...pubs, charity.publicKey(), contractId];
    assertEq('a', 'get_participant_count a is 4', await readCall(contractId, 'get_participant_count', [u64(idA)]), 4);
    const pageA = await readCall(contractId, 'get_participants_page', [u64(idA), u32(0), u32(2)]);
    assertEq('a', 'get_participants_page a first page length is 2', pageA.length, 2);
    const before = await balances(watched);
    assertEq('a', 'contract balance before settle a (pooled a+b+c)', before[contractId], potA + potB + potC);
    await invoke(k.settler, call(contractId, 'settle', [u64(idA)]), 'settle a split', 'a');
    const afterSettle = await balances(watched);
    for (const r of ['a1', 'a2', 'a3', 'a4']) {
      assertEq('a', `participant ${r} delta is 0 at settle`, delta(before, afterSettle, k[r].publicKey()), 0n);
    }
    assertEq('a', 'charity delta equals dust at settle', delta(before, afterSettle, charity.publicKey()), dustA);
    assertEq('a', 'contract delta equals minus dust at settle', delta(before, afterSettle, contractId), -dustA);
    assertEq('a', 'get_claimable a1 equals exact share', await readCall(contractId, 'get_claimable', [u64(idA), addr(k.a1.publicKey())]), shareA);
    assertEq('a', 'get_claimable a4 is 0', await readCall(contractId, 'get_claimable', [u64(idA), addr(k.a4.publicKey())]), 0n);

    // Non-finisher claim rejected (simulation proof, code 23).
    await simulateExpectError(
      k.a4,
      call(contractId, 'claim', [u64(idA), addr(k.a4.publicKey())]),
      'claim by non-finisher a4',
      'j',
      23,
      'NothingToClaim',
    );

    for (const r of ['a1', 'a2', 'a3']) {
      const claimBefore = await balances(watched);
      const claimRes = await claimSponsored('a', idA, r);
      assertEq('a', `claim ${r} return value equals exact share`, claimRes.returnValue, shareA);
      const claimAfter = await balances(watched);
      assertEq('a', `finisher ${r} claim delta equals exact share`, delta(claimBefore, claimAfter, k[r].publicKey()), shareA);
      assertEq('a', `contract claim delta equals minus share for ${r}`, delta(claimBefore, claimAfter, contractId), -shareA);
    }
    const after = await balances(watched);
    assertEq('a', 'flake a4 delta is 0 overall', delta(before, after, k.a4.publicKey()), 0n);
    assertEq('a', 'contract balance after settle and claims a is pooled b+c', after[contractId], potB + potC);
    results.scenarios.a.status = 'pass';

    // j (second half): double claim rejected, second settle pays nothing.
    await simulateExpectError(
      k.a1,
      call(contractId, 'claim', [u64(idA), addr(k.a1.publicKey())]),
      'double claim a1',
      'j',
      22,
      'AlreadyClaimed',
    );
    const before2 = await balances(watched);
    await invoke(k.settler, call(contractId, 'settle', [u64(idA)]), 'settle a again (idempotent)', 'j');
    const after2 = await balances(watched);
    for (const pub of watched) {
      assertEq('j', `second settle delta 0 for ${pub}`, delta(before2, after2, pub), 0n);
    }
    results.scenarios.j.status = 'pass';
  }

  // b: settle charity mode. Settle pays the forfeit to charity;
  // finishers claim their stake back.
  {
    const watched = ['b1', 'b2', 'b3'].map((r) => k[r].publicKey()).concat([charity.publicKey(), contractId]);
    const before = await balances(watched);
    await invoke(k.settler, call(contractId, 'settle', [u64(idB)]), 'settle b charity mode', 'b');
    const afterSettle = await balances(watched);
    for (const r of ['b1', 'b2', 'b3']) {
      assertEq('b', `participant ${r} delta is 0 at settle`, delta(before, afterSettle, k[r].publicKey()), 0n);
    }
    assertEq('b', 'charity delta equals forfeited stake exact at settle', delta(before, afterSettle, charity.publicKey()), stakeB);
    assertEq('b', 'contract delta equals minus forfeit at settle', delta(before, afterSettle, contractId), -stakeB);
    for (const r of ['b1', 'b2']) {
      const claimBefore = await balances(watched);
      const claimRes = await claimSponsored('b', idB, r);
      assertEq('b', `claim ${r} return value equals stake exact`, claimRes.returnValue, stakeB);
      const claimAfter = await balances(watched);
      assertEq('b', `finisher ${r} claim delta equals stake back exact`, delta(claimBefore, claimAfter, k[r].publicKey()), stakeB);
    }
    const after = await balances(watched);
    assertEq('b', 'flake b3 delta is 0 overall', delta(before, after, k.b3.publicKey()), 0n);
    assertEq('b', 'contract balance after settle and claims b is pot c only', after[contractId], potC);
    results.scenarios.b.status = 'pass';
  }

  // c: settle nobody finishes, whole pot to charity.
  {
    const watched = ['c1', 'c2'].map((r) => k[r].publicKey()).concat([charity.publicKey(), contractId]);
    const before = await balances(watched);
    await invoke(k.settler, call(contractId, 'settle', [u64(idC)]), 'settle c nobody finishes', 'c');
    const after = await balances(watched);
    for (const r of ['c1', 'c2']) {
      assertEq('c', `participant ${r} delta is 0`, delta(before, after, k[r].publicKey()), 0n);
    }
    assertEq('c', 'charity delta equals whole pot exact', delta(before, after, charity.publicKey()), potC);
    assertEq('c', 'contract delta equals minus pot c', delta(before, after, contractId), -potC);
    assertEq('c', 'contract balance back to baseline 0', after[contractId], 0n);
    await simulateExpectError(
      k.c1,
      call(contractId, 'claim', [u64(idC), addr(k.c1.publicKey())]),
      'claim after nobody-finishes settle',
      'c',
      23,
      'NothingToClaim',
    );
    results.scenarios.c.status = 'pass';
  }

  // ------------------------------------------------ d and e, before start
  const stakeD = 30000007n; // 3 XLM + 7 stroops
  const stakeE = 40000009n; // 4 XLM + 9 stroops
  const potD = stakeD * 3n;
  const potE = stakeE * 2n;
  const startDE = Math.floor(Date.now() / 1000) + 120;
  const idD = await createChallenge('d', 'E2E cancel before start', stakeD, startDE, 0);
  const idE = await createChallenge('e', 'E2E leave before start', stakeE, startDE, 0);
  await Promise.all([
    joinChallenge('d', idD, 'd1'), joinChallenge('d', idD, 'd2'), joinChallenge('d', idD, 'd3'),
    joinChallenge('e', idE, 'e1'), joinChallenge('e', idE, 'e2'),
  ]);
  assertEq('d', 'contract balance after d+e joins equals summed pots', await balance(contractId), potD + potE);

  // e: leave before start, settler sponsors the fee, e1 signs auth only.
  {
    const watched = [k.e1.publicKey(), k.e2.publicKey(), charity.publicKey(), contractId];
    const before = await balances(watched);
    await invoke(
      k.settler,
      call(contractId, 'leave', [u64(idE), addr(k.e1.publicKey())]),
      'leave e1 before start (settler pays fee)',
      'e',
      { authSigners: [k.e1] },
    );
    const after = await balances(watched);
    assertEq('e', 'leaver e1 refund delta equals stake exact', delta(before, after, k.e1.publicKey()), stakeE);
    assertEq('e', 'remaining e2 delta is 0 on leave', delta(before, after, k.e2.publicKey()), 0n);
    assertEq('e', 'charity delta is 0 on leave', delta(before, after, charity.publicKey()), 0n);
    assertEq('e', 'contract delta equals minus one stake on leave', delta(before, after, contractId), -stakeE);
  }

  // e continued: creator cancels (pays nobody), remaining participant
  // claims the refund exact; the leaver cannot claim.
  {
    const watched = [k.e1.publicKey(), k.e2.publicKey(), charity.publicKey(), contractId];
    const before = await balances(watched);
    await invoke(k.creator, call(contractId, 'cancel', [u64(idE)]), 'cancel e after leave', 'e');
    const afterCancel = await balances(watched);
    assertEq('e', 'e2 delta is 0 on cancel itself', delta(before, afterCancel, k.e2.publicKey()), 0n);
    assertEq('e', 'e1 delta is 0 on cancel after leaving', delta(before, afterCancel, k.e1.publicKey()), 0n);
    assertEq('e', 'charity delta is 0 on cancel e', delta(before, afterCancel, charity.publicKey()), 0n);
    assertEq('e', 'contract delta is 0 on cancel itself', delta(before, afterCancel, contractId), 0n);
    await simulateExpectError(
      k.e1,
      call(contractId, 'claim', [u64(idE), addr(k.e1.publicKey())]),
      'claim by leaver e1 after cancel',
      'e',
      8,
      'NotParticipant',
    );
    const claimRes = await claimSponsored('e', idE, 'e2');
    assertEq('e', 'claim e2 return value equals stake exact', claimRes.returnValue, stakeE);
    const after = await balances(watched);
    assertEq('e', 'e2 refund delta equals stake exact after claim', delta(before, after, k.e2.publicKey()), stakeE);
    assertEq('e', 'contract delta equals minus remaining stake after claim', delta(before, after, contractId), -stakeE);
    assertEq('e', 'contract balance after e done is pot d only', after[contractId], potD);
    results.scenarios.e.status = 'pass';
  }

  // d: cancel before start pays nobody; every participant then claims
  // an exact refund (settler sponsors claim fees).
  {
    const watched = ['d1', 'd2', 'd3'].map((r) => k[r].publicKey()).concat([charity.publicKey(), contractId]);
    const before = await balances(watched);
    await invoke(k.creator, call(contractId, 'cancel', [u64(idD)]), 'cancel d before start', 'd');
    const afterCancel = await balances(watched);
    for (const r of ['d1', 'd2', 'd3']) {
      assertEq('d', `participant ${r} delta is 0 on cancel itself`, delta(before, afterCancel, k[r].publicKey()), 0n);
    }
    assertEq('d', 'contract delta is 0 on cancel itself', delta(before, afterCancel, contractId), 0n);
    for (const r of ['d1', 'd2', 'd3']) {
      const claimRes = await claimSponsored('d', idD, r);
      assertEq('d', `claim ${r} return value equals stake exact`, claimRes.returnValue, stakeD);
    }
    const after = await balances(watched);
    for (const r of ['d1', 'd2', 'd3']) {
      assertEq('d', `participant ${r} refund delta equals stake exact after claim`, delta(before, after, k[r].publicKey()), stakeD);
    }
    assertEq('d', 'charity delta is 0 on cancel d', delta(before, after, charity.publicKey()), 0n);
    assertEq('d', 'contract delta equals minus pot d after claims', delta(before, after, contractId), -potD);
    assertEq('d', 'contract balance back to baseline 0', after[contractId], 0n);
    results.scenarios.d.status = 'pass';
  }


  // ------------------------------------------------ k: over-cap viral
  // 60 participants by default, past the old 50 cap. The creator is
  // one of the participants. Funding, joins, check-ins, confirms and
  // claims run in parallel batches of 10 from distinct source
  // accounts. Referee confirms stay sequential (single referee).
  if (SKIP_BIG) {
    results.scenarios.k.status = 'skipped';
    note('k', 'Skipped by E2E_SKIP_BIG=1. Default run includes 60 participants.');
  } else {
    const n = BIG_PARTICIPANTS;
    const finisherCount = Math.floor((n * 2) / 3);
    const stakeK = 10000001n; // 1 XLM + 1 stroop
    const potK = stakeK * BigInt(n);
    const shareK = potK / BigInt(finisherCount);
    const dustK = potK - shareK * BigInt(finisherCount);
    results.bigScenario = {
      skipped: false,
      participants: n,
      finishers: finisherCount,
      stakeStroops: String(stakeK),
      potStroops: String(potK),
      shareStroops: String(shareK),
      charityDustStroops: String(dustK),
    };
    note('k', `${n} participants (creator included), ${finisherCount} finishers, stake ${stakeK}, pot ${potK}, share ${shareK}, dust ${dustK}.`);

    const bigRoles = Array.from({ length: n - 1 }, (_, i) => `big${i + 1}`);
    for (const r of bigRoles) k[r] = Keypair.random();
    const keysFile = join(HERE, '.demo-keys-e2e.json');
    const savedKeys = existsSync(keysFile) ? JSON.parse(readFileSync(keysFile, 'utf8')) : {};
    for (const r of bigRoles) {
      savedKeys[r] = { publicKey: k[r].publicKey(), secret: k[r].secret() };
      results.accounts[r] = k[r].publicKey();
    }
    writeFileSync(keysFile, JSON.stringify(savedKeys, null, 2));
    writeResults();
    await inBatches(bigRoles, 10, (r) => fund(k[r], r));

    const periodK = 180;
    // Join window must outlast footprint contention retries when many
    // joins land at once, or late joins correctly start failing.
    const startK = Math.floor(Date.now() / 1000) + 600;
    const endK = startK + periodK;
    const idK = await createChallenge('k', 'E2E viral over-cap', stakeK, startK, 0, periodK);
    const participantRoles = ['creator', ...bigRoles];
    const finisherRoles = participantRoles.slice(0, finisherCount);
    const nonFinisherRoles = participantRoles.slice(finisherCount);

    await simulateExpectError(
      k.referee,
      call(contractId, 'join', [u64(idK), addr(k.referee.publicKey())]),
      'referee join viral challenge',
      'k',
      6,
      'RefereeCannotJoin',
    );
    await inBatches(participantRoles, 3, (r) => joinChallenge('k', idK, r));
    assertEq('k', 'get_participant_count equals participant total', await readCall(contractId, 'get_participant_count', [u64(idK)]), n);
    assertEq('k', 'contract balance after viral joins equals pot', await balance(contractId), potK);
    const pageFirst = await readCall(contractId, 'get_participants_page', [u64(idK), u32(0), u32(1000)]);
    assertEq('k', 'first page length is capped page size', pageFirst.length, Math.min(n, 100));
    const pageTail = await readCall(contractId, 'get_participants_page', [u64(idK), u32(n - 10), u32(100)]);
    assertEq('k', 'tail page length is 10', pageTail.length, 10);
    const pageEmpty = await readCall(contractId, 'get_participants_page', [u64(idK), u32(n), u32(10)]);
    assertEq('k', 'page at participant count is empty', pageEmpty.length, 0);
    const pageFirst10 = await readCall(contractId, 'get_participants_page', [u64(idK), u32(0), u32(10)]);
    assertTrue('k', 'creator is among first-batch participants', pageFirst10.includes(k.creator.publicKey()), pageFirst10.join(','));

    await waitUntil(startK + 3, 'viral challenge start plus buffer');
    await inBatches(finisherRoles, 10, (r) =>
      invoke(
        k[r],
        call(contractId, 'submit_checkin', [u64(idK), addr(k[r].publicKey()), proofHash(`e2e:${idK}:${r}`)]),
        `submit_checkin ${r} viral challenge`,
        'k',
      ),
    );
    // Referee confirms are sequential from the referee account: every
    // confirm needs the single referee authorization, and parallel
    // auth entries for one address risk nonce collisions. Confirms
    // may land after endK; settle waits while check-ins are pending.
    for (const r of finisherRoles) {
      await invoke(
        k.referee,
        call(contractId, 'confirm_checkin', [u64(idK), addr(k[r].publicKey()), u32(0)]),
        `confirm_checkin ${r} viral challenge by referee`,
        'k',
      );
    }
    const chBeforeSettle = await readCall(contractId, 'get_challenge', [u64(idK)]);
    assertEq('k', 'finisher_count counter before settle', chBeforeSettle.finisher_count, finisherCount);
    assertEq('k', 'participant_count counter before settle', chBeforeSettle.participant_count, n);

    await waitUntil(endK + 3, 'viral challenge end plus buffer');
    await invoke(
      k.settler,
      call(contractId, 'mark_failed', [u64(idK), addr(k[nonFinisherRoles[0]].publicKey())]),
      `mark_failed ${nonFinisherRoles[0]} viral challenge`,
      'k',
    );
    await simulateExpectError(
      k.creator,
      call(contractId, 'claim', [u64(idK), addr(k.creator.publicKey())]),
      'claim before viral settle',
      'k',
      21,
      'ClaimNotReady',
    );

    const watchedK = [charity.publicKey(), contractId];
    const beforeSettleK = await balances(watchedK);
    await invoke(k.settler, call(contractId, 'settle', [u64(idK)]), 'settle viral challenge', 'k');
    const afterSettleK = await balances(watchedK);
    assertEq('k', 'charity delta equals dust at viral settle', delta(beforeSettleK, afterSettleK, charity.publicKey()), dustK);
    assertEq('k', 'contract delta equals minus dust at viral settle', delta(beforeSettleK, afterSettleK, contractId), -dustK);
    const chSettled = await readCall(contractId, 'get_challenge', [u64(idK)]);
    assertEq('k', 'settled claim_amount equals exact share', chSettled.claim_amount, shareK);
    assertEq('k', 'settled charity_amount equals dust', chSettled.charity_amount, dustK);
    assertEq('k', 'settled charity_paid is true', chSettled.charity_paid, true);
    assertEq('k', 'settled failed_count is 1', chSettled.failed_count, 1);
    assertEq('k', 'get_claimable creator equals exact share', await readCall(contractId, 'get_claimable', [u64(idK), addr(k.creator.publicKey())]), shareK);

    await simulateExpectError(
      k[nonFinisherRoles[0]],
      call(contractId, 'claim', [u64(idK), addr(k[nonFinisherRoles[0]].publicKey())]),
      'claim by viral non-finisher',
      'k',
      23,
      'NothingToClaim',
    );

    // Creator claims first, fee sponsored, exact balance delta. The
    // remaining finishers claim in parallel from their own accounts,
    // exact amount proven by each claim return value.
    {
      const watched = [k.creator.publicKey(), contractId];
      const before = await balances(watched);
      const claimRes = await claimSponsored('k', idK, 'creator');
      assertEq('k', 'creator claim return value equals exact share', claimRes.returnValue, shareK);
      const after = await balances(watched);
      assertEq('k', 'creator claim delta equals exact share', delta(before, after, k.creator.publicKey()), shareK);
    }
    const claimResults = await inBatches(finisherRoles.slice(1), 10, (r) =>
      invoke(k[r], call(contractId, 'claim', [u64(idK), addr(k[r].publicKey())]), `claim ${r} viral challenge`, 'k'),
    );
    for (const [i, res] of claimResults.entries()) {
      assertEq('k', `claim ${finisherRoles[i + 1]} return value equals exact share`, res.returnValue, shareK);
    }
    await simulateExpectError(
      k.creator,
      call(contractId, 'claim', [u64(idK), addr(k.creator.publicKey())]),
      'double claim creator viral challenge',
      'k',
      22,
      'AlreadyClaimed',
    );
    const chDone = await readCall(contractId, 'get_challenge', [u64(idK)]);
    assertEq('k', 'claimed_count equals finisher count', chDone.claimed_count, finisherCount);
    assertEq('k', 'total_claimed plus charity equals pot', BigInt(chDone.total_claimed) + BigInt(chDone.charity_amount), potK);
    assertEq('k', 'contract balance back to baseline 0 after viral claims', await balance(contractId), 0n);
    results.scenarios.k.status = 'pass';
  }

  // Final state: contract empty, charity wallet untouched.
  assertEq('a', 'challenge_count matches scenarios run', await readCall(contractId, 'challenge_count'), SKIP_BIG ? 5n : 6n);
  assertEq('a', 'final contract balance is 0', await balance(contractId), 0n);
  assertEq('h', 'final charity wallet is public pool wallet', await readCall(contractId, 'get_charity_wallet'), charity.publicKey());

  for (const key of Object.keys(results.scenarios)) {
    const status = results.scenarios[key].status;
    if (status !== 'pass' && !(key === 'k' && status === 'skipped')) {
      throw new Error(`Scenario ${key} did not pass (status ${status})`);
    }
  }
  results.status = 'pass';
  results.finishedAt = new Date().toISOString();
  results.summary = Object.entries(results.scenarios).map(([key, s]) => ({
    scenario: key,
    status: s.status,
    assertions: s.assertions.length,
    txs: s.txHashes.length,
  }));
  writeResults();

  // All scenarios passed: record this contract as the deployment, keeping
  // the previous deployment record under previousContract.
  const deploymentFile = join(HERE, 'deployment.json');
  const previous = existsSync(deploymentFile) ? JSON.parse(readFileSync(deploymentFile, 'utf8')) : null;
  const record = {
    network: 'testnet',
    rpc: RPC_URL,
    xlmSac: XLM_SAC,
    owner: owner.publicKey(),
    charityWallet: charity.publicKey(),
    contractId,
    wasmHash: wasmHashHex,
    wasmSizeBytes: wasm.length,
    deployedAt: results.finishedAt,
    accounts: {
      owner: owner.publicKey(),
      charity: charity.publicKey(),
      deployer: k.deployer.publicKey(),
      creator: k.creator.publicKey(),
      referee: k.referee.publicKey(),
      settler: k.settler.publicKey(),
      attacker: k.attacker.publicKey(),
    },
    txs: {
      uploadWasm: upload.hash,
      deploy: deploy.hash,
      setCharityWallet: setCharity.hash,
    },
    e2eResults: 'scripts/e2e-results.json',
    e2eStatus: 'pass',
  };
  if (previous && previous.contractId !== contractId) record.previousContract = previous;
  writeFileSync(deploymentFile, JSON.stringify(record, null, 2));
  log('wrote scripts/deployment.json with previousContract history');
  log('wrote scripts/e2e-results.json');

  console.log('\n=== FORFEIT TESTNET E2E SUMMARY ===');
  console.log(`Contract: ${contractId}`);
  console.log(`Owner: ${owner.publicKey()}`);
  console.log(`Charity pool wallet: ${charity.publicKey()}`);
  console.log(`WASM: ${wasm.length} bytes sha256 ${wasmHashHex}`);
  console.log(`Upload tx: ${upload.hash}`);
  console.log(`Deploy tx: ${deploy.hash}`);
  for (const row of results.summary) {
    console.log(
      `scenario ${row.scenario}: ${row.status} (${row.assertions} assertions, ${row.txs} txs) ` +
        results.scenarios[row.scenario].txHashes.join(' '),
    );
  }
  console.log('ALL SCENARIOS PASS');
}

main().catch((e) => {
  results.status = 'failed';
  results.error = e.message;
  results.finishedAt = new Date().toISOString();
  try {
    writeResults();
  } catch {
    // Keep the original error.
  }
  console.error('E2E FAILED:', e.stack || e.message);
  console.error('deployment.json was not updated by this run unless all scenarios had already passed.');
  process.exit(1);
});
