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
import { isValidStellarAddress } from "./validate";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
const NETWORK = Networks.TESTNET;
// Native XLM Stellar Asset Contract on testnet, derived from the
// passphrase rather than pasted, so it cannot drift from the network.
export const XLM_SAC = Asset.native().contractId(NETWORK);

export const explorerTx = (hash: string) =>
  `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerAccount = (address: string) =>
  `https://stellar.expert/explorer/testnet/account/${address}`;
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
}

export interface LiveParticipant {
  address: string;
  confirmedCheckins: number;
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
  16: "The challenge has not ended yet, so payouts cannot run.",
  17: "It is too late to cancel. The challenge has already started.",
  18: "That period does not exist in this challenge.",
};

function plainError(raw: string): string {
  const match = raw.match(/Error\(Contract, #(\d+)\)/);
  if (match) {
    const known = CONTRACT_ERRORS[Number(match[1])];
    if (known) return known;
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
    creator: String(c.creator ?? ""),
    referee: String(c.referee ?? ""),
    title: String(c.title ?? ""),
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
  };
}

export async function fetchLiveChallenge(id: bigint): Promise<LiveChallenge> {
  const raw = await simulateRead("get_challenge", [u64(id)]);
  if (!raw) throw new LiveError("That challenge does not exist on testnet.");
  return parseChallenge(id, raw);
}

export async function fetchChallengeCount(): Promise<bigint> {
  const raw = await simulateRead("challenge_count", []);
  return asBigInt(raw);
}

export async function fetchParticipants(id: bigint): Promise<LiveParticipant[]> {
  const list = (await simulateRead("get_participants", [u64(id)])) as unknown[];
  const addresses = (Array.isArray(list) ? list : []).map(String);
  const out: LiveParticipant[] = [];
  for (const address of addresses) {
    const raw = (await simulateRead("get_participant", [u64(id), addr(address)])) as
      | Record<string, unknown>
      | null;
    out.push({
      address,
      confirmedCheckins: Number(raw?.confirmed_checkins ?? 0),
      failed: Boolean(raw?.failed),
    });
  }
  return out;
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
        ? "The transaction failed on testnet. No stake moved. Check the explorer link and try again."
        : "The network has not confirmed this yet. Check the explorer before trying again, so you do not pay twice.",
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
  const result = await sendContractCall({
    from: params.creator,
    fn: "create_challenge",
    args: [
      addr(params.creator),
      addr(params.referee),
      str(params.title),
      i128(params.stakeStroops),
      addr(XLM_SAC),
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

export const cancelLive = (id: bigint, creator: string, hooks?: Hooks) =>
  sendContractCall({ from: creator, fn: "cancel", args: [u64(id)], ...hooks });

interface Hooks {
  onQuote?: (feeStroops: bigint) => void;
  onStage?: (stage: "simulating" | "signing" | "submitting" | "confirming") => void;
}
