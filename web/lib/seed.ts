import type { Challenge, Checkin, Participant } from "./forfeit";
import { xlmToStroops } from "./forfeit";

export const DEMO_CHALLENGE_ID = "demo-6am-club";

// Seeded demo challenges covering all three states, with start times
// relative to now so the lists always read correctly:
// - Active: 6am club (day 6 of 7), 50 push ups daily (day 3 of 7)
// - Upcoming: post one video daily (starts in 6 days),
//   read 20 pages daily (starts in 5 hours)
// - Ended: gym streak (settled, winners split), no sugar (settled, charity)
// Proof hashes for seeded history are illustrative placeholders, clearly
// labelled in the UI. Hashes from check-ins submitted in the app are real.
const SEED_HASH_NOTE = "seeded demo proof";

function participant(
  id: string,
  name: string,
  status: Participant["status"],
  days: Participant["days"],
): Participant {
  return { id, name, addressLabel: "Demo player", status, days };
}

const C = "confirmed" as const;
const P = "pending" as const;
const M = "missed" as const;
const U = "upcoming" as const;
const N = "none" as const;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function at(now: Date, offsetMs: number, hour: number, minute = 0): string {
  const d = new Date(now.getTime() + offsetMs);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

function stake(xlm: string): string {
  return (xlmToStroops(xlm) ?? 0n).toString();
}

export function seedDemoChallenge(now: Date = new Date()): Challenge {
  const checkins: Checkin[] = [
    {
      id: "seed-checkin-afrolite-d6",
      participantId: "p-afrolite",
      day: 6,
      proofText: "05:58 selfie by the window, daily code in frame (photo: sunrise-d6.jpg)",
      proofHash: "Demo proof",
      status: "pending",
      submittedLabel: "Today, 05:58",
    },
    {
      id: "seed-checkin-sam-d6",
      participantId: "p-sam",
      day: 6,
      proofText: "Up and dressed, kettle on (photo: kitchen-0555.jpg)",
      proofHash: "Demo proof",
      status: "pending",
      submittedLabel: "Today, 05:55",
    },
  ];

  return {
    id: DEMO_CHALLENGE_ID,
    title: "Wake up at 6am for 7 days",
    goal: "Out of bed and proof posted before 06:15, every morning for 7 days. No snooze button.",
    stakeStroops: stake("20"),
    durationDays: 7,
    requiredCheckins: 7,
    refereeName: "Maya (friend of the group)",
    refereeAddress: "",
    startAt: at(now, -5 * DAY, 6),
    mode: "split",
    status: "active",
    currentDay: 6,
    isDemo: true,
    createdLabel: "Demo challenge",
    participants: [
      participant("p-afrolite", "Afrolite", "active", [C, C, C, C, C, P, U]),
      participant("p-sam", "Sam", "active", [C, C, C, C, C, P, U]),
      participant("p-presh", "Presh", "active", [C, C, C, C, C, N, U]),
      participant("p-king", "King", "failed", [C, C, M, M, M, M, N]),
    ],
    checkins,
  };
}

export function seedChallenges(now: Date = new Date()): Challenge[] {
  return [
    seedDemoChallenge(now),
    {
      id: "demo-push-ups",
      title: "50 push ups daily",
      goal: "50 push ups every morning before 8am. Post a video or photo with today's code as proof.",
      stakeStroops: stake("10"),
      durationDays: 7,
      requiredCheckins: 7,
      refereeName: "Maya (friend of the group)",
      refereeAddress: "",
      startAt: at(now, -2 * DAY, 7),
      mode: "split",
      status: "active",
      currentDay: 3,
      isDemo: true,
      createdLabel: "Demo challenge",
      participants: [
        participant("p2-afrolite", "Afrolite", "active", [C, C, N, U, U, U, U]),
        participant("p2-presh", "Presh", "active", [C, C, P, U, U, U, U]),
        participant("p2-tobi", "Tobi", "active", [C, M, N, U, U, U, U]),
      ],
      checkins: [
        {
          id: "seed-checkin-presh-pushups-d3",
          participantId: "p2-presh",
          day: 3,
          proofText: "50 done in the garden, daily code on the whiteboard (photo: pushups-d3.jpg)",
          proofHash: "Demo proof",
          status: "pending",
          submittedLabel: "Today, 07:12",
        },
      ],
    },
    {
      id: "demo-post-daily",
      title: "Post one video daily",
      goal: "Publish one public video every day for 14 days and drop the link as proof before midnight.",
      stakeStroops: stake("15"),
      durationDays: 14,
      requiredCheckins: 14,
      refereeName: "Sam",
      refereeAddress: "",
      startAt: at(now, 6 * DAY, 9),
      mode: "split",
      status: "open",
      currentDay: 0,
      isDemo: true,
      createdLabel: "Demo challenge",
      participants: [
        participant("p3-afrolite", "Afrolite", "active", Array(14).fill(U)),
        participant("p3-king", "King", "active", Array(14).fill(U)),
      ],
      checkins: [],
    },
    {
      id: "demo-read-daily",
      title: "Read 20 pages daily",
      goal: "Read 20 pages of a book every day. Photo of the last page you read, with today's code.",
      stakeStroops: stake("5"),
      durationDays: 7,
      requiredCheckins: 6,
      refereeName: "Presh",
      refereeAddress: "",
      startAt: new Date(now.getTime() + 5 * HOUR).toISOString(),
      mode: "charity",
      status: "open",
      currentDay: 0,
      isDemo: true,
      createdLabel: "Demo challenge",
      participants: [
        participant("p4-sam", "Sam", "active", Array(7).fill(U)),
        participant("p4-afrolite", "Afrolite", "active", Array(7).fill(U)),
        participant("p4-tobi", "Tobi", "active", Array(7).fill(U)),
      ],
      checkins: [],
    },
    {
      id: "demo-gym-streak",
      title: "Gym every day for 7 days",
      goal: "Train every day and post a gym selfie with the daily code.",
      stakeStroops: stake("10"),
      durationDays: 7,
      requiredCheckins: 7,
      refereeName: "Maya (friend of the group)",
      refereeAddress: "",
      startAt: at(now, -10 * DAY, 7),
      mode: "split",
      status: "settled",
      currentDay: 8,
      isDemo: true,
      createdLabel: "Demo challenge",
      participants: [
        participant("p5-afrolite", "Afrolite", "finished", [C, C, C, C, C, C, C]),
        participant("p5-sam", "Sam", "finished", [C, C, C, C, C, C, C]),
        participant("p5-king", "King", "failed", [C, C, M, M, M, M, M]),
      ],
      checkins: [],
    },
    {
      id: "demo-no-sugar",
      title: "No sugar for 7 days",
      goal: "No added sugar for 7 days. Photo of every meal, referee decides what counts.",
      stakeStroops: stake("10"),
      durationDays: 7,
      requiredCheckins: 7,
      refereeName: "Sam",
      refereeAddress: "",
      startAt: at(now, -12 * DAY, 8),
      mode: "charity",
      status: "settled",
      currentDay: 8,
      isDemo: true,
      createdLabel: "Demo challenge",
      participants: [
        participant("p6-presh", "Presh", "finished", [C, C, C, C, C, C, C]),
        participant("p6-afrolite", "Afrolite", "finished", [C, C, C, C, C, C, C]),
        participant("p6-tobi", "Tobi", "failed", [C, C, C, M, M, M, M]),
      ],
      checkins: [],
    },
  ];
}

export const SEED_IDS = [
  DEMO_CHALLENGE_ID,
  "demo-push-ups",
  "demo-post-daily",
  "demo-read-daily",
  "demo-gym-streak",
  "demo-no-sugar",
];

export { SEED_HASH_NOTE };
