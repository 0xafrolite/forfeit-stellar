"use client";

import Link from "next/link";
import { formatXlmApprox, formatXlmExact, potStroops } from "../lib/forfeit";
import { useChallenges } from "../lib/store";

export default function ChallengeCards() {
  const { challenges, ready } = useChallenges();
  const demo = challenges.find((c) => c.isDemo) ?? challenges[0];
  const mine = challenges.filter((c) => !c.isDemo);

  function statusPill(c: (typeof challenges)[number]) {
    if (c.status === "settled") return <span className="pill pill-finished">Settled (simulated)</span>;
    if (c.status === "ended") return <span className="pill pill-live">Ended — ready to settle</span>;
    return (
      <span className="pill pill-live">
        Day {Math.min(c.currentDay, c.durationDays)} of {c.durationDays} · live in demo
      </span>
    );
  }

  return (
    <>
      {demo && (
        <Link href={`/challenge/${demo.id}`} className="card challenge-card">
          <span className="pill pill-live">Seeded demo — play with it</span>
          <h3 style={{ marginTop: "0.7rem" }}>{demo.title}</h3>
          <p>{demo.goal}</p>
          <div className="pot-row">
            <div>
              <div className="stat-label">Pot</div>
              <div className="stat-value" title={`${formatXlmExact(potStroops(demo))} XLM exactly`}>
                {formatXlmApprox(potStroops(demo))} <span className="unit">XLM</span>
              </div>
            </div>
            <div>
              <div className="stat-label">Stake each</div>
              <div className="stat-value">
                {formatXlmExact(BigInt(demo.stakeStroops))} <span className="unit">XLM</span>
              </div>
            </div>
            <div>
              <div className="stat-label">In the pot</div>
              <div className="stat-value">{demo.participants.length} friends</div>
            </div>
            <div>
              <div className="stat-label">Status</div>
              <div style={{ paddingTop: "0.45rem" }}>{statusPill(demo)}</div>
            </div>
          </div>
          <p>
            One friend already slept in and forfeited. Two proofs are waiting on
            the referee. Jump in, judge them, advance the day, and run
            settlement to see the finishers split the pot.{" "}
            <strong style={{ color: "var(--lime)" }}>Open the demo challenge →</strong>
          </p>
        </Link>
      )}

      {ready && mine.length > 0 && (
        <div style={{ marginTop: "1.4rem" }}>
          <h3 style={{ fontWeight: 900 }}>Your challenges (saved in this browser)</h3>
          <div className="two-col">
            {mine.map((c) => (
              <Link key={c.id} href={`/challenge/${c.id}`} className="card challenge-card">
                <h3>{c.title}</h3>
                <p>{c.goal}</p>
                <div className="pot-row">
                  <div>
                    <div className="stat-label">Pot</div>
                    <div className="stat-value">
                      {formatXlmApprox(potStroops(c))} <span className="unit">XLM</span>
                    </div>
                  </div>
                  <div>
                    <div className="stat-label">Participants</div>
                    <div className="stat-value">{c.participants.length}</div>
                  </div>
                </div>
                {statusPill(c)}
              </Link>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
