"use client";

// Live Stellar testnet staking against the deployed Forfeit contract.
//
// Every write follows the same honest path:
//   build -> simulate on the testnet RPC -> show the user a plain
//   summary -> wallet signs (the wallet shows the real transaction)
//   -> submit -> poll until the network confirms or fails.
// Nothing is faked: a success message only appears with a real
// transaction hash that links to the public explorer.
//
// Testnet only. The RPC URL and network passphrase are fixed in code
// and are never taken from user input, storage or the URL.

import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Networks,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { TESTNET_CONTRACT } from "./onchain";
import { signWithWallet, TESTNET_PASSPHRASE } from "./wallet";
import { cleanText, isValidStellarAddress } from "./validate";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
const NETWORK = Networks.TESTNET;
// Native XLM Stellar Asset Contract on testnet, derived from the
// passphrase rather than pasted, so it cannot drift from the network.
export const XLM_SAC = Asset.native().contractId(NETWORK);

export const explorerTx = (hash: string) =>
  `https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(hash)}`;
export const explorerAccount = (address: string) =>
  `https://stellar.expert/explorer/testnet/account/${encodeURIComponent(address)}`;
export const explorerContract = `https://stellar.expert/explorer/testnet/contract/${TESTNET_CONTRACT}`;

export type LiveMode = "split" | "charity";
export type LiveStatus = "open" | "settled" | "cancelled";

export interface LiveChallenge {
  id: bigint;
  creator: string;
  referee: string;
  title: string;
  stakeStroops: bigint;
  asset: string;
  startTime: number; // unix seconds
  endTime: number;
  periodSecs: number;
  numPeriods: number;
  requiredCheckins: number;
  maxParticipants: number;
  mode: LiveMode;
  status: LiveStatus;
  potStroops: bigint;
  participantCount: number;
  /** Check-ins waiting for referee review, across all players. */
  pendingCheckins: number;
}

export interface LiveParticipant {
  address: string;
  confirmedCheckins: number;
  /** Submitted check-ins the referee has not reviewed yet. */
  pendingCheckins: number;
  failed: boolean;
}

export interface LiveCheckin {
  status: "pending" | "confirmed" | "rejected";
  proofHashHex: string;
}

export class LiveError extends Error {}

const server = new rpc.Server(RPC_URL);

// A throwaway source account for read-only simulation. Simulation
// never signs or submits, so no key is needed; the account only has
// to exist on testnet. We use the charity pool wallet, which is
// public and funded. Reads cannot move its money.
import { CHARITY_WALLET } from "./onchain";

const addr = (pub: string) => new Address(pub).toScVal();
const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: "u64" });
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const str = (s: string) => nativeToScVal(s, { type: "string" });

function contractCall(fn: string, args: xdr.ScVal[]) {
  return new Contract(TESTNET_CONTRACT).call(fn, ...args);
}

/** Map contract error codes (contracts/forfeit/src/lib.rs) to plain words. */
const CONTRACT_ERRORS: Record<number, string> = {
  1: "Those challenge settings are not allowed. Check the stake, dates and check-in numbers.",
  2: "That challenge does not exist on testnet. Check the challenge number.",
  3: "This challenge is no longer open.",
  4: "You have already joined this challenge.",
  5: "This challenge is full.",
  6: "The referee cannot join their own challenge.",
  7: "Joining closed when this challenge started.",
  8: "That wallet has not joined this challenge.",
  9: "That player has already failed, so they cannot check in.",
  10: "Check-ins are only open while the challenge is running.",
  11: "You already checked in for this period. Wait for the referee.",
  12: "There is no check-in to review for that player and period.",
  13: "That check-in was already reviewed.",
  14: "That player can still finish, so they cannot be marked failed yet.",
  15: "That player is already marked failed.",
  16: "Payouts cannot run yet. The challenge must end first, and if proof is still waiting for the referee, payouts wait up to 3 extra days so the referee can finish reviewing.",
  17: "It is too late to cancel. The challenge has already started.",
  18: "That period does not exist in this challenge.",
  19: "Those numbers are too large. Lower the stake or the player limit.",
  20: "It is too late to leave. The challenge has already started.",
};

function plainError(raw: string): string {
  const match = raw.match(/Error\(Contract, #(\d+)\)/);
  if (match) {
    const known = CONTRACT_ERRORS[Number(match[1])];
    if (known) return known;
  }
  if (/UnexpectedSize|unexpected.*arg|InvalidAction/i.test(raw)) {
    return "This page and the deployed testnet contract do not match yet, so the network refused the call. Nothing was sent or charged.";
  }
  if (/insufficient|underfunded|balance/i.test(raw)) {
    return "Your wallet does not have enough testnet XLM for this. Get free testnet XLM below, then try again.";
  }
  if (/account.*not found|not exist/i.test(raw)) {
    return "Your wallet account does not exist on testnet yet. Get free testnet XLM below to create it, then try again.";
  }
  return "The network refused this. Nothing was sent or charged. Check the details and try again.";
}

async function simulateRead(fn: string, args: xdr.ScVal[]): Promise<unknown> {
  const account = await server.getAccount(CHARITY_WALLET);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(contractCall(fn, args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new LiveError(plainError(sim.error));
  }
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

function asBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  return 0n;
}

function parseChallenge(id: bigint, raw: unknown): LiveChallenge {
  const c = raw as Record<string, unknown>;
  const modeRaw = c.mode;
  const statusRaw = c.status;
  // Contract enums encode as u32 discriminants (Split 0, Charity 1;
  // Open 0, Settled 1, Cancelled 2). scValToNative may also surface
  // them as tagged objects depending on SDK version, so accept both.
  const enumValue = (v: unknown): number => {
    if (typeof v === "number") return v;
    if (v && typeof v === "object") {
      const tag = (v as { tag?: string }).tag;
      if (tag === "Split" || tag === "Open") return 0;
      if (tag === "Charity" || tag === "Settled") return 1;
      if (tag === "Cancelled") return 2;
    }
    return 0;
  };
  return {
    id,
    // Addresses and title come from the chain, which anyone can write
    // to. Validate and clean before display: React escapes text, and
    // cleanText also strips bidi controls that can spoof a title.
    creator: isValidStellarAddress(c.creator) ? c.creator : "",
    referee: isValidStellarAddress(c.referee) ? c.referee : "",
    title: cleanText(c.title, 140) || "Untitled challenge",
    stakeStroops: asBigInt(c.stake),
    asset: String(c.asset ?? ""),
    startTime: Number(asBigInt(c.start_time)),
    endTime: Number(asBigInt(c.end_time)),
    periodSecs: Number(asBigInt(c.period_secs)),
    numPeriods: Number(c.num_periods ?? 0),
    requiredCheckins: Number(c.required_checkins ?? 0),
    maxParticipants: Number(c.max_participants ?? 0),
    mode: enumValue(modeRaw) === 1 ? "charity" : "split",
    status:
      enumValue(statusRaw) === 1
        ? "settled"
        : enumValue(statusRaw) === 2
          ? "cancelled"
          : "open",
    potStroops: asBigInt(c.pot),
    participantCount: Number(c.participant_count ?? 0),
    pendingCheckins: Number(c.pending_checkins ?? 0),
  };
}

export async function fetchLiveChallenge(id: bigint): Promise<LiveChallenge> {
  const raw = await simulateRead("get_challenge", [u64(id)]);
  if (!raw) throw new LiveError("That challenge does not exist on testnet.");
  return parseChallenge(id, raw);
}

/**
 * The staking asset fixed in the contract constructor (get_asset).
 * Returns null if the deployed contract predates get_asset or the
 * read fails, so the UI can warn on a known mismatch without
 * blocking on an unknown.
 */
export async function fetchContractAsset(): Promise<string | null> {
  try {
    const raw = await simulateRead("get_asset", []);
    return typeof raw === "string" && raw ? raw : null;
  } catch {
    return null;
  }
}

export async function fetchChallengeCount(): Promise<bigint> {
  const raw = await simulateRead("challenge_count", []);
  return asBigInt(raw);
}

export async function fetchParticipants(id: bigint): Promise<LiveParticipant[]> {
  const list = (await simulateRead("get_participants", [u64(id)])) as unknown[];
  const addresses = (Array.isArray(list) ? list : []).map(String);
  const valid = addresses.filter((a) => isValidStellarAddress(a)).slice(0, 50);
  return Promise.all(
    valid.map(async (address) => {
      const raw = (await simulateRead("get_participant", [
        u64(id),
        addr(address),
      ])) as Record<string, unknown> | null;
      return {
        address,
        confirmedCheckins: Number(raw?.confirmed_checkins ?? 0),
        pendingCheckins: Number(raw?.pending_checkins ?? 0),
        failed: Boolean(raw?.failed),
      };
    }),
  );
}

export async function fetchCheckin(
  id: bigint,
  participant: string,
  period: number,
): Promise<LiveCheckin | null> {
  const raw = (await simulateRead("get_checkin", [
    u64(id),
    addr(participant),
    u32(period),
  ])) as Record<string, unknown> | null;
  if (!raw) return null;
  const statusRaw = raw.status;
  const status =
    statusRaw === 1 || (statusRaw as { tag?: string })?.tag === "Confirmed"
      ? "confirmed"
      : statusRaw === 2 || (statusRaw as { tag?: string })?.tag === "Rejected"
        ? "rejected"
        : "pending";
  const hashBytes = raw.proof_hash as Uint8Array | undefined;
  const proofHashHex = hashBytes
    ? Array.from(hashBytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
    : "";
  return { status, proofHashHex };
}

/** Testnet XLM balance in stroops, or null if the account is unfunded. */
export async function fetchBalanceStroops(address: string): Promise<bigint | null> {
  if (!isValidStellarAddress(address)) return null;
  try {
    const account = await server.getAccount(CHARITY_WALLET);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK,
    })
      .addOperation(new Contract(XLM_SAC).call("balance", addr(address)))
      .setTimeout(60)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) return null;
    return sim.result?.retval ? asBigInt(scValToNative(sim.result.retval)) : null;
  } catch {
    return null;
  }
}

/**
 * Ask Friendbot to fund a testnet account. Testnet only, free test
 * money, and only ever for the address the user connected.
 */
export async function fundWithFriendbot(address: string): Promise<void> {
  if (!isValidStellarAddress(address)) {
    throw new LiveError("Connect a wallet first, then get free testnet XLM.");
  }
  let res: Response;
  try {
    res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(address)}`);
  } catch {
    throw new LiveError("Friendbot could not be reached. Try again in a minute.");
  }
  if (!res.ok) {
    throw new LiveError(
      "Friendbot could not fund this wallet. It may already be funded, or Friendbot is busy. Try again in a minute.",
    );
  }
}

export interface TxResult {
  hash: string;
  returnValue: unknown;
}

/**
 * Build, simulate, sign in the wallet, submit and wait for a contract
 * call. Simulation runs before signing, so a call the contract would
 * reject never reaches the wallet. The fee the network quoted is
 * returned through onQuote so the UI can show it before signing.
 */
export async function sendContractCall(opts: {
  from: string;
  fn: string;
  args: xdr.ScVal[];
  onQuote?: (feeStroops: bigint) => void;
  onStage?: (stage: "simulating" | "signing" | "submitting" | "confirming") => void;
}): Promise<TxResult> {
  const { from, fn, args } = opts;
  if (!isValidStellarAddress(from)) {
    throw new LiveError("Connect a wallet first.");
  }
  opts.onStage?.("simulating");
  let account;
  try {
    account = await server.getAccount(from);
  } catch {
    throw new LiveError(
      "Your wallet account does not exist on testnet yet. Get free testnet XLM first, then try again.",
    );
  }
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(contractCall(fn, args))
    .setTimeout(180)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new LiveError(plainError(sim.error));
  }
  opts.onQuote?.(BigInt(sim.minResourceFee) + BigInt(BASE_FEE));

  const prepared = rpc.assembleTransaction(tx, sim).build();
  opts.onStage?.("signing");
  const signedXdr = await signWithWallet(prepared.toXDR(), from);
  // Re-parse what the wallet returned and check it is still the
  // testnet transaction we built, from the connected account.
  let signed: Transaction;
  try {
    signed = new Transaction(signedXdr, TESTNET_PASSPHRASE);
  } catch {
    throw new LiveError("Your wallet returned something we could not read. Nothing was sent.");
  }
  if (signed.source !== from) {
    throw new LiveError(
      "A different account signed than the one connected. Nothing was sent.",
    );
  }
  // The wallet must return the exact call we simulated: same source,
  // same sequence, same single contract operation with the same
  // arguments and auth entries, and at least one signature. A wallet
  // (or anything impersonating one) that swaps the operation, the
  // amount inside it, or the recipient is stopped here, before
  // anything reaches the network. The fee may differ, because the
  // wallet shows the fee to the user when they approve.
  const opFingerprint = (tx: Transaction): string => {
    if (tx.operations.length !== 1) return "";
    const op = tx.operations[0] as {
      type?: string;
      func?: { toXDR: (format: string) => string };
      auth?: { toXDR: (format: string) => string }[];
    };
    if (op.type !== "invokeHostFunction" || !op.func) return "";
    const auth = (op.auth ?? []).map((entry) => entry.toXDR("base64")).join(",");
    return `${op.func.toXDR("base64")}|${auth}`;
  };
  if (
    signed.sequence !== prepared.sequence ||
    opFingerprint(signed) === "" ||
    opFingerprint(signed) !== opFingerprint(prepared) ||
    signed.signatures.length === 0
  ) {
    throw new LiveError(
      "Your wallet returned a different transaction than the one shown. Nothing was sent. Try again.",
    );
  }

  opts.onStage?.("submitting");
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR") {
    throw new LiveError(
      "The network refused this transaction. Nothing was charged. Try again.",
    );
  }
  opts.onStage?.("confirming");
  let got = await server.getTransaction(sent.hash);
  for (let i = 0; i < 45 && got.status === "NOT_FOUND"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    got = await server.getTransaction(sent.hash);
  }
  if (got.status !== "SUCCESS") {
    throw new LiveError(
      got.status === "FAILED"
        ? `The transaction failed on testnet. No stake moved. Transaction ${sent.hash} is on the explorer if you want to check it.`
        : `The network has not confirmed this yet. Check transaction ${sent.hash} on the explorer before trying again, so you do not pay twice.`,
    );
  }
  return {
    hash: sent.hash,
    returnValue: got.returnValue ? scValToNative(got.returnValue) : null,
  };
}

// ---- Typed contract calls -------------------------------------------------

export interface CreateLiveParams {
  creator: string;
  referee: string;
  title: string;
  stakeStroops: bigint;
  startTime: number; // unix seconds, must be in the future
  periodSecs: number;
  numPeriods: number;
  requiredCheckins: number;
  maxParticipants: number;
  mode: LiveMode;
}

export async function createLiveChallenge(
  params: CreateLiveParams,
  hooks?: { onQuote?: (fee: bigint) => void; onStage?: (s: string) => void },
): Promise<{ hash: string; id: bigint }> {
  // Mirror the contract bounds here so bad settings fail in plain
  // words before the wallet is ever asked to sign. The contract
  // checks all of this again on-chain.
  const nowSec = Math.floor(Date.now() / 1000);
  const titleBytes = new TextEncoder().encode(params.title).length;
  if (
    !isValidStellarAddress(params.creator) ||
    !isValidStellarAddress(params.referee) ||
    titleBytes === 0 ||
    titleBytes > 128 ||
    params.stakeStroops <= 0n ||
    params.startTime <= nowSec ||
    params.startTime > nowSec + 30 * 86400 ||
    params.periodSecs <= 0 ||
    params.numPeriods < 1 ||
    params.numPeriods > 366 ||
    params.periodSecs * params.numPeriods > 90 * 86400 ||
    params.requiredCheckins < 1 ||
    params.requiredCheckins > params.numPeriods ||
    params.maxParticipants < 2 ||
    params.maxParticipants > 50
  ) {
    throw new LiveError(
      "Those challenge settings are not allowed. Check the referee address, stake, start time, periods and player limit.",
    );
  }
  // No asset argument: the staking asset (testnet XLM) is fixed in
  // the contract constructor at deploy time, so a creator can never
  // point a challenge at a fake token. See contracts/forfeit.
  const result = await sendContractCall({
    from: params.creator,
    fn: "create_challenge",
    args: [
      addr(params.creator),
      addr(params.referee),
      str(params.title),
      i128(params.stakeStroops),
      u64(params.startTime),
      u64(params.periodSecs),
      u32(params.numPeriods),
      u32(params.requiredCheckins),
      u32(params.maxParticipants),
      // SettlementMode is a contract enum: Split 0, Charity 1 (u32).
      u32(params.mode === "charity" ? 1 : 0),
    ],
    onQuote: hooks?.onQuote,
    onStage: hooks?.onStage as never,
  });
  return { hash: result.hash, id: asBigInt(result.returnValue) };
}

export const joinLive = (id: bigint, participant: string, hooks?: Hooks) =>
  sendContractCall({
    from: participant,
    fn: "join",
    args: [u64(id), addr(participant)],
    ...hooks,
  });

export const submitLiveCheckin = (
  id: bigint,
  participant: string,
  proofHashHex: string,
  hooks?: Hooks,
) => {
  if (!/^[0-9a-f]{64}$/.test(proofHashHex)) {
    throw new LiveError("Proof hash is missing. Add proof and try again.");
  }
  const bytes = new Uint8Array(
    proofHashHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)),
  );
  return sendContractCall({
    from: participant,
    fn: "submit_checkin",
    args: [u64(id), addr(participant), xdr.ScVal.scvBytes(bytes)],
    ...hooks,
  });
};

export const confirmLiveCheckin = (
  id: bigint,
  referee: string,
  participant: string,
  period: number,
  hooks?: Hooks,
) =>
  sendContractCall({
    from: referee,
    fn: "confirm_checkin",
    args: [u64(id), addr(participant), u32(period)],
    ...hooks,
  });

export const rejectLiveCheckin = (
  id: bigint,
  referee: string,
  participant: string,
  period: number,
  hooks?: Hooks,
) =>
  sendContractCall({
    from: referee,
    fn: "reject_checkin",
    args: [u64(id), addr(participant), u32(period)],
    ...hooks,
  });

export const markFailedLive = (
  id: bigint,
  caller: string,
  participant: string,
  hooks?: Hooks,
) =>
  sendContractCall({
    from: caller,
    fn: "mark_failed",
    args: [u64(id), addr(participant)],
    ...hooks,
  });

export const settleLive = (id: bigint, caller: string, hooks?: Hooks) =>
  sendContractCall({ from: caller, fn: "settle", args: [u64(id)], ...hooks });

export const leaveLive = (id: bigint, participant: string, hooks?: Hooks) =>
  sendContractCall({
    from: participant,
    fn: "leave",
    args: [u64(id), addr(participant)],
    ...hooks,
  });

export const cancelLive = (id: bigint, creator: string, hooks?: Hooks) =>
  sendContractCall({ from: creator, fn: "cancel", args: [u64(id)], ...hooks });

interface Hooks {
  onQuote?: (feeStroops: bigint) => void;
  onStage?: (stage: "simulating" | "signing" | "submitting" | "confirming") => void;
}
