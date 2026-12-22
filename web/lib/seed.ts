import type { Challenge, Checkin, Participant } from "./forfeit";
import { xlmToStroops } from "./forfeit";

export const DEMO_CHALLENGE_ID = "demo-6am-club";

// Seeded demo: "6am Club: 7 days", 4 friends × 20 XLM = 80 XLM pot.
// Day 6 of 7. King slept in on day 3 and is already failed.
// Adebajo + Sam have day-6 proof waiting on the referee; Presh hasn't
// checked in yet today, that's the judge's move.
// Proof hashes below are illustrative placeholders for seeded history,
// clearly labelled as such in the UI; hashes computed from check-ins
// submitted in the app are real SHA-256 digests.
const SEED_HASH_NOTE = "seeded demo proof";

function participant(
  id: string,
  name: string,
  status: Participant["status"],
  days: Participant["days"],
): Participant {
  return { id, name, addressLabel: "demo account (simulated)", status, days };
}

const C = "confirmed" as const;
const P = "pending" as const;
const M = "missed" as const;
const U = "upcoming" as const;
const N = "none" as const;

export function seedDemoChallenge(): Challenge {
  const checkins: Checkin[] = [
    {
      id: "seed-checkin-adebajo-d6",
      participantId: "p-adebajo",
      day: 6,
      proofText: "05:58 selfie by the window, daily code in frame (photo: sunrise-d6.jpg)",
      proofHash: "seeded-demo-hash, submit a check-in to compute a real SHA-256",
      status: "pending",
      submittedLabel: "Today, 05:58 (simulated)",
    },
    {
      id: "seed-checkin-sam-d6",
      participantId: "p-sam",
      day: 6,
      proofText: "Up and dressed, kettle on (photo: kitchen-0555.jpg)",
      proofHash: "seeded-demo-hash, submit a check-in to compute a real SHA-256",
      status: "pending",
      submittedLabel: "Today, 05:55 (simulated)",
    },
  ];

  return {
    id: DEMO_CHALLENGE_ID,
    title: "Wake up at 6am for 7 days",
    goal: "Out of bed and proof posted before 06:15, every morning for 7 days. No snooze button. Flake, and you fund the pot.",
    stakeStroops: (xlmToStroops("20") ?? 0n).toString(),
    durationDays: 7,
    requiredCheckins: 7,
    refereeName: "Maya (friend of the group)",
    refereeAddress: "",
    mode: "split",
    charityName: "Local food bank",
    charityAddress: "",
    status: "active",
    currentDay: 6,
    isDemo: true,
    createdLabel: "Seeded demo challenge",
    participants: [
      participant("p-adebajo", "Adebajo", "active", [C, C, C, C, C, P, U]),
      participant("p-sam", "Sam", "active", [C, C, C, C, C, P, U]),
      participant("p-presh", "Presh", "active", [C, C, C, C, C, N, U]),
      participant("p-king", "King", "failed", [C, C, M, M, M, M, N]),
    ],
    checkins,
  };
}

export { SEED_HASH_NOTE };
