"use client";

import { useCallback, useEffect, useState } from "react";
import type { Challenge } from "./forfeit";
import { DEMO_CHALLENGE_ID, seedDemoChallenge } from "./seed";

const STORAGE_KEY = "forfeit:v1";

interface StoredState {
  challenges: Challenge[];
}

function load(): Challenge[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [seedDemoChallenge()];
    const parsed = JSON.parse(raw) as StoredState;
    if (!parsed || !Array.isArray(parsed.challenges) || parsed.challenges.length === 0) {
      return [seedDemoChallenge()];
    }
    if (!parsed.challenges.some((c) => c.id === DEMO_CHALLENGE_ID)) {
      return [seedDemoChallenge(), ...parsed.challenges];
    }
    return parsed.challenges;
  } catch {
    return [seedDemoChallenge()];
  }
}

function save(challenges: Challenge[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ challenges }));
  } catch {
    // Storage full/blocked — app still works in-memory for the session.
  }
}

/**
 * All challenges (seeded demo + user-created), persisted to localStorage.
 * `ready` is false until the first client-side load, so SSR markup never
 * disagrees with stored state.
 */
export function useChallenges() {
  const [challenges, setChallenges] = useState<Challenge[]>([seedDemoChallenge()]);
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
