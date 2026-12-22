"use client";

import Link from "next/link";
import { useMemo } from "react";
import { Avatar, StreakFlame, currentStreak } from "../../components/ui";
import { confirmedCount } from "../../lib/forfeit";
import { useChallenges } from "../../lib/store";

interface Reputation {
  name: string;
  entered: number;
  finished: number;
  failed: number;
  active: number;
  confirmedCheckins: number;
  bestStreak: number;
  challenges: { id: string; title: string; status: string; isDemo: boolean }[];
}

/**
 * Reputation view aggregated from demo state in this browser.
 * In live mode this record is the on-chain streak history:
 * "I do what I say", verifiable by anyone.
 */
export default function ProfilePage() {
  const { challenges, ready } = useChallenges();

  const people = useMemo<Reputation[]>(() => {
    const byName = new Map<string, Reputation>();
    for (const c of challenges) {
      for (const p of c.participants) {
        const key = p.name.trim().toLowerCase();
        const rep =
          byName.get(key) ??
          ({
            name: p.name,
            entered: 0,
            finished: 0,
            failed: 0,
            active: 0,
            confirmedCheckins: 0,
            bestStreak: 0,
            challenges: [],
          } satisfies Reputation);
        rep.entered += 1;
        if (p.status === "finished") rep.finished += 1;
        else if (p.status === "failed") rep.failed += 1;
        else rep.active += 1;
        rep.confirmedCheckins += confirmedCount(p);
        rep.bestStreak = Math.max(rep.bestStreak, currentStreak(p));
        rep.challenges.push({
          id: c.id,
          title: c.title,
          status: p.status,
          isDemo: c.isDemo,
        });
        byName.set(key, rep);
      }
    }
    return [...byName.values()].sort(
      (a, b) =>
        b.finished - a.finished ||
        b.bestStreak - a.bestStreak ||
        b.confirmedCheckins - a.confirmedCheckins ||
        a.failed - b.failed,
    );
  }, [challenges]);

  return (
    <>
      <section className="hero" style={{ paddingBottom: "0.5rem" }}>
        <p className="eyebrow">Reputation</p>
        <h1 style={{ fontSize: "clamp(2.2rem, 6vw, 3.6rem)" }}>
          I do <span className="accent">what I say.</span>
        </h1>
        <p className="lede">
          Every stake, streak and flake on the record. In live mode this
          history lives on-chain where nobody can edit it, here it&apos;s
          aggregated from the demo challenges in your browser.
        </p>
      </section>

      {!ready ? (
        <div className="skeleton-card" aria-label="Loading reputation" role="status">
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line short" />
          <div className="skeleton skeleton-line" />
        </div>
      ) : people.length === 0 ? (
        <section className="panel">
          <h2>No record yet</h2>
          <p className="panel-lede">
            Nobody has staked in this browser yet. Run the demo challenge and
            the first reputations will land here.
          </p>
          <Link href="/challenge/demo-6am-club" className="btn btn-primary">
            Open the demo challenge
          </Link>
        </section>
      ) : (
        <section className="rep-list" aria-label="Participant reputations">
          {people.map((rep, i) => {
            const decided = rep.finished + rep.failed;
            const finishRate =
              decided > 0 ? Math.round((rep.finished / decided) * 100) : null;
            return (
              <article key={rep.name} className="card rep-card">
                <div className="rep-head">
                  <Avatar name={rep.name} size="lg" dimmed={rep.failed > 0 && rep.active === 0 && rep.finished === 0} />
                  <div className="rep-title">
                    <h2>
                      {rep.name}
                      {i === 0 && rep.bestStreak > 0 && (
                        <span className="pill pill-finished rep-crown">Top streak</span>
                      )}
                    </h2>
                    <p className="rep-sub">
                      {finishRate !== null
                        ? `${finishRate}% finish rate across decided challenges`
                        : rep.active > 0
                          ? "Still in the fight, nothing decided yet"
                          : "No decided challenges yet"}
                    </p>
                  </div>
                  <span className="flame flame-lg" title={`Best streak ${rep.bestStreak} days`}>
                    <span aria-hidden="true">🔥</span> {rep.bestStreak}
                  </span>
                </div>

                <dl className="rep-stats">
                  <div><dt>Entered</dt><dd>{rep.entered}</dd></div>
                  <div><dt>Finished</dt><dd className="rep-good">{rep.finished}</dd></div>
                  <div><dt>Flaked</dt><dd className="rep-bad">{rep.failed}</dd></div>
                  <div><dt>Active</dt><dd>{rep.active}</dd></div>
                  <div><dt>Check-ins confirmed</dt><dd>{rep.confirmedCheckins}</dd></div>
                </dl>

                <ul className="rep-challenges">
                  {rep.challenges.map((ch) => (
                    <li key={`${ch.id}-${ch.title}`}>
                      <Link href={`/challenge/${ch.id}`}>{ch.title}</Link>
                      <span
                        className={`pill ${
                          ch.status === "failed"
                            ? "pill-failed"
                            : ch.status === "finished"
                              ? "pill-finished"
                              : "pill-live"
                        }`}
                      >
                        {ch.status}
                        {ch.isDemo ? " · demo" : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </section>
      )}

      <section className="section">
        <p className="section-lede">
          Want your name on this board for the right reasons?{" "}
          <Link href="/create">Create a challenge</Link> or{" "}
          <Link href="/challenge/demo-6am-club">finish the demo first</Link>.
        </p>
      </section>
    </>
  );
}
