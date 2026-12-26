// Live challenge discovery, server side only.
//
// The Challenges page used to list only demo challenges, so a live
// challenge a founder created on testnet never appeared there. This
// module reads the deployed contract directly: challenge_count for
// how many exist, then get_challenge for the newest ones, in bounded
// batches. Results are cached briefly so a busy page does not hammer
// the public testnet RPC.
//
// Bounds: at most SCAN_LIMIT newest challenges are scanned per cache
// window, whatever the total count grows to. Sorting, status
// grouping, search and pagination happen over that scanned window,
// and the API says so plainly when the total is larger.
//
// Testnet only. RPC URL and contract ID are fixed in code.

import {
  BASE_FEE,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { CHARITY_WALLET, TESTNET_CONTRACT } from "./onchain";
import { cleanText, isValidStellarAddress } from "./validate";
import { privateChallengeIds } from "./privateServer";

const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK = Networks.TESTNET;
const SCAN_LIMIT = 200;
const BATCH = 20;
const CACHE_MS = 30_000;

export type DiscoveryGroup = "active" | "upcoming" | "ended";
export type DiscoverySort = "latest" | "trending" | "ending";

export interface LiveListItem {
  id: string;
  title: string;
  creator: string;
  referee: string;
  stakeStroops: string;
  potStroops: string;
  participantCount: number;
  pendingCheckins: number;
  mode: "split" | "charity";
  status: "open" | "settled" | "cancelled";
  group: DiscoveryGroup;
  startTime: number;
  endTime: number;
  numPeriods: number;
  requiredCheckins: number;
  trendingScore: number;
}

/**
 * Scripted test challenges must never fill the public list. The E2E
 * script deploys a fresh contract and titles its scenarios
 * "E2E split ending", "E2E viral over-cap" and so on; when that
 * contract becomes the live one, those spam titles are hidden here.
 * Rule: a title starting with the word E2E (any case) is a scripted
 * test challenge. Normal user titles are never hidden, and the API
 * reports how many were hidden so the filter is not silent.
 */
export function isScriptedTestTitle(title: string): boolean {
  return /^e2e\b/i.test(title.trim());
}

export interface DiscoveryResult {
  items: LiveListItem[];
  /** Challenges matching the filters, inside the scanned window. */
  total: number;
  /** Total challenges ever created on the contract. */
  contractCount: number;
  /** How many newest challenges were scanned. */
  scanned: number;
  counts: Record<DiscoveryGroup, number>;
  /** Scripted E2E test challenges hidden from the public list. */
  hiddenTestCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  fetchedAt: string;
}

const server = new rpc.Server(RPC_URL);
let cache: { at: number; items: LiveListItem[]; contractCount: number } | null =
  null;
let inflight: Promise<{ items: LiveListItem[]; contractCount: number }> | null =
  null;

async function simulateRead(fn: string, args: xdr.ScVal[]): Promise<unknown> {
  const account = await server.getAccount(CHARITY_WALLET);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(new Contract(TESTNET_CONTRACT).call(fn, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

function asBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  return 0n;
}

function groupOf(
  status: LiveListItem["status"],
  startTime: number,
  endTime: number,
  nowSec: number,
): DiscoveryGroup {
  if (status !== "open" || nowSec >= endTime) return "ended";
  if (nowSec < startTime) return "upcoming";
  return "active";
}

/**
 * Trending score, plain definition: people in the challenge count
 * most, proof waiting for the referee shows live activity, pot size
 * adds a little, and newer challenges get a small recency lift so a
 * fresh challenge with real players can surface.
 */
function trendingScore(item: Omit<LiveListItem, "trendingScore">, contractCount: number): number {
  const potXlm = Number(BigInt(item.potStroops)) / 10_000_000;
  const recency = contractCount > 0 ? (Number(item.id) / contractCount) * 5 : 0;
  const score =
    item.participantCount * 10 +
    item.pendingCheckins * 5 +
    Math.log10(1 + potXlm) * 2 +
    recency;
  // Ended challenges keep a score for ordering inside the Ended tab,
  // but live challenges should win the Trending list overall.
  return item.group === "ended" ? score * 0.01 : score;
}

function parseItem(id: number, raw: unknown, contractCount: number): LiveListItem | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  const nowSec = Math.floor(Date.now() / 1000);
  const startTime = Number(asBigInt(c.start_time));
  const endTime = Number(asBigInt(c.end_time));
  const statusNum = typeof c.status === "number" ? c.status : 0;
  const status = statusNum === 1 ? "settled" : statusNum === 2 ? "cancelled" : "open";
  const base: Omit<LiveListItem, "trendingScore"> = {
    id: String(id),
    title: cleanText(c.title, 140) || "Untitled challenge",
    creator: isValidStellarAddress(c.creator) ? c.creator : "",
    referee: isValidStellarAddress(c.referee) ? c.referee : "",
    stakeStroops: asBigInt(c.stake).toString(),
    potStroops: asBigInt(c.pot).toString(),
    participantCount: Number(asBigInt(c.participant_count)),
    pendingCheckins: Number(asBigInt(c.pending_checkins)),
    mode: c.mode === 1 ? "charity" : "split",
    status,
    group: groupOf(status, startTime, endTime, nowSec),
    startTime,
    endTime,
    numPeriods: Number(c.num_periods ?? 0),
    requiredCheckins: Number(c.required_checkins ?? 0),
  };
  return { ...base, trendingScore: trendingScore(base, contractCount) };
}

async function fetchWindow(): Promise<{ items: LiveListItem[]; contractCount: number }> {
  const count = Number(asBigInt(await simulateRead("challenge_count", [])));
  const newest = count;
  const oldest = Math.max(1, count - SCAN_LIMIT + 1);
  const ids: number[] = [];
  for (let id = newest; id >= oldest; id--) ids.push(id);
  const items: LiveListItem[] = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    const rows = await Promise.all(
      batch.map(async (id) => {
        try {
          const raw = await simulateRead("get_challenge", [
            nativeToScVal(BigInt(id), { type: "u64" }),
          ]);
          return parseItem(id, raw, count);
        } catch {
          return null;
        }
      }),
    );
    for (const row of rows) if (row) items.push(row);
  }
  return { items, contractCount: count };
}

async function windowCached(refresh: boolean) {
  if (!refresh && cache && Date.now() - cache.at < CACHE_MS) return cache;
  if (!inflight) {
    inflight = fetchWindow()
      .then((result) => {
        cache = { at: Date.now(), ...result };
        return result;
      })
      .finally(() => {
        inflight = null;
      });
  }
  const result = await inflight;
  return { at: cache?.at ?? Date.now(), ...result };
}

export async function listLiveChallenges(opts: {
  sort?: string;
  group?: string;
  page?: number;
  pageSize?: number;
  q?: string;
  refresh?: boolean;
}): Promise<DiscoveryResult> {
  const sort: DiscoverySort =
    opts.sort === "trending" || opts.sort === "ending" ? opts.sort : "latest";
  const group: DiscoveryGroup | "all" =
    opts.group === "active" || opts.group === "upcoming" || opts.group === "ended"
      ? opts.group
      : "all";
  const pageSize = Math.min(50, Math.max(1, Math.trunc(opts.pageSize ?? 10) || 10));
  const q = (opts.q ?? "").trim().toLowerCase().slice(0, 120);

  const { items: scannedItems, contractCount, at } = await windowCached(!!opts.refresh);
  // Private challenges never appear in the public list, in search,
  // or in the counts. Checked fresh on every request so a newly
  // private challenge disappears at once, cache or not.
  const privateIds = await privateChallengeIds().catch(() => new Set<string>());
  const all = scannedItems.filter(
    (i) => !isScriptedTestTitle(i.title) && !privateIds.has(i.id),
  );
  // Only scripted test challenges count here. Private challenges
  // are not test spam, and counting them would leak how many
  // private challenges exist to anyone reading the API.
  const hiddenTestCount = scannedItems.filter((i) =>
    isScriptedTestTitle(i.title),
  ).length;

  const counts: Record<DiscoveryGroup, number> = { active: 0, upcoming: 0, ended: 0 };
  for (const item of all) counts[item.group]++;

  let filtered = group === "all" ? [...all] : all.filter((i) => i.group === group);
  if (q) {
    filtered = filtered.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.id === q ||
        i.referee.toLowerCase().includes(q) ||
        i.creator.toLowerCase().includes(q),
    );
  }

  if (sort === "latest") {
    filtered.sort((a, b) => Number(b.id) - Number(a.id));
  } else if (sort === "trending") {
    filtered.sort((a, b) => b.trendingScore - a.trendingScore || Number(b.id) - Number(a.id));
  } else {
    // Ending soon: soonest end first, already ended last.
    const nowSec = Math.floor(Date.now() / 1000);
    filtered.sort((a, b) => {
      const aEnded = a.endTime <= nowSec ? 1 : 0;
      const bEnded = b.endTime <= nowSec ? 1 : 0;
      return aEnded - bEnded || a.endTime - b.endTime;
    });
  }

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Math.trunc(opts.page ?? 1) || 1));
  const items = filtered.slice((page - 1) * pageSize, page * pageSize);

  return {
    items,
    total,
    contractCount,
    scanned: scannedItems.length,
    hiddenTestCount,
    counts,
    page,
    pageSize,
    totalPages,
    fetchedAt: new Date(at).toISOString(),
  };
}
