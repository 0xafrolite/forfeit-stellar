"use client";

import Link from "next/link";
import { use, useEffect, useMemo, useState } from "react";
import { Avatar, ShareButton, StreakFlame } from "../../../components/ui";
import type { Challenge, Participant } from "../../../lib/forfeit";
import {
  computeSettlement,
  confirmedCount,
  formatXlmApprox,
  formatXlmExact,
  potStroops,
  sha256Hex,
  xlmToStroops,
} from "../../../lib/forfeit";
import { useChallenges } from "../../../lib/store";

const CELL_SYMBOL: Record<string, string> = {
  confirmed: "✓",
  pending: "?",
  rejected: "✕",
  missed: "✕",
  upcoming: "·",
  none: "-",
};
const CELL_LABEL: Record<string, string> = {
  confirmed: "confirmed",
  pending: "pending referee decision",
  rejected: "rejected, can resubmit today",
  missed: "missed",
  upcoming: "upcoming",
  none: "no check-in yet",
};

/** End the current simulated day: unconfirmed active participants miss it. */
function advanceDay(c: Challenge): Challenge {
  if (c.status === "ended" || c.status === "settled") return c;
  const dayIdx = c.currentDay - 1;
  for (const p of c.participants) {
    if (p.status !== "active") continue;
    if (p.days[dayIdx] !== "confirmed") {
      p.days[dayIdx] = "missed";
      // Expire any still-pending proof for today.
      for (const ci of c.checkins) {
        if (ci.participantId === p.id && ci.day === c.currentDay && ci.status === "pending") {
          ci.status = "rejected";
        }
      }
    }
    const remaining = c.durationDays - c.currentDay;
    if (confirmedCount(p) + remaining < c.requiredCheckins) {
      p.status = "failed";
    }
  }
  if (c.currentDay >= c.durationDays) {
    c.currentDay = c.durationDays + 1;
    c.status = "ended";
    for (const p of c.participants) {
      if (p.status === "active") {
        p.status = confirmedCount(p) >= c.requiredCheckins ? "finished" : "failed";
      }
    }
  } else {
    c.currentDay += 1;
  }
  return c;
}

/** Simulate the rest of the challenge: active participants check in and get confirmed. */
function fastForward(c: Challenge): Challenge {
  if (c.status === "ended" || c.status === "settled") return c;
  for (const ci of c.checkins) {
    if (ci.status === "pending") ci.status = "confirmed";
  }
  for (const p of c.participants) {
    if (p.status !== "active") continue;
    for (let d = c.currentDay - 1; d < c.durationDays; d++) {
      if (p.days[d] !== "missed") p.days[d] = "confirmed";
    }
    p.status = confirmedCount(p) >= c.requiredCheckins ? "finished" : "failed";
  }
  c.currentDay = c.durationDays + 1;
  c.status = "ended";
  return c;
}

export default function ChallengePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const { challenges, ready, updateChallenge, resetDemo } = useChallenges();
  const challenge = challenges.find((c) => c.id === id);

  const [message, setMessage] = useState<string>("");
  const [joinName, setJoinName] = useState("");
  const [joinStake, setJoinStake] = useState("");
  const [joinError, setJoinError] = useState("");
  const [checkinParticipant, setCheckinParticipant] = useState("");
  const [proofText, setProofText] = useState("");
  const [proofError, setProofError] = useState("");
  const [lastHash, setLastHash] = useState("");
  const [tour, setTour] = useState(false);

  useEffect(() => {
    setTour(new URLSearchParams(window.location.search).get("tour") === "1");
  }, []);

  const settlement = useMemo(
    () => (challenge ? computeSettlement(challenge) : null),
    [challenge],
  );

  if (!ready) {
    return (
      <div className="skeleton-card" style={{ marginTop: "2rem" }} role="status" aria-label="Loading challenge">
        <div className="skeleton skeleton-line short" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line short" />
      </div>
    );
  }
  if (!challenge || !settlement) {
    return (
      <section className="hero">
        <h1>Challenge not found</h1>
        <p className="lede">
          It may have been created in a different browser, demo challenges
          live in local storage. The seeded demo is always here.
        </p>
        <div className="hero-ctas">
          <Link href="/challenge/demo-6am-club" className="btn btn-primary">
            Open the demo challenge
          </Link>
          <Link href="/create" className="btn btn-ghost">
            Create a challenge
          </Link>
        </div>
      </section>
    );
  }

  const c = challenge;
  const pot = potStroops(c);
  const stake = BigInt(c.stakeStroops);
  const ended = c.status === "ended" || c.status === "settled";
  const pendingCheckins = c.checkins.filter((ci) => ci.status === "pending");
  const nameOf = (pid: string) =>
    c.participants.find((p) => p.id === pid)?.name ?? "Unknown";
  const eligibleForCheckin = c.participants.filter(
    (p) =>
      p.status === "active" &&
      !ended &&
      (p.days[c.currentDay - 1] === "none" || p.days[c.currentDay - 1] === "rejected"),
  );
  const daysLeft = Math.max(0, c.durationDays - c.currentDay + 1);

  // Guided judge tour: one obvious next tap at a time, derived from state.
  const tourStep =
    c.status === "settled"
      ? 5
      : c.status === "ended"
        ? 4
        : pendingCheckins.length > 0
          ? 1
          : eligibleForCheckin.length > 0
            ? 2
            : 3;
  const TOUR_STEPS = [
    {
      title: "Judge the pending proof",
      body: "You're the referee. Confirm (or reject) the check-ins waiting below, in live mode only the referee's wallet can do this on-chain.",
      target: "#referee-panel",
      cta: "Go to referee panel ↓",
    },
    {
      title: "Check in the last friend",
      body: "Someone still hasn't posted proof today. Submit it for them and watch the real SHA-256 proof hash get computed in your browser, then judge it above.",
      target: "#checkin-panel",
      cta: "Go to check-in ↓",
    },
    {
      title: "Fast-forward to the end",
      body: "Everyone still standing checks in for the remaining days. One tap simulates the rest of the challenge.",
      target: "#settle-panel",
      cta: "Go to simulation controls ↓",
    },
    {
      title: "Settle the pot",
      body: "Anyone can trigger settlement. The escrow rules pay the finishers, check the exact stroop maths in the table.",
      target: "#settle-panel",
      cta: "Go to settlement ↓",
    },
    {
      title: "Done, that's the whole loop",
      body: "Stake → check in → referee confirms → flake → settle. The same loop already ran live on-chain; see the proof section on the home page.",
      target: "/#proof",
      cta: "See on-chain proof →",
    },
  ];
  const activeStep = TOUR_STEPS[tourStep - 1];

  function judge(checkinId: string, verdict: "confirmed" | "rejected") {
    updateChallenge(c.id, (ch) => {
      const ci = ch.checkins.find((x) => x.id === checkinId);
      if (!ci || ci.status !== "pending") return ch;
      ci.status = verdict;
      const p = ch.participants.find((x) => x.id === ci.participantId);
      if (p) p.days[ci.day - 1] = verdict;
      return ch;
    });
    const ci = c.checkins.find((x) => x.id === checkinId);
    setMessage(
      verdict === "confirmed"
        ? `Confirmed ${ci ? nameOf(ci.participantId) : ""} for day ${ci?.day}. Streak alive.`
        : `Rejected ${ci ? nameOf(ci.participantId) : ""} for day ${ci?.day}. They can resubmit proof today.`,
    );
  }

  function onJoin(ev: React.FormEvent) {
    ev.preventDefault();
    const name = joinName.trim();
    if (name.length < 2) return setJoinError("Enter a display name (at least 2 characters).");
    if (c.participants.some((p) => p.name.toLowerCase() === name.toLowerCase()))
      return setJoinError("That name is already in this challenge: one entry per person.");
    const amount = xlmToStroops(joinStake || formatXlmExact(stake));
    if (amount === null) return setJoinError("Enter a valid XLM amount.");
    if (amount !== stake)
      return setJoinError(
        `Stake must match the challenge exactly: ${formatXlmExact(stake)} XLM. Same skin in the game for everyone.`,
      );
    setJoinError("");
    const participant: Participant = {
      id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      addressLabel: "demo account (simulated)",
      status: "active",
      days: Array.from({ length: c.durationDays }, (_, i) =>
        i < c.currentDay - 1 ? "missed" : i === c.currentDay - 1 ? "none" : "upcoming",
      ),
    };
    updateChallenge(c.id, (ch) => {
      ch.participants.push(participant);
      return ch;
    });
    setJoinName("");
    setMessage(
      `${name} joined and staked ${formatXlmExact(stake)} XLM (simulated). Pot grows. No backing out now.`,
    );
  }

  async function onCheckin(ev: React.FormEvent) {
    ev.preventDefault();
    const pid = checkinParticipant || eligibleForCheckin[0]?.id || "";
    if (!pid) return setProofError("No active participant is waiting to check in today.");
    if (proofText.trim().length < 3)
      return setProofError("Describe your proof or give the photo file name (at least 3 characters).");
    setProofError("");
    const proof = proofText.trim();
    const hash = await sha256Hex(`${c.id}|${pid}|day-${c.currentDay}|${proof}`);
    updateChallenge(c.id, (ch) => {
      ch.checkins.push({
        id: `ci-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        participantId: pid,
        day: ch.currentDay,
        proofText: proof,
        proofHash: hash,
        status: "pending",
        submittedLabel: `Day ${ch.currentDay} (simulated clock)`,
      });
      const p = ch.participants.find((x) => x.id === pid);
      if (p) p.days[ch.currentDay - 1] = "pending";
      return ch;
    });
    setLastHash(hash);
    setProofText("");
    setMessage(
      `Check-in submitted for ${nameOf(pid)}, day ${c.currentDay}. Proof hash computed in your browser, in live mode this hash is what goes on-chain. Now the referee decides.`,
    );
  }

  return (
    <>
      <section className="challenge-head">
        <span className="pill pill-live">
          {c.isDemo ? "Seeded demo challenge" : "Your challenge"} ·{" "}
          {c.mode === "split" ? "Split mode" : "Charity mode"} · simulated locally
        </span>
        <h1>{c.title}</h1>
        <p className="goal">{c.goal}</p>
        <div className="challenge-actions">
          <ShareButton
            title={`Forfeit: ${c.title}`}
            text={`Stake ${formatXlmExact(stake)} XLM with us on "${c.title}". Flake, and you fund the pot:`}
          />
          {!tour && c.isDemo && (
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setTour(true)}>
              ▶ Guided tour
            </button>
          )}
          <Link href="/profile" className="btn btn-ghost btn-small">
            Reputation board
          </Link>
        </div>

        {tour && (
          <div className="tour-banner" role="region" aria-label="Guided demo tour">
            <div className="tour-head">
              <span className="pill pill-live">
                Judge tour · step {tourStep} of 5
              </span>
              <button
                type="button"
                className="tour-close"
                onClick={() => setTour(false)}
                aria-label="Close guided tour"
              >
                ✕
              </button>
            </div>
            <ol className="tour-dots" aria-hidden="true">
              {TOUR_STEPS.map((s, i) => (
                <li key={s.title} className={i + 1 < tourStep ? "done" : i + 1 === tourStep ? "current" : ""} />
              ))}
            </ol>
            <h2>{activeStep.title}</h2>
            <p>{activeStep.body}</p>
            {activeStep.target.startsWith("#") ? (
              <a href={activeStep.target} className="btn btn-primary btn-small">
                {activeStep.cta}
              </a>
            ) : (
              <Link href={activeStep.target} className="btn btn-primary btn-small">
                {activeStep.cta}
              </Link>
            )}
            {tourStep === 5 && c.isDemo && (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                style={{ marginLeft: "0.6rem" }}
                onClick={() => {
                  resetDemo();
                  setMessage("Demo reset, run the tour again from step 1.");
                }}
              >
                Reset &amp; replay
              </button>
            )}
          </div>
        )}

        <div className="referee-banner" role="note">
          <strong>Referee: {c.refereeName}</strong>
          <p>
            Picked by the creator and disclosed before anyone joins, that&apos;s
            the deal. The referee confirms or rejects proof, but can never
            touch the funds; only the escrow rules move money.
            {c.refereeAddress ? ` Address: ${c.refereeAddress}` : " (No live address in demo mode.)"}
          </p>
        </div>

        <div className="stats-grid">
          <div className="stat-card">
            <div className="stat-label">Pot</div>
            <div className="stat-value" title={`${formatXlmExact(pot)} XLM exactly`}>
              {formatXlmApprox(pot)} <span className="unit">XLM</span>
            </div>
            <div className="stat-sub">{formatXlmExact(pot)} XLM exactly · simulated</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Stake each</div>
            <div className="stat-value">
              {formatXlmExact(stake)} <span className="unit">XLM</span>
            </div>
            <div className="stat-sub">{c.participants.length} participant(s) staked</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Clock</div>
            <div className="stat-value">
              {ended ? "Ended" : `Day ${c.currentDay} / ${c.durationDays}`}
            </div>
            <div className="stat-sub">
              {c.status === "settled"
                ? "Settled (simulated)"
                : ended
                  ? "Ready to settle"
                  : `${daysLeft} day(s) left incl. today · simulated clock`}
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">To finish</div>
            <div className="stat-value">{c.requiredCheckins} check-ins</div>
            <div className="stat-sub">
              {c.mode === "split"
                ? "Finishers split the pot"
                : `Forfeits to ${c.charityName}`}
            </div>
          </div>
        </div>

        {message && (
          <p className="success" role="status" aria-live="polite">
            {message}
          </p>
        )}
      </section>

      <section className="panel" aria-labelledby="streak-heading">
        <h2 id="streak-heading">Participants &amp; streaks</h2>
        <p className="panel-lede">
          Every cell is a day. One miss can end you, that&apos;s the point.
        </p>
        {c.participants.length === 0 ? (
          <p className="notice">Nobody has staked yet. Join below to start the pot.</p>
        ) : (
          <div className="grid-wrap">
            <table className="streak">
              <caption className="stat-label" style={{ textAlign: "left", paddingBottom: "0.5rem" }}>
                Streak grid: participants by day
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="participant-col">Participant</th>
                  {Array.from({ length: c.durationDays }, (_, i) => (
                    <th
                      key={i}
                      scope="col"
                      className={!ended && i === c.currentDay - 1 ? "today-col" : undefined}
                    >
                      Day {i + 1}
                      {!ended && i === c.currentDay - 1 ? " (today)" : ""}
                    </th>
                  ))}
                  <th scope="col">Confirmed</th>
                </tr>
              </thead>
              <tbody>
                {c.participants.map((p) => (
                  <tr key={p.id}>
                    <td className="participant-col">
                      <span className="participant-id">
                        <Avatar name={p.name} size="sm" dimmed={p.status === "failed"} />
                        <span className="participant-name">{p.name}</span>
                        <StreakFlame participant={p} />
                      </span>{" "}
                      <span
                        className={`pill ${
                          p.status === "failed"
                            ? "pill-failed"
                            : p.status === "finished"
                              ? "pill-finished"
                              : "pill-live"
                        }`}
                      >
                        {p.status}
                      </span>
                      <div className="participant-meta">{p.addressLabel}</div>
                    </td>
                    {p.days.map((cell, i) => (
                      <td key={i}>
                        <span
                          className={`cell cell-${cell}`}
                          role="img"
                          aria-label={`${p.name}, day ${i + 1}: ${CELL_LABEL[cell]}`}
                          title={`Day ${i + 1}: ${CELL_LABEL[cell]}`}
                        >
                          {CELL_SYMBOL[cell]}
                        </span>
                      </td>
                    ))}
                    <td>
                      <strong>
                        {confirmedCount(p)} / {c.requiredCheckins}
                      </strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="legend" aria-label="Legend">
          <span><span className="cell cell-confirmed">✓</span>Confirmed</span>
          <span><span className="cell cell-pending">?</span>Pending referee</span>
          <span><span className="cell cell-rejected">✕</span>Rejected (resubmit today)</span>
          <span><span className="cell cell-missed">✕</span>Missed</span>
          <span><span className="cell cell-none">-</span>No check-in yet</span>
          <span><span className="cell cell-upcoming">·</span>Upcoming</span>
        </div>
      </section>

      <section className="panel" id="referee-panel" aria-labelledby="referee-heading">
        <h2 id="referee-heading">Referee panel: {c.refereeName}</h2>
        <p className="panel-lede">
          In live mode only the referee&apos;s wallet can do this on-chain. In
          demo mode you&apos;re wearing the referee hat: judge the pending
          proof.
        </p>
        {pendingCheckins.length === 0 ? (
          <p className="notice">No pending check-ins. The referee can relax, for now.</p>
        ) : (
          pendingCheckins.map((ci) => (
            <div key={ci.id} className="pending-item">
              <div>
                <strong className="pending-who">
                  <Avatar name={nameOf(ci.participantId)} size="sm" />
                  {nameOf(ci.participantId)} · Day {ci.day}
                </strong>
                <p className="proof">{ci.proofText}</p>
                <p className="proof">{ci.submittedLabel}</p>
                <span className="hash">proof hash: {ci.proofHash}</span>
              </div>
              <div className="pending-actions">
                <button
                  type="button"
                  className="btn btn-confirm btn-small"
                  onClick={() => judge(ci.id, "confirmed")}
                  aria-label={`Confirm ${nameOf(ci.participantId)} day ${ci.day} check-in`}
                >
                  Confirm ✓
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-small"
                  onClick={() => judge(ci.id, "rejected")}
                  aria-label={`Reject ${nameOf(ci.participantId)} day ${ci.day} check-in`}
                >
                  Reject ✕
                </button>
              </div>
            </div>
          ))
        )}
      </section>

      {!ended && (
        <section className="panel" id="checkin-panel" aria-labelledby="checkin-heading">
          <h2 id="checkin-heading">Check in: day {c.currentDay}</h2>
          <p className="panel-lede">
            Submit proof for today. We compute its SHA-256 hash in your browser;
            in live mode that hash goes on-chain and the photo stays off-chain.
          </p>
          {eligibleForCheckin.length === 0 ? (
            <p className="notice">
              Everyone active has already checked in today (or is out). Judge
              the pending proof above, then advance the simulated day below.
            </p>
          ) : (
            <form onSubmit={onCheckin} className="inline-form" noValidate>
              <div className="field">
                <label htmlFor="checkin-participant">Checking in as</label>
                <select
                  id="checkin-participant"
                  value={checkinParticipant || eligibleForCheckin[0].id}
                  onChange={(e) => setCheckinParticipant(e.target.value)}
                >
                  {eligibleForCheckin.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.days[c.currentDay - 1] === "rejected" ? " (resubmitting)" : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="proof">
                  Proof <span className="hint">- description or photo file name</span>
                </label>
                <input
                  id="proof"
                  value={proofText}
                  onChange={(e) => setProofText(e.target.value)}
                  placeholder="e.g. Video of 50 push ups at 7:12am (pushups-today.mp4)"
                  aria-invalid={!!proofError}
                  aria-describedby={proofError ? "err-proof" : undefined}
                />
                {proofError && (
                  <p className="field-error" id="err-proof" role="alert">
                    {proofError}
                  </p>
                )}
              </div>
              <button type="submit" className="btn btn-primary">
                Submit check-in
              </button>
            </form>
          )}
          {lastHash && (
            <p style={{ marginTop: "1rem" }}>
              Latest proof hash (real SHA-256, computed locally):{" "}
              <span className="hash">{lastHash}</span>
            </p>
          )}
        </section>
      )}

      {!ended && (
        <section className="panel" aria-labelledby="join-heading">
          <h2 id="join-heading">Join this challenge</h2>
          <p className="panel-lede">
            Stake {formatXlmExact(stake)} XLM (simulated, no real funds).
            Referee is {c.refereeName}; by joining you accept their calls.
            {c.currentDay > 1 &&
              " Heads up: joining mid-challenge means earlier days count as missed, so finishing may already be out of reach."}
          </p>
          <form onSubmit={onJoin} className="inline-form" noValidate>
            <div className="field">
              <label htmlFor="join-name">Your display name</label>
              <input
                id="join-name"
                value={joinName}
                onChange={(e) => setJoinName(e.target.value)}
                placeholder="e.g. Tobi, from the gym"
                aria-invalid={!!joinError}
                aria-describedby={joinError ? "err-join" : undefined}
              />
            </div>
            <div className="field">
              <label htmlFor="join-stake">Stake (XLM)</label>
              <input
                id="join-stake"
                inputMode="decimal"
                value={joinStake}
                onChange={(e) => setJoinStake(e.target.value)}
                placeholder={formatXlmExact(stake)}
                aria-invalid={!!joinError}
                aria-describedby={joinError ? "err-join" : undefined}
              />
            </div>
            <button type="submit" className="btn btn-secondary">
              Stake &amp; join (demo)
            </button>
          </form>
          {joinError && (
            <p className="field-error" id="err-join" role="alert" style={{ marginTop: "0.8rem" }}>
              {joinError}
            </p>
          )}
        </section>
      )}

      <section className="panel" id="settle-panel" aria-labelledby="settle-heading">
        <h2 id="settle-heading">
          Settlement {settlement.projected ? "(projected)" : ""}
        </h2>
        <p className="panel-lede">
          {c.mode === "split"
            ? "Split mode: finishers divide the whole pot in integer stroops; any dust goes to charity so nothing strands in escrow."
            : `Charity mode: finishers get their stake back; forfeited stakes go to ${c.charityName}.`}{" "}
          If nobody finishes, the entire pot goes to {c.charityName}.
          {settlement.projected &&
            " Projection assumes everyone still active finishes, failed stakes are already spoken for."}
        </p>

        {c.participants.length === 0 ? (
          <p className="notice">No stakes yet, so no pot to settle.</p>
        ) : (
          <div className="grid-wrap">
            <table className="payouts">
              <caption className="stat-label" style={{ textAlign: "left", paddingBottom: "0.5rem" }}>
                Payout breakdown {settlement.projected ? "(projected)" : ""}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Recipient</th>
                  <th scope="col">Why</th>
                  <th scope="col" className="amount">Payout</th>
                </tr>
              </thead>
              <tbody>
                {settlement.rows.map((row, i) => (
                  <tr key={i}>
                    <td>
                      <strong>{row.recipient}</strong>{" "}
                      <span
                        className={`pill ${
                          row.kind === "failed"
                            ? "pill-failed"
                            : row.kind === "finisher"
                              ? "pill-finished"
                              : ""
                        }`}
                      >
                        {row.kind}
                      </span>
                    </td>
                    <td>{row.note}</td>
                    <td className="amount" title={`${formatXlmExact(row.stroops)} XLM exactly (${row.stroops.toString()} stroops)`}>
                      ≈{formatXlmApprox(row.stroops)} XLM
                      <span className="exact">{formatXlmExact(row.stroops)} XLM exact</span>
                    </td>
                  </tr>
                ))}
                <tr className="total">
                  <td colSpan={2}>Total pot</td>
                  <td className="amount">
                    {formatXlmApprox(settlement.pot)} XLM
                    <span className="exact">{formatXlmExact(settlement.pot)} XLM exact</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        <div className="sim-controls">
          {!ended && (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  const hadPending = pendingCheckins.length > 0;
                  updateChallenge(c.id, advanceDay);
                  setMessage(
                    c.currentDay >= c.durationDays
                      ? "Final day closed. Challenge ended, settlement is ready below."
                      : `Advanced to day ${c.currentDay + 1} (simulated).${
                          hadPending
                            ? " Unjudged pending proof expired as missed, referee, keep up."
                            : ""
                        } Anyone who didn't get confirmed missed the day.`,
                  );
                }}
              >
                Advance simulated day →
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  updateChallenge(c.id, fastForward);
                  setMessage(
                    "Simulated the remaining days: everyone still active checked in and was confirmed. Challenge ended, run settlement.",
                  );
                }}
              >
                Simulate end (fast-forward)
              </button>
            </>
          )}
          {c.status === "ended" && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                updateChallenge(c.id, (ch) => ({ ...ch, status: "settled" }));
                setMessage(
                  "Settled (simulated). In live mode anyone can trigger this and the contract pays out exactly as tabled above.",
                );
              }}
            >
              Settle now
            </button>
          )}
          {c.isDemo && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                resetDemo();
                setLastHash("");
                setMessage("Demo reset to day 6: King failed, two proofs pending, Presh still in bed. Go again.");
              }}
            >
              Reset demo
            </button>
          )}
        </div>

        {c.status === "settled" && (
          <div className="celebration" role="status">
            <div className="confetti" aria-hidden="true">
              {Array.from({ length: 24 }, (_, i) => (
                <span key={i} style={{ left: `${(i * 41) % 100}%`, animationDelay: `${(i % 8) * 0.12}s` }} />
              ))}
            </div>
            <p className="celebration-title">🏆 Pot settled, finishers paid</p>
          <p className="success">
            Settlement complete (simulated). Finishers paid per the table
            above
            {settlement.dustStroops > 0n &&
              `, including ${formatXlmExact(settlement.dustStroops)} XLM of dust to ${c.charityName}`}
            . <span className="tx-placeholder">Tx hash appears here in live mode (Stellar testnet).</span>
          </p>
          </div>
        )}
        {!ended && pendingCheckins.length > 0 && (
          <p className="notice">
            {pendingCheckins.length} check-in(s) still pending. Advancing the
            day expires unjudged proof as missed, judge first, referee.
          </p>
        )}
      </section>
    </>
  );
}
