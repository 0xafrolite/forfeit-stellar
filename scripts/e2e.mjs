#!/usr/bin/env node
/**
 * Forfeit: end to end proof on Stellar TESTNET only.
 *
 * Deploys a fresh contract (constructor fixes owner, charity pool wallet
 * and the native XLM SAC asset), then runs scripted scenarios with fresh
 * Friendbot accounts and short periods:
 *   a. Split ending: 4 stake, 3 finish, 1 flakes, exact shares, dust to
 *      charity, contract pot returns to baseline.
 *   b. Charity ending: finishers get stake back, forfeit to charity exact.
 *   c. Nobody finishes: whole pot to charity exact.
 *   d. Cancel before start: exact refunds to all.
 *   e. Leave before start: exact refund, then cancel refunds the rest.
 *   f. Late join rejected.  g. Non-referee confirm rejected, referee works.
 *   h. Non-owner set_charity_wallet rejected, owner succeeds (same wallet).
 *   i. Double join rejected.
 *   j. Settle too early rejected, second settle pays nothing again.
 *
 * Balance proofs are exact to the stroop: settle and cancel are paid for
 * by a separate settler or creator account, and leave is fee sponsored by
 * the settler (the participant only signs the Soroban auth entry), so
 * recipient deltas carry no fee deduction. The contract balance is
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
 * fee of roughly 142k XLM (state rent for the 25KB code entry), far above
 * one Friendbot account. The script therefore pools 18 extra Friendbot
 * accounts into the fresh deployer before deploying. This is testnet
 * only and the pooled XLM is valueless. The reused owner only pays the
 * small set_charity_wallet fee afterwards.
 *
 * Owner and charity keys are reused from scripts/.demo-keys.json when
 * present, so the public charity pool wallet stays the same. Fresh
 * scenario keys go to scripts/.demo-keys-e2e.json (gitignored,
 * testnet-only, valueless). Every tx hash and assertion is recorded in
 * scripts/e2e-results.json. scripts/deployment.json is only updated if
 * every scenario passes. NEVER point this at mainnet: the network is
 * hardcoded to testnet below.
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
};
for (const key of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']) {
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
async function invoke(sourceKp, operation, label, scenario, opts = {}) {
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
  // extension makes the testnet deploy resource fee roughly 142k XLM.
  const poolRoles = Array.from({ length: 18 }, (_, i) => `pool${i + 1}`);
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
  async function createChallenge(scenario, title, stake, start, modeVal) {
    const res = await invoke(
      k.creator,
      call(contractId, 'create_challenge', [
        addr(k.creator.publicKey()),
        addr(k.referee.publicKey()),
        str(title),
        i128(stake),
        u64(start),
        u64(PERIOD_SECS),
        u32(1),
        u32(1),
        u32(10),
        mode(modeVal),
      ]),
      `create_challenge ${title}`,
      scenario,
    );
    log(`challenge ${title} id ${res.returnValue} start ${start} end ${start + PERIOD_SECS}`);
    return res.returnValue;
  }
  const idA = await createChallenge('a', 'E2E split ending', stakeA, startABC, 0);
  const idB = await createChallenge('b', 'E2E charity ending', stakeB, startABC, 1);
  const idC = await createChallenge('c', 'E2E nobody finishes', stakeC, startABC, 0);

  const joinChallenge = (scenario, id, role) =>
    invoke(k[role], call(contractId, 'join', [u64(id), addr(k[role].publicKey())]), `join ${role} challenge ${id}`, scenario);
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

  await waitUntil(endABC + 3, 'a/b/c end plus buffer');

  // Mark the flakes and the nobody-finishes participants failed.
  await Promise.all([
    invoke(k.settler, call(contractId, 'mark_failed', [u64(idA), addr(k.a4.publicKey())]), 'mark_failed a4', 'a'),
    invoke(k.creator, call(contractId, 'mark_failed', [u64(idB), addr(k.b3.publicKey())]), 'mark_failed b3', 'b'),
    invoke(k.attacker, call(contractId, 'mark_failed', [u64(idC), addr(k.c1.publicKey())]), 'mark_failed c1', 'c'),
    invoke(k.lateJoiner, call(contractId, 'mark_failed', [u64(idC), addr(k.c2.publicKey())]), 'mark_failed c2', 'c'),
  ]);

  // a: settle split, settler pays the fee so recipient deltas are exact.
  {
    const pubs = ['a1', 'a2', 'a3', 'a4'].map((r) => k[r].publicKey());
    const watched = [...pubs, charity.publicKey(), contractId];
    const before = await balances(watched);
    assertEq('a', 'contract balance before settle a (pooled a+b+c)', before[contractId], potA + potB + potC);
    await invoke(k.settler, call(contractId, 'settle', [u64(idA)]), 'settle a split', 'a');
    const after = await balances(watched);
    for (const r of ['a1', 'a2', 'a3']) {
      assertEq('a', `finisher ${r} delta equals exact share`, delta(before, after, k[r].publicKey()), shareA);
    }
    assertEq('a', 'flake a4 delta is 0', delta(before, after, k.a4.publicKey()), 0n);
    assertEq('a', 'charity delta equals dust', delta(before, after, charity.publicKey()), dustA);
    assertEq('a', 'contract delta equals minus pot a', delta(before, after, contractId), -potA);
    assertEq('a', 'contract balance after settle a is pooled b+c', after[contractId], potB + potC);
    results.scenarios.a.status = 'pass';

    // j (second half): second settle succeeds but pays nothing again.
    const before2 = await balances(watched);
    await invoke(k.settler, call(contractId, 'settle', [u64(idA)]), 'settle a again (idempotent)', 'j');
    const after2 = await balances(watched);
    for (const pub of watched) {
      assertEq('j', `second settle delta 0 for ${pub}`, delta(before2, after2, pub), 0n);
    }
    results.scenarios.j.status = 'pass';
  }

  // b: settle charity mode.
  {
    const watched = ['b1', 'b2', 'b3'].map((r) => k[r].publicKey()).concat([charity.publicKey(), contractId]);
    const before = await balances(watched);
    await invoke(k.settler, call(contractId, 'settle', [u64(idB)]), 'settle b charity mode', 'b');
    const after = await balances(watched);
    for (const r of ['b1', 'b2']) {
      assertEq('b', `finisher ${r} delta equals stake back exact`, delta(before, after, k[r].publicKey()), stakeB);
    }
    assertEq('b', 'flake b3 delta is 0', delta(before, after, k.b3.publicKey()), 0n);
    assertEq('b', 'charity delta equals forfeited stake exact', delta(before, after, charity.publicKey()), stakeB);
    assertEq('b', 'contract delta equals minus pot b', delta(before, after, contractId), -potB);
    assertEq('b', 'contract balance after settle b is pot c only', after[contractId], potC);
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

  // e continued: creator cancels, remaining participant refunded exact.
  {
    const watched = [k.e1.publicKey(), k.e2.publicKey(), charity.publicKey(), contractId];
    const before = await balances(watched);
    await invoke(k.creator, call(contractId, 'cancel', [u64(idE)]), 'cancel e after leave', 'e');
    const after = await balances(watched);
    assertEq('e', 'e2 refund delta equals stake exact on cancel', delta(before, after, k.e2.publicKey()), stakeE);
    assertEq('e', 'e1 delta is 0 on cancel after leaving', delta(before, after, k.e1.publicKey()), 0n);
    assertEq('e', 'charity delta is 0 on cancel e', delta(before, after, charity.publicKey()), 0n);
    assertEq('e', 'contract delta equals minus remaining stake', delta(before, after, contractId), -stakeE);
    assertEq('e', 'contract balance after e done is pot d only', after[contractId], potD);
    results.scenarios.e.status = 'pass';
  }

  // d: cancel before start refunds everyone exact, creator pays the fee.
  {
    const watched = ['d1', 'd2', 'd3'].map((r) => k[r].publicKey()).concat([charity.publicKey(), contractId]);
    const before = await balances(watched);
    await invoke(k.creator, call(contractId, 'cancel', [u64(idD)]), 'cancel d before start', 'd');
    const after = await balances(watched);
    for (const r of ['d1', 'd2', 'd3']) {
      assertEq('d', `participant ${r} refund delta equals stake exact`, delta(before, after, k[r].publicKey()), stakeD);
    }
    assertEq('d', 'charity delta is 0 on cancel d', delta(before, after, charity.publicKey()), 0n);
    assertEq('d', 'contract delta equals minus pot d', delta(before, after, contractId), -potD);
    assertEq('d', 'contract balance back to baseline 0', after[contractId], 0n);
    results.scenarios.d.status = 'pass';
  }

  // Final state: 5 challenges, contract empty, charity wallet untouched.
  assertEq('a', 'challenge_count is 5', await readCall(contractId, 'challenge_count'), 5n);
  assertEq('a', 'final contract balance is 0', await balance(contractId), 0n);
  assertEq('h', 'final charity wallet is public pool wallet', await readCall(contractId, 'get_charity_wallet'), charity.publicKey());

  for (const key of Object.keys(results.scenarios)) {
    if (results.scenarios[key].status !== 'pass') {
      throw new Error(`Scenario ${key} did not pass (status ${results.scenarios[key].status})`);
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
