#!/usr/bin/env node
/**
 * Seed realistic live challenges on the CURRENT testnet contract so the
 * public Challenges page shows real-looking challenges for judges and
 * users, not scripted test scenarios.
 *
 * Why this exists (22 Dec 2026): the E2E script deploys a fresh
 * contract and creates challenges titled "E2E split ending" and so on.
 * When that contract became the live contract, those spam titles were
 * the whole public list. The discovery API now hides E2E titles, and
 * this script seeds proper challenges with plain names:
 *
 *   1. "50 push ups daily"        video proof, winners split the pot
 *   2. "Wake up at 6am for 7 days" photo proof, winners split the pot
 *   3. "Post one video daily"      losers pay the charity pool
 *
 * The contract stores a title only, so the one-line description for
 * each seed lives here and in README/DEPLOYMENT, not on-chain.
 *
 * Accounts: reuses the gitignored testnet keys in
 * scripts/.demo-keys-e2e.json (creator, referee, a1, a2, b1). The
 * creator and two players join each challenge so the pot and player
 * count are real. Stakes are small testnet XLM, valueless.
 *
 * Idempotent enough: if a challenge with the same title already
 * exists on the contract and is still open or upcoming, it is skipped.
 *
 * Testnet only. The network and contract come from
 * scripts/deployment.json and are never taken from the environment.
 *
 * Usage: node scripts/seed-live.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Address,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

const HERE = dirname(fileURLToPath(import.meta.url));
const RPC_URL = 'https://soroban-testnet.stellar.org';
const NETWORK = Networks.TESTNET;
const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

const deployment = JSON.parse(readFileSync(join(HERE, 'deployment.json'), 'utf8'));
const CONTRACT = deployment.contractId;
if (deployment.network !== 'testnet') throw new Error('Refusing: deployment is not testnet');

const keysFile = join(HERE, '.demo-keys-e2e.json');
if (!existsSync(keysFile)) throw new Error('Missing scripts/.demo-keys-e2e.json testnet keys');
const saved = JSON.parse(readFileSync(keysFile, 'utf8'));
const kp = (role) => Keypair.fromSecret(saved[role].secret);
const creator = kp('creator');
const referee = kp('referee');
const players = [creator, kp('a1'), kp('a2')];

const addr = (pub) => new Address(pub).toScVal();
const u64 = (n) => nativeToScVal(BigInt(n), { type: 'u64' });
const u32 = (n) => nativeToScVal(n, { type: 'u32' });
const i128 = (n) => nativeToScVal(BigInt(n), { type: 'i128' });
const str = (s) => nativeToScVal(s, { type: 'string' });
const XLM = 10_000_000n;
const DAY = 86_400;

async function invoke(sourceKp, fn, args, label) {
  const account = await server.getAccount(sourceKp.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(Operation.invokeContractFunction({ contract: CONTRACT, function: fn, args }))
    .setTimeout(180)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${label} simulation failed: ${sim.error}`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(sourceKp);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') throw new Error(`${label} send failed: ${JSON.stringify(sent.errorResult)}`);
  let got = await server.getTransaction(sent.hash);
  for (let i = 0; i < 60 && got.status === 'NOT_FOUND'; i++) {
    await sleep(2000);
    got = await server.getTransaction(sent.hash);
  }
  if (got.status !== 'SUCCESS') throw new Error(`${label} ended ${got.status} (${sent.hash})`);
  const value = got.returnValue ? scValToNative(got.returnValue) : null;
  log(`${label}: tx ${sent.hash} value ${value}`);
  return { hash: sent.hash, value };
}

async function read(fn, args = []) {
  const account = await server.getAccount(creator.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(Operation.invokeContractFunction({ contract: CONTRACT, function: fn, args }))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn} read failed: ${sim.error}`);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

const now = Math.floor(Date.now() / 1000);
const SEEDS = [
  {
    title: '50 push ups daily',
    description: 'Film 50 push ups every day with the daily code in frame. Miss a day and your stake goes to the finishers.',
    stakeXlm: 5n,
    startInSecs: 2 * 3600,
    numPeriods: 7,
    requiredCheckins: 7,
    mode: 0, // split
  },
  {
    title: 'Wake up at 6am for 7 days',
    description: 'Photo proof before 6:15am every morning, daily code visible. Winners split the pot.',
    stakeXlm: 10n,
    startInSecs: DAY,
    numPeriods: 7,
    requiredCheckins: 7,
    mode: 0,
  },
  {
    title: 'Post one video daily',
    description: 'Post one video a day for 5 days and share the link as proof. Miss and your stake goes to the charity pool.',
    stakeXlm: 5n,
    startInSecs: 3 * DAY,
    numPeriods: 5,
    requiredCheckins: 5,
    mode: 1, // charity
  },
];

async function main() {
  log(`contract ${CONTRACT}`);
  const count = Number(await read('challenge_count'));
  log(`existing challenges: ${count}`);
  const existingTitles = new Set();
  for (let id = 1; id <= count; id++) {
    try {
      const c = await read('get_challenge', [u64(id)]);
      if (c && Number(c.status ?? 0) === 0) existingTitles.add(String(c.title));
    } catch {
      // A missing id should not stop seeding.
    }
  }

  const seeded = [];
  for (const seed of SEEDS) {
    if (existingTitles.has(seed.title)) {
      log(`skip "${seed.title}", already open on this contract`);
      continue;
    }
    const start = now + seed.startInSecs;
    const created = await invoke(
      creator,
      'create_challenge',
      [
        addr(creator.publicKey()),
        addr(referee.publicKey()),
        str(seed.title),
        i128(seed.stakeXlm * XLM),
        u64(start),
        u64(DAY),
        u32(seed.numPeriods),
        u32(seed.requiredCheckins),
        u32(seed.mode),
      ],
      `create "${seed.title}"`,
    );
    const id = created.value;
    for (const player of players) {
      await invoke(player, 'join', [u64(id), addr(player.publicKey())], `join ${player.publicKey().slice(0, 6)} challenge ${id}`);
    }
    seeded.push({ id: String(id), ...seed, stakeXlm: String(seed.stakeXlm), startTime: start, createTx: created.hash });
    log(`seeded #${id} "${seed.title}" starts ${new Date(start * 1000).toISOString()}`);
  }
  console.log(JSON.stringify({ contract: CONTRACT, seeded }, null, 2));
}

main().catch((e) => {
  console.error('SEED FAILED:', e.stack || e.message);
  process.exit(1);
});
