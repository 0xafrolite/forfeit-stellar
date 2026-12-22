#!/usr/bin/env node
/**
 * Forfeit: live Stellar TESTNET demo.
 *
 * Funds throwaway testnet accounts via Friendbot, deploys the Soroban escrow
 * contract, then runs the full loop on-chain:
 *   create challenge -> 4 friends stake 20 XLM -> daily check-ins ->
 *   referee confirms -> 1 participant flakes -> mark_failed -> settle
 *   (pays only the charity dust) -> 3 finishers claim their split of
 *   the 80 XLM pot with claim(). There is no participant cap; settle
 *   and cancel are O(1) and payouts are pull payments.
 *
 * Charity policy: the charity pool is the project public wallet, fixed in
 * the contract by the owner at deploy. Creators, participants and the
 * referee cannot choose it. The owner can rotate it with
 * set_charity_wallet, which emits an on-chain event.
 *
 * Asset policy: the staking asset (native XLM SAC) is fixed in the
 * constructor at deploy. create_challenge takes no asset argument, so a
 * creator cannot point a challenge at a fake or fee-on-transfer token.
 *
 * Keys: if scripts/.demo-keys.json already exists its accounts are reused
 * (in particular the owner and the public charity pool wallet stay the
 * same across deployments). Fresh keys are only generated for roles that
 * are missing from that file.
 *
 * Prints every tx hash and writes scripts/deployment.json (no secrets).
 * Demo secret keys go to scripts/.demo-keys.json (gitignored, testnet-only,
 * valueless). NEVER point this at mainnet.
 *
 * Usage: node demo.mjs [path-to-forfeit.wasm]
 * Env:   PERIOD_SECS (default 60), START_DELAY_SECS (default 75)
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
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

const HERE = dirname(fileURLToPath(import.meta.url));
// NETWORK=testnet (default, hackathon target) or futurenet (second live proof).
// On testnet the WASM upload resource fee currently exceeds the uint32 inner
// tx fee cap, so invoke() wraps such txs in a CAP-66 fee bump (see
// DEPLOYMENT.md).
const NET_NAME = (process.env.NETWORK || 'testnet').toLowerCase();
const NETS = {
  testnet: { rpc: 'https://soroban-testnet.stellar.org', friendbot: 'https://friendbot.stellar.org', passphrase: Networks.TESTNET, explorer: 'testnet' },
  futurenet: { rpc: 'https://rpc-futurenet.stellar.org', friendbot: 'https://friendbot-futurenet.stellar.org', passphrase: Networks.FUTURENET, explorer: 'futurenet' },
};
if (!NETS[NET_NAME]) throw new Error(`Unknown NETWORK=${NET_NAME} (testnet|futurenet)`);
const RPC_URL = NETS[NET_NAME].rpc;
const FRIENDBOT = NETS[NET_NAME].friendbot;
const NETWORK = NETS[NET_NAME].passphrase;
const XLM_SAC = Asset.native().contractId(NETWORK); // CDLZ...CYSC on testnet
const PERIOD_SECS = Number(process.env.PERIOD_SECS || 60);
const START_DELAY_SECS = Number(process.env.START_DELAY_SECS || 75);
const STAKE_XLM = 20;
const STAKE = BigInt(STAKE_XLM) * 10_000_000n; // stroops

const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const txLink = (h) => `https://stellar.expert/explorer/${NETS[NET_NAME].explorer}/tx/${h}`;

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
  throw new Error('Contract WASM not found. Build it first: make build-contract (or pass path as arg).');
}

async function fund(kp, label) {
  try {
    await server.getAccount(kp.publicKey());
    log(`reuse existing funded ${label} ${kp.publicKey()}`);
    return;
  } catch {
    // Account does not exist yet, fund it via Friendbot below.
  }
  const res = await fetch(`${FRIENDBOT}/?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot failed for ${label}: ${res.status} ${await res.text()}`);
  log(`funded ${label} ${kp.publicKey()}`);
}

const UINT32_MAX = 4294967295n; // max inner tx fee in stroops (~429.5 XLM)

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

/** Build, simulate, assemble, sign, send, and wait for a Soroban tx. */
async function invoke(sourceKp, operation, label) {
  const account = await server.getAccount(sourceKp.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label} simulation failed: ${sim.error}`);
  }
  const minResourceFee = BigInt(sim.minResourceFee);
  // Buffer the resource fee: TTL-extending calls need more rent by the time
  // the tx lands than simulation quoted, and an exact-fee tx can fail with
  // a refundable-fee budget error. Unused refundable fee is returned.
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
        auth: invokeOp.auth?.length > 0 ? invokeOp.auth : sim.result.auth,
      }),
    );
    prepared = builder.build();
    prepared.sign(sourceKp);
  } else {
    // CAP-66 (protocol 23+): a fee-bump transaction may pay a Soroban
    // resource fee above the uint32 inner-fee cap. The inner tx fee stays
    // nominal, sorobanData.resourceFee (int64) carries the full amount, and
    // the outer fee-bump fee (int64) covers resourceFee + inclusion. This is
    // how the WASM upload lands on testnet while state rent quotes thousands
    // of XLM (see DEPLOYMENT.md). The JS SDK builder refuses to build a tx
    // whose total fee exceeds uint32, so assemble with a zeroed resource fee
    // and patch the real value into the envelope XDR before signing.
    // A 10% buffer covers rent drift between simulation and inclusion; the
    // unused refundable (rent) portion is refunded by the network.
    const resourceFee = (minResourceFee * 110n) / 100n;
    log(
      `${label}: minResourceFee ${minResourceFee} stroops (${Number(minResourceFee) / 1e7} XLM) ` +
        `exceeds uint32 cap, wrapping in fee-bump tx (resourceFee with 10% buffer: ${resourceFee})`,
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
          auth: invokeOp.auth?.length > 0 ? invokeOp.auth : sim.result.auth,
        }),
      );
    }
    const inner = builder.build();
    const envelope = inner.toEnvelope();
    envelope.value.tx.ext.value.resourceFee = resourceFee;
    const patchedInner = new Transaction(envelope, NETWORK);
    patchedInner.sign(sourceKp);
    prepared = TransactionBuilder.buildFeeBumpTransaction(
      sourceKp.publicKey(),
      BASE_FEE,
      patchedInner,
      NETWORK,
    );
    prepared.sign(sourceKp);
  }
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') {
    throw new Error(`${label} send failed: ${JSON.stringify(sent.errorResult)}`);
  }
  let got = await server.getTransaction(sent.hash);
  for (let i = 0; i < 40 && got.status === 'NOT_FOUND'; i++) {
    await sleep(2000);
    got = await server.getTransaction(sent.hash);
  }
  if (got.status !== 'SUCCESS') {
    throw new Error(`${label} tx ${sent.hash} ended ${got.status}`);
  }
  log(`${label}: ${sent.hash}  ${txLink(sent.hash)}`);
  return { hash: sent.hash, returnValue: got.returnValue ? scValToNative(got.returnValue) : null };
}

const call = (contractId, fn, args) =>
  Operation.invokeContractFunction({ contract: contractId, function: fn, args });

const addr = (pub) => new Address(pub).toScVal();
const u64 = (n) => nativeToScVal(BigInt(n), { type: 'u64' });
const u32 = (n) => nativeToScVal(n, { type: 'u32' });
const i128 = (n) => nativeToScVal(BigInt(n), { type: 'i128' });
const str = (s) => nativeToScVal(s, { type: 'string' });
// SettlementMode is a #[contracttype] enum with explicit discriminants
// (Split = 0, Charity = 1), so it encodes as a plain u32.
const modeSplit = () => u32(0);
const proofHash = (s) => xdr.ScVal.scvBytes(createHash('sha256').update(s).digest());

async function xlmBalance(pub, dummyKp) {
  const account = await server.getAccount(dummyKp.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(call(XLM_SAC, 'balance', [addr(pub)]))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`balance sim failed: ${sim.error}`);
  return scValToNative(sim.result.retval); // stroops, BigInt
}

async function main() {
  const wasmPath = findWasm();
  const wasm = readFileSync(wasmPath);
  log(`WASM ${wasmPath} (${wasm.length} bytes)`);
  log(`XLM SAC (testnet) ${XLM_SAC}`);

  const roles = ['owner', 'creator', 'referee', 'charity', 'ada', 'sam', 'presh', 'king'];
  const keysFile = join(HERE, '.demo-keys.json');
  const saved = existsSync(keysFile) ? JSON.parse(readFileSync(keysFile, 'utf8')) : {};
  const keys = {};
  for (const r of roles) {
    // Reuse persisted keys so the owner and charity pool wallet stay stable
    // across deployments. Only generate for roles not already saved.
    keys[r] = saved[r]?.secret ? Keypair.fromSecret(saved[r].secret) : Keypair.random();
    if (saved[r]?.publicKey && saved[r].publicKey !== keys[r].publicKey()) {
      throw new Error(`Saved ${r} publicKey does not match its secret in .demo-keys.json`);
    }
  }
  writeFileSync(
    keysFile,
    JSON.stringify(
      Object.fromEntries(roles.map((r) => [r, { publicKey: keys[r].publicKey(), secret: keys[r].secret() }])),
      null,
      2,
    ),
  );
  log('demo keys in scripts/.demo-keys.json (gitignored, testnet-only, reused if present)');
  log(`owner ${keys.owner.publicKey()}`);
  log(`charity pool wallet ${keys.charity.publicKey()}`);
  for (const r of roles) await fund(keys[r], r);

  const record = {
    network: NET_NAME,
    rpc: RPC_URL,
    xlmSac: XLM_SAC,
    owner: keys.owner.publicKey(),
    charityWallet: keys.charity.publicKey(),
    accounts: {},
    txs: {},
  };
  for (const r of roles) record.accounts[r] = keys[r].publicKey();

  // Deploy: upload WASM, then create contract instance. The constructor
  // fixes the owner, the project charity pool wallet and the staking
  // asset (native XLM SAC) at deploy time.
  const upload = await invoke(keys.owner, Operation.uploadContractWasm({ wasm }), 'upload wasm');
  record.txs.uploadWasm = upload.hash;
  const wasmHash = createHash('sha256').update(wasm).digest();
  const deploy = await invoke(
    keys.owner,
    Operation.createCustomContract({
      address: new Address(keys.owner.publicKey()),
      wasmHash,
      salt: randomBytes(32),
      constructorArgs: [addr(keys.owner.publicKey()), addr(keys.charity.publicKey()), addr(XLM_SAC)],
    }),
    'deploy contract',
  );
  record.txs.deploy = deploy.hash;
  const contractId = deploy.returnValue;
  record.contractId = contractId;
  log(`CONTRACT ID ${contractId}`);
  log(`https://stellar.expert/explorer/${NETS[NET_NAME].explorer}/contract/${contractId}`);
  log(`owner ${keys.owner.publicKey()}`);
  log(`charity pool wallet ${keys.charity.publicKey()}`);

  // Prove the owner-only charity policy on-chain: the owner sets the
  // charity pool wallet (emits CharityWalletSet). Nobody else can do this.
  const setCharity = await invoke(
    keys.owner,
    call(contractId, 'set_charity_wallet', [addr(keys.charity.publicKey())]),
    'set_charity_wallet (owner)',
  );
  record.txs.setCharityWallet = setCharity.hash;

  // Create challenge: 3 periods, 3 required check-ins, split mode.
  const now = Math.floor(Date.now() / 1000);
  const start = now + START_DELAY_SECS;
  const end = start + PERIOD_SECS * 3;
  record.challenge = { stakeXlm: STAKE_XLM, periodSecs: PERIOD_SECS, numPeriods: 3, requiredCheckins: 3, start, end };
  const create = await invoke(
    keys.creator,
    call(contractId, 'create_challenge', [
      addr(keys.creator.publicKey()),
      addr(keys.referee.publicKey()),
      str('6am Club: testnet demo'),
      i128(STAKE),
      u64(start),
      u64(PERIOD_SECS),
      u32(3),
      u32(3),
      modeSplit(),
    ]),
    'create_challenge',
  );
  record.txs.createChallenge = create.hash;
  const challengeId = create.returnValue;
  record.challenge.id = String(challengeId);
  log(`challenge id ${challengeId}, starts ${new Date(start * 1000).toISOString()}, ends ${new Date(end * 1000).toISOString()}`);

  // 4 friends stake.
  const players = ['ada', 'sam', 'presh', 'king'];
  record.txs.joins = {};
  for (const p of players) {
    const j = await invoke(keys[p], call(contractId, 'join', [u64(challengeId), addr(keys[p].publicKey())]), `join ${p}`);
    record.txs.joins[p] = j.hash;
  }
  const potBefore = await xlmBalance(contractId, keys.creator);
  log(`contract balance after joins: ${potBefore} stroops (expect ${STAKE * 4n})`);

  // Wait for start, then periods 0..2. King flakes periods 1 and 2.
  const waitUntil = async (ts, label) => {
    const ms = ts * 1000 - Date.now();
    if (ms > 0) {
      log(`waiting ${(ms / 1000).toFixed(0)}s for ${label}...`);
      await sleep(ms + 8000);
    }
  };
  record.txs.checkins = [];
  record.txs.confirms = [];
  for (let period = 0; period < 3; period++) {
    await waitUntil(start + period * PERIOD_SECS, `period ${period}`);
    const active = period === 0 ? players : players.filter((p) => p !== 'king');
    for (const p of active) {
      const c = await invoke(
        keys[p],
        call(contractId, 'submit_checkin', [
          u64(challengeId),
          addr(keys[p].publicKey()),
          proofHash(`forfeit-demo:${p}:period-${period}:${challengeId}`),
        ]),
        `checkin ${p} p${period}`,
      );
      record.txs.checkins.push({ player: p, period, hash: c.hash });
    }
    for (const p of active) {
      const c = await invoke(
        keys.referee,
        call(contractId, 'confirm_checkin', [u64(challengeId), addr(keys[p].publicKey()), u32(period)]),
        `confirm ${p} p${period}`,
      );
      record.txs.confirms.push({ player: p, period, hash: c.hash });
    }
    if (period === 0) log('king checked in for period 0, then flakes the rest');
  }

  // After period 1 ended king could already be marked failed; do it now (post-end).
  await waitUntil(end, 'challenge end');
  const fail = await invoke(
    keys.creator,
    call(contractId, 'mark_failed', [u64(challengeId), addr(keys.king.publicKey())]),
    'mark_failed king',
  );
  record.txs.markFailed = fail.hash;

  const settle = await invoke(keys.creator, call(contractId, 'settle', [u64(challengeId)]), 'settle');
  record.txs.settle = settle.hash;

  // Settle paid only the charity dust. Finishers pull their share.
  record.txs.claims = {};
  for (const p of players.filter((name) => name !== 'king')) {
    const c = await invoke(
      keys[p],
      call(contractId, 'claim', [u64(challengeId), addr(keys[p].publicKey())]),
      `claim ${p}`,
    );
    record.txs.claims[p] = c.hash;
    log(`claim ${p} paid ${c.returnValue} stroops`);
  }

  // Verify balances: finishers claimed their split of 80 XLM, dust to
  // charity pool at settle, contract empty.
  record.balancesAfterStroops = {};
  for (const r of [...players, 'charity']) {
    const bal = await xlmBalance(keys[r].publicKey(), keys.creator);
    record.balancesAfterStroops[r] = String(bal);
    log(`${r} balance: ${bal} stroops (${Number(bal) / 1e7} XLM)`);
  }
  const contractBal = await xlmBalance(contractId, keys.creator);
  record.balancesAfterStroops.contract = String(contractBal);
  log(`contract balance after settle and claims: ${contractBal} stroops (expect 0)`);

  const outFile = NET_NAME === 'testnet' ? 'deployment.json' : `deployment-${NET_NAME}.json`;
  writeFileSync(join(HERE, outFile), JSON.stringify(record, null, 2));
  log(`wrote scripts/${outFile}`);
  console.log(`\n=== FORFEIT ${NET_NAME.toUpperCase()} DEMO COMPLETE ===`);
  console.log(`Contract: ${contractId}`);
  console.log(`Charity pool wallet: ${keys.charity.publicKey()}`);
  console.log(`Explorer: https://stellar.expert/explorer/${NETS[NET_NAME].explorer}/contract/${contractId}`);
  console.log(`Settle tx: ${txLink(record.txs.settle)}`);
}

main().catch((e) => {
  console.error('DEMO FAILED:', e.message);
  process.exit(1);
});
