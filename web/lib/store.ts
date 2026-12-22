"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  CellStatus,
  Challenge,
  Checkin,
  Participant,
} from "./forfeit";
import { DEMO_CHALLENGE_ID, SEED_IDS, seedChallenges, seedDemoChallenge } from "./seed";
import { cleanText, isValidStellarAddress, safeFileName } from "./validate";

const STORAGE_KEY = "forfeit:v3";
const LEGACY_KEY = "forfeit:v2";

// Demo state lives in this browser only. It is validated field by
// field on load: anything malformed is dropped or repaired, never
// trusted. Tampering with it can only change what this browser shows
// in the free demo. It cannot move money, fake a payout, or change
// reputation anywhere else, because live challenges read their state
// from the testnet contract, not from here.

const CELL_STATUSES: CellStatus[] = [
  "confirmed",
  "pending",
  "rejected",
  "missed",
  "upcoming",
  "none",
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function intIn(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

function validParticipant(raw: unknown, durationDays: number): Participant | null {
  if (!isRecord(raw)) return null;
  const id = cleanText(raw.id, 80);
  const name = cleanText(raw.name, 60);
  if (!id || name.length < 1) return null;
  const status =
    raw.status === "failed" || raw.status === "finished" ? raw.status : "active";
  const rawDays = Array.isArray(raw.days) ? raw.days : [];
  const days: CellStatus[] = Array.from({ length: durationDays }, (_, i) => {
    const cell = rawDays[i];
    return CELL_STATUSES.includes(cell as CellStatus) ? (cell as CellStatus) : "upcoming";
  });
  return { id, name, addressLabel: "Demo player", status, days, claimed: raw.claimed === true };
}

function validCheckin(raw: unknown, participantIds: Set<string>, durationDays: number): Checkin | null {
  if (!isRecord(raw)) return null;
  const id = cleanText(raw.id, 80);
  const participantId = cleanText(raw.participantId, 80);
  if (!id || !participantIds.has(participantId)) return null;
  const day = intIn(raw.day, 1, Math.max(durationDays, 1), 0);
  if (day === 0) return null;
  const status =
    raw.status === "confirmed" || raw.status === "rejected" ? raw.status : "pending";
  const proofHash =
    typeof raw.proofHash === "string" && /^[0-9a-f]{64}$/.test(raw.proofHash)
      ? raw.proofHash
      : "Demo proof";
  return {
    id,
    participantId,
    day,
    proofText: cleanText(raw.proofText, 500),
    proofFileName:
      typeof raw.proofFileName === "string" ? safeFileName(raw.proofFileName) : undefined,
    proofFileSize:
      typeof raw.proofFileSize === "number" &&
      Number.isFinite(raw.proofFileSize) &&
      raw.proofFileSize >= 0 &&
      raw.proofFileSize <= 20 * 1024 * 1024
        ? Math.floor(raw.proofFileSize)
        : undefined,
    proofHash,
    status,
    submittedLabel: cleanText(raw.submittedLabel, 60) || `Day ${day}`,
  };
}

function validChallenge(raw: unknown): Challenge | null {
  if (!isRecord(raw)) return null;
  const id = cleanText(raw.id, 80);
  const title = cleanText(raw.title, 140);
  if (!id || title.length < 1) return null;
  // Stake must be a plain non-negative integer string within a sane
  // demo range, so BigInt maths can never throw or explode.
  const stakeStroops =
    typeof raw.stakeStroops === "string" && /^\d{1,18}$/.test(raw.stakeStroops)
      ? raw.stakeStroops
      : null;
  if (stakeStroops === null) return null;
  const durationDays = intIn(raw.durationDays, 1, 90, 0);
  if (durationDays === 0) return null;
  const requiredCheckins = intIn(raw.requiredCheckins, 1, durationDays, durationDays);
  const status =
    raw.status === "active" || raw.status === "ended" || raw.status === "settled"
      ? raw.status
      : "open";
  const startAt =
    typeof raw.startAt === "string" && !Number.isNaN(Date.parse(raw.startAt))
      ? new Date(raw.startAt).toISOString()
      : undefined;
  // No participant cap in the demo either. This high bound only
  // keeps a corrupted local store from hanging this browser.
  const participants = (Array.isArray(raw.participants) ? raw.participants : [])
    .slice(0, 10000)
    .map((p) => validParticipant(p, durationDays))
    .filter((p): p is Participant => p !== null);
  const participantIds = new Set(participants.map((p) => p.id));
  const checkins = (Array.isArray(raw.checkins) ? raw.checkins : [])
    .slice(0, 50000)
    .map((ci) => validCheckin(ci, participantIds, durationDays))
    .filter((ci): ci is Checkin => ci !== null);
  return {
    id,
    title,
    goal: cleanText(raw.goal, 600),
    stakeStroops,
    durationDays,
    requiredCheckins,
    refereeName: cleanText(raw.refereeName, 80) || "Referee",
    refereeAddress: isValidStellarAddress(raw.refereeAddress) ? raw.refereeAddress : "",
    startAt,
    mode: raw.mode === "charity" ? "charity" : "split",
    status,
    currentDay: intIn(raw.currentDay, 0, durationDays + 1, 0),
    participants,
    checkins,
    // Only the seeded ids may claim to be the demo; everything else
    // is a demo the user made in this browser. Either way it is
    // labelled demo in the UI and moves no money.
    isDemo: SEED_IDS.includes(id),
    createdLabel: "Demo challenge",
  };
}

function readStored(key: string): Challenge[] | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw || raw.length > 2_000_000) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.challenges)) return null;
    const seen = new Set<string>();
    const out: Challenge[] = [];
    for (const item of parsed.challenges.slice(0, 200)) {
      const challenge = validChallenge(item);
      if (challenge && !seen.has(challenge.id)) {
        seen.add(challenge.id);
        out.push(challenge);
      }
    }
    return out;
  } catch {
    return null;
  }
}

function load(): Challenge[] {
  const current = readStored(STORAGE_KEY);
  if (current && current.length > 0) {
    const missingSeeds = seedChallenges().filter(
      (s) => !current.some((c) => c.id === s.id),
    );
    return [...missingSeeds, ...current];
  }
  // First run on v3: keep any user-created challenges from v2, fresh seeds
  // with start times relative to now so Active, Upcoming and Ended read right.
  const legacy = readStored(LEGACY_KEY) ?? [];
  const mine = legacy.filter((c) => !SEED_IDS.includes(c.id));
  return [...seedChallenges(), ...mine];
}

function save(challenges: Challenge[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ challenges }));
  } catch {
    // Storage full/blocked, app still works in-memory for the session.
  }
}

/**
 * All demo challenges (seeded demo + user-created in this browser),
 * persisted locally. `ready` is false until the first client-side
 * load, so server markup never disagrees with stored state.
 */
export function useChallenges() {
  const [challenges, setChallenges] = useState<Challenge[]>(() => seedChallenges());
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setChallenges(load());
    setReady(true);
  }, []);

  const update = useCallback((next: Challenge[]) => {
    setChallenges(next);
    save(next);
  }, []);

  const updateChallenge = useCallback(
    (id: string, mutate: (c: Challenge) => Challenge) => {
      setChallenges((prev) => {
        const next = prev.map((c) => (c.id === id ? mutate(structuredClone(c)) : c));
        save(next);
        return next;
      });
    },
    [],
  );

  const addChallenge = useCallback((challenge: Challenge) => {
    setChallenges((prev) => {
      const next = [...prev, challenge];
      save(next);
      return next;
    });
  }, []);

  /** Restore the seeded demo; user-created challenges are kept. */
  const resetDemo = useCallback(() => {
    setChallenges((prev) => {
      const next = prev.map((c) => (c.id === DEMO_CHALLENGE_ID ? seedDemoChallenge() : c));
      save(next);
      return next;
    });
  }, []);

  return { challenges, ready, update, updateChallenge, addChallenge, resetDemo };
}
