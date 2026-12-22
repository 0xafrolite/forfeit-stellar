"use client";

import Link from "next/link";
import type { Challenge } from "../lib/forfeit";
import { formatXlmApprox, formatXlmExact, potStroops } from "../lib/forfeit";
import { useChallenges } from "../lib/store";
import { endAtOf, formatExact, groupOf, startAtOf, timingLine } from "../lib/time";
import { AvatarStack, StreakFlame } from "./ui";

export function statusBadge(c: Challenge, now: Date = new Date()) {
  const group = groupOf(c, now);
  if (group === "upcoming") return <span className="pill pill-pending">Upcoming</span>;
  if (group === "ended") {
    return c.status === "settled" ? (
      <span className="pill pill-finished">Ended, winners claim their payout</span>
    ) : (
      <span className="pill pill-live">Ended, ready to finalize payouts</span>
    );
  }
  return (
    <span className="pill pill-live">
      Active, day {Math.min(Math.max(c.currentDay, 1), c.durationDays)} of {c.durationDays}
    </span>
  );
}

function progressPct(c: Challenge, now: Date = new Date()): number {
  const group = groupOf(c, now);
  if (group === "ended") return 100;
  if (group === "upcoming") return 0;
  return Math.min(100, Math.round(((c.currentDay - 1) / c.durationDays) * 100));
}

export function ChallengeCard({
  c,
  featured = false,
  now = new Date(),
}: {
  c: Challenge;
  featured?: boolean;
  now?: Date;
}) {
  const pot = potStroops(c);
  const pending = c.checkins.filter((ci) => ci.status === "pending").length;
  const failed = c.participants.filter((p) => p.status === "failed").length;
  const group = groupOf(c, now);
  const start = startAtOf(c);
  const end = endAtOf(c);
  const leader = [...c.participants]
    .filter((p) => p.status !== "failed")
    .sort(
      (a, b) =>
        b.days.filter((d) => d === "confirmed").length -
        a.days.filter((d) => d === "confirmed").length,
    )[0];

  return (
    <Link
      href={featured ? `/challenge/${c.id}?tour=1` : `/challenge/${c.id}`}
      className={`card challenge-card${featured ? " challenge-card-featured" : ""}`}
    >
      <div className="card-topline">
        {statusBadge(c, now)}
        <span className="pill">{c.isDemo ? "Demo" : "Demo, yours"}</span>
        <span className="pill">{c.mode === "split" ? "Winners split the pot" : "Losers pay charity"}</span>
        {pending > 0 && <span className="pill pill-pending">{pending} proof waiting</span>}
      </div>
      <h3>{c.title}</h3>
      <p className="card-goal">{c.goal}</p>
      <p className="card-timing">
        <strong>{timingLine(c, now)}</strong>
        {start && group === "upcoming" ? (
          <span> · {formatExact(start)} · joining open</span>
        ) : end && group === "active" ? (
          <span> · ends {formatExact(end)} · joining closed</span>
        ) : end && group === "ended" ? (
          <span> · {formatExact(end)}</span>
        ) : null}
      </p>

      <div className="pot-row">
        <div>
          <div className="stat-label">Pot</div>
          <div className="stat-value card-pot" title={`${formatXlmExact(pot)} XLM exactly`}>
            {formatXlmApprox(pot)} <span className="unit">XLM</span>
          </div>
        </div>
        <div>
          <div className="stat-label">Stake each</div>
          <div className="stat-value card-pot">
            {formatXlmExact(BigInt(c.stakeStroops))} <span className="unit">XLM</span>
          </div>
        </div>
        <div>
          <div className="stat-label">Players</div>
          <div className="card-crew">
            <AvatarStack participants={c.participants} />
            <span>
              {c.participants.length === 0
                ? "Nobody yet"
                : `${c.participants.length}${failed > 0 ? ` · ${failed} out` : ""}`}
            </span>
          </div>
        </div>
      </div>

      <div
        className="pot-bar"
        role="img"
        aria-label={`Challenge progress ${progressPct(c, now)} percent`}
      >
        <span style={{ width: `${progressPct(c, now)}%` }} />
      </div>
      <p className="card-footline">
        {leader && group === "active" ? (
          <>
            Leading: <strong>{leader.name}</strong> <StreakFlame participant={leader} />
            {" · "}
          </>
        ) : null}
        Referee (demo): {c.refereeName}
      </p>
      {featured && (
        <p>
          One friend already slept in and lost their money. Two people are
          waiting for the referee to check their proof.{" "}
          <strong className="strong-link">Try the demo →</strong>
        </p>
      )}
    </Link>
  );
}

/** Landing preview: a few active and upcoming challenges plus a link to all. */
export function ChallengePreview() {
  const { challenges, ready } = useChallenges();
  const now = new Date();
  const preview = challenges
    .filter((c) => groupOf(c, now) !== "ended")
    .slice(0, 3);

  if (!ready) {
    return (
      <div className="skeleton-card" role="status" aria-label="Loading challenges">
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line short" />
        <div className="skeleton skeleton-line" />
      </div>
    );
  }

  return (
    <>
      <div className="challenge-grid">
        {preview.map((c) => (
          <ChallengeCard key={c.id} c={c} now={now} />
        ))}
      </div>
      <div className="hero-ctas u-mt-6">
        <Link href="/challenges" className="btn btn-secondary">
          See all challenges
        </Link>
        <Link href="/create" className="btn btn-ghost">
          Create a challenge
        </Link>
      </div>
    </>
  );
}

export default function ChallengeCards() {
  const { challenges, ready } = useChallenges();
  const demo = challenges.find((c) => c.isDemo) ?? challenges[0];
  const mine = challenges.filter((c) => !c.isDemo);

  if (!ready && !demo) {
    return (
      <div className="skeleton-card" role="status" aria-label="Loading challenges">
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line short" />
        <div className="skeleton skeleton-line" />
      </div>
    );
  }

  return (
    <>
      {demo && <ChallengeCard c={demo} featured />}

      {ready && mine.length > 0 && (
        <div className="your-challenges">
          <h3>Your challenges</h3>
          <div className="challenge-grid">
            {mine.map((c) => (
              <ChallengeCard key={c.id} c={c} />
            ))}
          </div>
        </div>
      )}

      {ready && mine.length === 0 && (
        <p className="empty-state">
          No challenges of your own yet.{" "}
          <Link href="/create">Create one and challenge your friends</Link>.
          The demo needs no wallet and no real money.
        </p>
      )}
    </>
  );
}
