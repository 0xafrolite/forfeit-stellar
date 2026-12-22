"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ChallengeCard } from "../../components/ChallengeCards";
import LiveChallengeList from "../../components/LiveChallengeList";
import { useChallenges } from "../../lib/store";
import type { ChallengeGroup } from "../../lib/time";
import { groupOf } from "../../lib/time";

const TABS: { key: ChallengeGroup; label: string; empty: string }[] = [
  {
    key: "active",
    label: "Active",
    empty: "No challenges running right now. Start one and get your friends in before it begins.",
  },
  {
    key: "upcoming",
    label: "Upcoming",
    empty: "Nothing coming up yet. Create a challenge ahead of time and friends can join before it starts.",
  },
  {
    key: "ended",
    label: "Ended",
    empty: "No finished challenges yet. When one ends, you will see who won and who paid here.",
  },
];

export default function ChallengesPage() {
  const router = useRouter();
  const { challenges, ready } = useChallenges();
  const [tab, setTab] = useState<ChallengeGroup>("active");
  const [liveLookup, setLiveLookup] = useState("");
  const [lookupError, setLookupError] = useState("");

  function onLookup(ev: React.FormEvent) {
    ev.preventDefault();
    const text = liveLookup.trim();
    // Accept a plain number or a pasted invite link ending in /live/<id>.
    const match = text.match(/^(\d{1,19})$/) ?? text.match(/\/live\/(\d{1,19})(?:[/?#].*)?$/);
    if (!match || BigInt(match[1]) <= 0n) {
      setLookupError(
        "Enter the live challenge number, like 3, or paste the invite link your friend sent you.",
      );
      return;
    }
    setLookupError("");
    router.push(`/live/${BigInt(match[1]).toString()}`);
  }
  const now = useMemo(() => new Date(), [challenges]);

  const grouped = useMemo(() => {
    const groups: Record<ChallengeGroup, typeof challenges> = {
      active: [],
      upcoming: [],
      ended: [],
    };
    for (const c of challenges) groups[groupOf(c, now)].push(c);
    return groups;
  }, [challenges, now]);

  const visible = grouped[tab];
  const activeTab = TABS.find((t) => t.key === tab) ?? TABS[0];

  return (
    <>
      <section className="hero hero-compact">
        <p className="eyebrow">Challenges</p>
        <h1>
          Every challenge, <span className="accent">one list.</span>
        </h1>
        <p className="lede">
          See what is running now, what is coming up, and what already
          ended. Joining closes when a challenge starts, so get in early.
        </p>
        <div className="hero-ctas">
          <Link href="/create" className="btn btn-primary">
            Create a challenge
          </Link>
        </div>
      </section>

      <section className="panel" aria-labelledby="live-lookup-heading">
        <h2 id="live-lookup-heading">Got a live invite?</h2>
        <p className="panel-lede">
          Live challenges run on Stellar testnet with test money only
          and are listed below, newest first. Got an invite instead?
          Paste the link or the challenge number to open it directly.
        </p>
        <form className="inline-form" onSubmit={onLookup} noValidate>
          <div className="field">
            <label htmlFor="live-lookup">Invite link or challenge number</label>
            <input
              id="live-lookup"
              value={liveLookup}
              maxLength={300}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setLiveLookup(e.target.value)}
              placeholder="e.g. 3 or a link ending in /live/3"
              aria-invalid={!!lookupError}
              aria-describedby={lookupError ? "err-live-lookup" : undefined}
            />
          </div>
          <button type="submit" className="btn btn-secondary">
            Open live challenge
          </button>
        </form>
        {lookupError && (
          <p className="field-error u-mt-4" id="err-live-lookup" role="alert">
            {lookupError}
          </p>
        )}
      </section>

      <LiveChallengeList />

      <h2 className="u-mt-8">Demo challenges</h2>
      <p className="hint">
        Free, in this browser, no wallet and no real money.
      </p>
      <div className="tab-row" role="tablist" aria-label="Challenge status">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`tab-pill${tab === t.key ? " tab-pill-active" : ""}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            <span className="tab-count">{grouped[t.key].length}</span>
          </button>
        ))}
      </div>

      {!ready ? (
        <div className="skeleton-card u-mt-6" role="status" aria-label="Loading challenges">
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line short" />
          <div className="skeleton skeleton-line" />
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-panel">
          <p>{activeTab.empty}</p>
          <Link href="/create" className="btn btn-primary">
            Create a challenge
          </Link>
        </div>
      ) : (
        <div className="challenge-grid u-mt-6" role="tabpanel" aria-label={`${activeTab.label} challenges`}>
          {visible.map((c) => (
            <ChallengeCard key={c.id} c={c} now={now} />
          ))}
        </div>
      )}
    </>
  );
}
