"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ChallengeCard } from "../../components/ChallengeCards";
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
  const { challenges, ready } = useChallenges();
  const [tab, setTab] = useState<ChallengeGroup>("active");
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
