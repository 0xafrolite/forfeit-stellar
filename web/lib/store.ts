"use client";

import { useCallback, useEffect, useState } from "react";
import type { Challenge } from "./forfeit";
import { DEMO_CHALLENGE_ID, SEED_IDS, seedChallenges, seedDemoChallenge } from "./seed";

const STORAGE_KEY = "forfeit:v3";
const LEGACY_KEY = "forfeit:v2";

interface StoredState {
  challenges: Challenge[];
}

function readStored(key: string): Challenge[] | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredState;
    if (!parsed || !Array.isArray(parsed.challenges)) return null;
    return parsed.challenges;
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
 * All challenges (seeded demo + user-created), persisted to localStorage.
 * `ready` is false until the first client-side load, so SSR markup never
 * disagrees with stored state.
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
