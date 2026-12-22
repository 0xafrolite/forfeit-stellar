"use client";

import Link from "next/link";
import type { Challenge } from "../lib/forfeit";
import { formatXlmApprox, formatXlmExact, potStroops } from "../lib/forfeit";
import { useChallenges } from "../lib/store";
import { AvatarStack, StreakFlame } from "./ui";

function statusPill(c: Challenge) {
  if (c.status === "settled") return <span className="pill pill-finished">Settled (simulated)</span>;
  if (c.status === "ended") return <span className="pill pill-live">Ended, ready to settle</span>;
  return (
    <span className="pill pill-live">
      Day {Math.min(c.currentDay, c.durationDays)} of {c.durationDays} · live in demo
    </span>
  );
}

function progressPct(c: Challenge): number {
  if (c.status === "ended" || c.status === "settled") return 100;
  return Math.min(100, Math.round(((c.currentDay - 1) / c.durationDays) * 100));
}

function CardBody({ c, demo }: { c: Challenge; demo?: boolean }) {
  const pot = potStroops(c);
  const pending = c.checkins.filter((ci) => ci.status === "pending").length;
  const failed = c.participants.filter((p) => p.status === "failed").length;
  const leader = [...c.participants]
    .filter((p) => p.status !== "failed")
    .sort(
      (a, b) =>
        b.days.filter((d) => d === "confirmed").length -
        a.days.filter((d) => d === "confirmed").length,
    )[0];

  return (
    <>
      <div className="card-topline">
        {demo ? (
          <span className="pill pill-live">Seeded demo, play with it</span>
        ) : (
          <span className="pill">Your challenge · this browser</span>
        )}
        <span className="pill">{c.mode === "split" ? "Split mode" : "Charity mode"}</span>
        {pending > 0 && <span className="pill pill-pending">{pending} proof awaiting referee</span>}
      </div>
      <h3 style={{ marginTop: "0.7rem" }}>{c.title}</h3>
      <p>{c.goal}</p>

      <div className="pot-row">
        <div>
          <div className="stat-label">Pot</div>
          <div className="stat-value" title={`${formatXlmExact(pot)} XLM exactly`}>
            {formatXlmApprox(pot)} <span className="unit">XLM</span>
          </div>
        </div>
        <div>
          <div className="stat-label">Stake each</div>
          <div className="stat-value">
            {formatXlmExact(BigInt(c.stakeStroops))} <span className="unit">XLM</span>
          </div>
        </div>
        <div>
          <div className="stat-label">In the pot</div>
          <div className="card-crew">
            <AvatarStack participants={c.participants} />
            <span>
              {c.participants.length === 0
                ? "Nobody yet"
                : `${c.participants.length} friend${c.participants.length === 1 ? "" : "s"}${failed > 0 ? ` · ${failed} flaked` : ""}`}
            </span>
          </div>
        </div>
        <div>
          <div className="stat-label">Status</div>
          <div style={{ paddingTop: "0.45rem" }}>{statusPill(c)}</div>
        </div>
      </div>

      <div
        className="pot-bar"
        role="img"
        aria-label={`Challenge progress ${progressPct(c)} percent`}
      >
        <span style={{ width: `${progressPct(c)}%` }} />
      </div>
      <p className="card-footline">
        {leader && c.participants.length > 0 ? (
          <>
            Leading streak: <strong>{leader.name}</strong> <StreakFlame participant={leader} />
            {" · "}
          </>
        ) : null}
        Referee: {c.refereeName}
      </p>
      {demo && (
        <p>
          One friend already slept in and forfeited. Two proofs are waiting on
          the referee. Jump in, judge them, advance the day, and run
          settlement to see the finishers split the pot.{" "}
          <strong style={{ color: "var(--lime)" }}>Start the 2-minute tour →</strong>
        </p>
      )}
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
      {demo && (
        <Link
          href={`/challenge/${demo.id}?tour=1`}
          className="card challenge-card challenge-card-featured"
        >
          <CardBody c={demo} demo />
        </Link>
      )}

      {ready && mine.length > 0 && (
        <div style={{ marginTop: "1.4rem" }}>
          <h3 style={{ fontWeight: 900 }}>Your challenges (saved in this browser)</h3>
          <div className="two-col">
            {mine.map((c) => (
              <Link key={c.id} href={`/challenge/${c.id}`} className="card challenge-card">
                <CardBody c={c} />
              </Link>
            ))}
          </div>
        </div>
      )}

      {ready && mine.length === 0 && (
        <p className="empty-state">
          No challenges of your own yet -{" "}
          <Link href="/create">create one and stake your friends</Link>. It
          saves in this browser, no wallet needed for the demo.
        </p>
      )}
    </>
  );
}
