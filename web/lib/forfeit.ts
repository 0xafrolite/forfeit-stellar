// Forfeit domain types + settlement maths.
// Types mirror the Soroban escrow contract described in
// FORFEIT_OVERVIEW_ARCHITECTURE.md (Challenge / Participant / Checkin).
// All money maths is integer stroops (1 XLM = 10,000,000 stroops),
// exactly as the contract computes it. No floating-point money anywhere.

export type SettlementMode = "split" | "charity";
export type ParticipantStatus = "active" | "failed" | "finished";
export type ChallengeStatus = "open" | "active" | "ended" | "settled";
export type CellStatus =
  | "confirmed"
  | "pending"
  | "rejected"
  | "missed"
  | "upcoming"
  | "none";
export type CheckinStatus = "pending" | "confirmed" | "rejected";

export interface Checkin {
  id: string;
  participantId: string;
  /** 1-indexed day / period within the challenge. */
  day: number;
  proofText: string;
  /** Uploaded proof file name and size, when a photo was attached. */
  proofFileName?: string;
  proofFileSize?: number;
  /** SHA-256 hex of the proof payload, the value that goes on-chain in live mode. */
  proofHash: string;
  status: CheckinStatus;
  submittedLabel: string;
}

export interface Participant {
  id: string;
  name: string;
  /** Display label only in demo mode. Never a fabricated real address. */
  addressLabel: string;
  status: ParticipantStatus;
  /** One cell per challenge day, index 0 = day 1. */
  days: CellStatus[];
  /** Demo only: true once this finisher has claimed their payout. */
  claimed?: boolean;
}

export interface Challenge {
  id: string;
  title: string;
  goal: string;
  /** Per-participant stake, in stroops, stored as a decimal string (bigint-safe in JSON). */
  stakeStroops: string;
  durationDays: number;
  requiredCheckins: number;
  refereeName: string;
  refereeAddress: string;
  /** ISO date the challenge starts. Joining closes when it starts. */
  startDate?: string;
  /** ISO date-time the challenge starts. Joining closes at this moment. */
  startAt?: string;
  mode: SettlementMode;
  status: ChallengeStatus;
  /** 1-indexed current simulated day. durationDays + 1 once ended. */
  currentDay: number;
  participants: Participant[];
  checkins: Checkin[];
  isDemo: boolean;
  createdLabel: string;
}

export const STROOPS_PER_XLM = 10_000_000n;

/** Parse a user-entered XLM amount ("20", "2.5", "0.0000001") into stroops. Null if invalid. */
export function xlmToStroops(input: string): bigint | null {
  const trimmed = input.trim();
  // Whole part capped at 12 digits so a pasted monster number can
  // never build an absurd BigInt or a broken display.
  if (!/^\d{1,12}(\.\d{1,7})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const stroops =
    BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, "0") || "0");
  return stroops;
}

/** Exact XLM rendering of a stroop amount, trailing zeros trimmed (max 7 dp). */
export function formatXlmExact(stroops: bigint): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const frac = (abs % STROOPS_PER_XLM).toString().padStart(7, "0");
  const trimmed = frac.replace(/0+$/, "");
  const body = trimmed ? `${whole.toString()}.${trimmed}` : whole.toString();
  return negative ? `-${body}` : body;
}

/** Friendly 2-dp display. Always pair with the exact value so dust is never hidden. */
export function formatXlmApprox(stroops: bigint): string {
  const exact = Number(formatXlmExact(stroops));
  return exact.toLocaleString("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function potStroops(challenge: Challenge): bigint {
  return BigInt(challenge.stakeStroops) * BigInt(challenge.participants.length);
}

export function confirmedCount(p: Participant): number {
  return p.days.filter((d) => d === "confirmed").length;
}

/**
 * Who counts as a finisher for settlement.
 * - Once ended/settled: status === "finished".
 * - While live (projection): still-active participants, assuming they finish.
 */
export function finishersOf(challenge: Challenge): Participant[] {
  if (challenge.status === "ended" || challenge.status === "settled") {
    return challenge.participants.filter((p) => p.status === "finished");
  }
  return challenge.participants.filter((p) => p.status === "active");
}

export interface PayoutRow {
  recipient: string;
  /** Demo participant id, when the row is a person. */
  participantId?: string;
  kind: "finisher" | "failed" | "charity";
  stroops: bigint;
  note: string;
}

export interface Settlement {
  pot: bigint;
  rows: PayoutRow[];
  /** Remainder stroops routed to charity in split mode (0n when it divides evenly). */
  dustStroops: bigint;
  finisherCount: number;
  projected: boolean;
}

/**
 * Settlement maths, mirroring the contract. `settle` finalizes who
 * finished and what each finisher can claim; winners then claim
 * their own payout, so finalizing never pays finishers directly:
 * - Split mode: finishers split the whole pot equally (integer division);
 *   the remainder ("dust") goes to charity so nothing strands in escrow.
 * - Charity mode: finishers get their own stake back; forfeited stakes go to charity.
 * - Nobody finishes: the entire pot goes to charity.
 * Failed participants always receive 0.
 */
export function computeSettlement(challenge: Challenge): Settlement {
  const pot = potStroops(challenge);
  const stake = BigInt(challenge.stakeStroops);
  const finishers = finishersOf(challenge);
  const projected =
    challenge.status !== "ended" && challenge.status !== "settled";
  const rows: PayoutRow[] = [];
  let dust = 0n;

  if (challenge.participants.length === 0) {
    return { pot, rows, dustStroops: 0n, finisherCount: 0, projected };
  }

  if (finishers.length === 0) {
    rows.push({
      recipient: "Forfeit charity pool",
      kind: "charity",
      stroops: pot,
      note: "Nobody finished, so the charity pool gets the whole pot",
    });
  } else if (challenge.mode === "split") {
    const each = pot / BigInt(finishers.length);
    dust = pot - each * BigInt(finishers.length);
    for (const f of finishers) {
      rows.push({
        recipient: f.name,
        participantId: f.id,
        kind: "finisher",
        stroops: each,
        note:
          finishers.length === 1
            ? "Only winner, takes the whole pot"
            : `Shared equally by ${finishers.length} winners`,
      });
    }
    if (dust > 0n) {
      rows.push({
        recipient: "Forfeit charity pool",
        kind: "charity",
        stroops: dust,
        note: "Small leftover amount goes to the charity pool",
      });
    }
  } else {
    // Charity mode
    for (const f of finishers) {
      rows.push({
        recipient: f.name,
        participantId: f.id,
        kind: "finisher",
        stroops: stake,
        note: "Gets their money back",
      });
    }
    const forfeits = pot - stake * BigInt(finishers.length);
    if (forfeits > 0n) {
      rows.push({
        recipient: "Forfeit charity pool",
        kind: "charity",
        stroops: forfeits,
        note: "Money from people who failed",
      });
    }
  }

  for (const p of challenge.participants) {
    if (p.status === "failed") {
      rows.push({
        recipient: p.name,
        participantId: p.id,
        kind: "failed",
        stroops: 0n,
        note: "Failed, money lost",
      });
    }
  }

  return {
    pot,
    rows,
    dustStroops: dust,
    finisherCount: finishers.length,
    projected,
  };
}

/** SHA-256 hex digest via WebCrypto, same proof-hash idea as the live flow. */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** SHA-256 hex of raw bytes, used to hash the actual proof file. */
export async function sha256HexBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}


export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

