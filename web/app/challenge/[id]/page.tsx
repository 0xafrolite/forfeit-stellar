"use client";

import Link from "next/link";
import { use, useEffect, useMemo, useRef, useState } from "react";
import { Avatar, ShareButton, StreakFlame } from "../../../components/ui";
import { ListControls, usePagedList } from "../../../components/Pagination";
import type { Challenge, Participant } from "../../../lib/forfeit";
import {
  computeSettlement,
  confirmedCount,
  formatXlmApprox,
  formatXlmExact,
  formatFileSize,
  potStroops,
  sha256Hex,
  sha256HexBytes,
  xlmToStroops,
} from "../../../lib/forfeit";
import { useChallenges } from "../../../lib/store";
import { checkProofFile, cleanText, safeFileName } from "../../../lib/validate";
import { formatExact, groupOf, startAtOf, timingLine } from "../../../lib/time";

const CELL_SYMBOL: Record<string, string> = {
  confirmed: "✓",
  pending: "?",
  rejected: "✕",
  missed: "✕",
  upcoming: "·",
  none: "-",
};
const CELL_LABEL: Record<string, string> = {
  confirmed: "done",
  pending: "waiting for the referee",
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
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState("");
  const [proofError, setProofError] = useState("");
  // Uploaded proof photos for this browser session, keyed by check-in id.
  // Demo only: files are never uploaded to a server here.
  const [proofImages, setProofImages] = useState<Record<string, string>>({});
  const [, setLastHash] = useState("");
  const [tour, setTour] = useState(false);
  // Demo role view. Participant is the default, so referee actions are
  // hidden until someone deliberately switches to test the referee flow.
  const [demoRole, setDemoRole] = useState<"participant" | "referee">("participant");
  const proofImagesRef = useRef<Record<string, string>>({});
  const previewRef = useRef("");

  useEffect(() => {
    setTour(new URLSearchParams(window.location.search).get("tour") === "1");
  }, []);

  useEffect(() => {
    return () => {
      for (const url of Object.values(proofImagesRef.current)) {
        URL.revokeObjectURL(url);
      }
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    };
  }, []);

  const settlement = useMemo(
    () => (challenge ? computeSettlement(challenge) : null),
    [challenge],
  );
  // No participant cap, so the streak grid, proof queue and payout
  // table each show 10 rows at a time with search. Demo rows are in
  // memory already; paging here keeps rendering bounded.
  const participantsList = usePagedList(
    challenge?.participants ?? [],
    (p) => [p.name, p.addressLabel],
  );
  const pendingList = usePagedList(
    (challenge?.checkins ?? []).filter((ci) => ci.status === "pending"),
    (ci) => [
      challenge?.participants.find((p) => p.id === ci.participantId)?.name,
    ],
  );
  const payoutList = usePagedList(settlement?.rows ?? [], (row) => [
    row.recipient,
  ]);

  if (!ready) {
    return (
      <div className="skeleton-card u-mt-8" role="status" aria-label="Loading challenge">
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
          This challenge does not exist here. Try the demo challenge
          instead.
        </p>
        <div className="hero-ctas">
          <Link href="/challenge/demo-6am-club" className="btn btn-primary">
            Try the demo challenge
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
  const group = groupOf(c);
  const upcoming = group === "upcoming";
  const startAt = startAtOf(c);
  const pendingCheckins = c.checkins.filter((ci) => ci.status === "pending");
  const nameOf = (pid: string) =>
    c.participants.find((p) => p.id === pid)?.name ?? "Unknown";
  const eligibleForCheckin = c.participants.filter(
    (p) =>
      p.status === "active" &&
      group === "active" &&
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
      title: "Check the waiting proof",
      body: "Referee actions are hidden in participant view. Switch the demo view to Referee to test approving or rejecting the waiting proof.",
      target: "#referee-panel",
      cta: "Switch to referee view ↓",
    },
    {
      title: "Check in the last friend",
      body: "One friend still has not posted proof today. Add it for them, then approve it as the referee.",
      target: "#checkin-panel",
      cta: "Go to check-in ↓",
    },
    {
      title: "Skip to the end",
      body: "Everyone still in the challenge finishes their remaining days. One tap takes you to the end.",
      target: "#settle-panel",
      cta: "Skip to the end ↓",
    },
    {
      title: "Finalize the payouts",
      body: "The challenge is over. Finalize the payouts, then each winner claims their own money.",
      target: "#settle-panel",
      cta: "Finalize ↓",
    },
    {
      title: "Done. That is the whole idea",
      body: "Pay in, check in every day, referee approves, winners claim their payout. This already worked with real transactions. See the proof on the home page.",
      target: "/#proof",
      cta: "See the proof →",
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
        ? `Approved. ${ci ? nameOf(ci.participantId) : ""} is still in for day ${ci?.day}.`
        : `Rejected ${ci ? nameOf(ci.participantId) : ""} for day ${ci?.day}. They can resubmit proof today.`,
    );
  }

  function onJoin(ev: React.FormEvent) {
    ev.preventDefault();
    const name = cleanText(joinName, 60);
    if (name.length < 2) return setJoinError("Enter a display name (at least 2 characters).");
    if (c.participants.some((p) => p.name.toLowerCase() === name.toLowerCase()))
      return setJoinError("That name is already in this challenge: one entry per person.");
    const amount = xlmToStroops(joinStake || formatXlmExact(stake));
    if (amount === null) return setJoinError("Enter a valid XLM amount.");
    if (amount !== stake)
      return setJoinError(
        `Everyone puts in the same amount: ${formatXlmExact(stake)} XLM.`,
      );
    setJoinError("");
    const participant: Participant = {
      id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      addressLabel: "Demo player",
      status: "active",
      days: Array.from({ length: c.durationDays }, () => "upcoming" as const),
    };
    updateChallenge(c.id, (ch) => {
      ch.participants.push(participant);
      return ch;
    });
    setJoinName("");
    setMessage(
      `${name} joined and put in ${formatXlmExact(stake)} XLM. The pot grows. No backing out now.`,
    );
  }

  async function onProofFile(file: File | null) {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = "";
    setProofPreview("");
    if (!file) {
      setProofFile(null);
      return;
    }
    // Magic-byte sniffing, not the file name or browser MIME type:
    // SVG and renamed scripts are rejected before any preview exists.
    const check = await checkProofFile(file);
    if (!check.ok) {
      setProofFile(null);
      return setProofError(check.error ?? "Pick a photo.");
    }
    setProofError("");
    setProofFile(file);
    const url = URL.createObjectURL(file);
    previewRef.current = url;
    setProofPreview(url);
  }

  async function onCheckin(ev: React.FormEvent) {
    ev.preventDefault();
    const pid =
      eligibleForCheckin.find((p) => p.id === checkinParticipant)?.id ??
      eligibleForCheckin[0]?.id ??
      "";
    if (!pid) return setProofError("No active participant is waiting to check in today.");
    const proof = cleanText(proofText, 500);
    if (!proofFile && proof.length < 3)
      return setProofError("Upload a proof photo, or describe your proof in a few words.");
    if (proofFile) {
      const check = await checkProofFile(proofFile);
      if (!check.ok) return setProofError(check.error ?? "Pick a photo.");
    }
    setProofError("");
    // Hash the actual file bytes when a photo is attached, so the proof
    // cannot be swapped later. Text-only proof hashes the description.
    const hash = proofFile
      ? await sha256HexBytes(await proofFile.arrayBuffer())
      : await sha256Hex(`${c.id}|${pid}|day-${c.currentDay}|${proof}`);
    const checkinId = `ci-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    if (proofFile) {
      const url = URL.createObjectURL(proofFile);
      proofImagesRef.current = { ...proofImagesRef.current, [checkinId]: url };
      setProofImages(proofImagesRef.current);
    }
    updateChallenge(c.id, (ch) => {
      ch.checkins.push({
        id: checkinId,
        participantId: pid,
        day: ch.currentDay,
        proofText: proof || (proofFile ? safeFileName(proofFile.name) : ""),
        proofFileName: proofFile ? safeFileName(proofFile.name) : undefined,
        proofFileSize: proofFile?.size,
        proofHash: hash,
        status: "pending",
        submittedLabel: `Day ${ch.currentDay}`,
      });
      const p = ch.participants.find((x) => x.id === pid);
      if (p) p.days[ch.currentDay - 1] = "pending";
      return ch;
    });
    setLastHash(hash);
    setProofText("");
    await onProofFile(null);
    setMessage(
      `Proof sent for ${nameOf(pid)}, day ${c.currentDay}. Now the referee decides.`,
    );
  }

  return (
    <>
      <section className="challenge-head">
        <span className="pill pill-live">
          {c.isDemo ? "Demo challenge" : "Your demo challenge"} · no real money ·{" "}
          {c.mode === "split" ? "Winners split the pot" : "Losers pay charity"}
        </span>
        <h1>{c.title}</h1>
        <p className="goal">{c.goal}</p>
        <p className="card-timing challenge-timing">
          <strong>{timingLine(c)}</strong>
          {startAt && upcoming ? <span> · {formatExact(startAt)} · joining is open</span> : null}
          {!upcoming && !ended ? <span> · joining is closed</span> : null}
        </p>
        <div className="challenge-actions">
          <ShareButton
            title={`Forfeit: ${c.title}`}
            text={`Stake ${formatXlmExact(stake)} XLM with us on "${c.title}". Flake, and you fund the pot:`}
          />
          {!tour && c.isDemo && (
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setTour(true)}>
              ▶ Guided demo
            </button>
          )}
          <Link href="/profile" className="btn btn-ghost btn-small">
            Reputation
          </Link>
        </div>

        {tour && (
          <div className="tour-banner" role="region" aria-label="Guided demo">
            <div className="tour-head">
              <span className="pill pill-live">
                Guided demo · step {tourStep} of 5
              </span>
              <button
                type="button"
                className="tour-close"
                onClick={() => setTour(false)}
                aria-label="Close guided demo"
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
            {tourStep === 1 && demoRole !== "referee" ? (
              <a
                href="#referee-panel"
                className="btn btn-primary btn-small"
                onClick={() => setDemoRole("referee")}
              >
                {activeStep.cta}
              </a>
            ) : activeStep.target.startsWith("#") ? (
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
                className="btn btn-ghost btn-small u-ml-3"
                onClick={() => {
                  resetDemo();
                  setMessage("Demo reset. Start again from step 1.");
                }}
              >
                Reset &amp; replay
              </button>
            )}
          </div>
        )}

        <div className="referee-banner" role="note">
          <strong>Referee (demo label): {c.refereeName}</strong>
          <p>
            This name is only a label in the demo. It does not prove who
            anyone is. You are viewing as a participant, so referee actions
            are hidden. Switch the demo view below only if you want to test
            the referee flow. In a live challenge, the referee is a wallet
            address set at creation, and only that wallet can confirm or
            reject proof.
          </p>
        </div>

        <fieldset className="panel" aria-label="Demo view">
          <legend className="field-label">Demo view</legend>
          <div className="radio-row" role="radiogroup" aria-label="Demo view">
            <label className="radio-card">
              <input
                type="radio"
                name="demoRole"
                value="participant"
                checked={demoRole === "participant"}
                onChange={() => setDemoRole("participant")}
              />
              <strong>Participant</strong>
              <span className="radio-desc">
                What players and viewers see. Proof status only, no referee
                actions.
              </span>
            </label>
            <label className="radio-card">
              <input
                type="radio"
                name="demoRole"
                value="referee"
                checked={demoRole === "referee"}
                onChange={() => setDemoRole("referee")}
              />
              <strong>Referee</strong>
              <span className="radio-desc">
                Test the referee flow. Demo only, anyone can switch here.
                Live mode checks the connected wallet instead.
              </span>
            </label>
          </div>
        </fieldset>

        <div className="stats-grid">
          <div className="stat-card">
            <div className="stat-label">Total pot</div>
            <div className="stat-value" title={`${formatXlmExact(pot)} XLM exactly`}>
              {formatXlmApprox(pot)} <span className="unit">XLM</span>
            </div>
            <div className="stat-sub">from {c.participants.length} player{c.participants.length === 1 ? "" : "s"}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Each person puts in</div>
            <div className="stat-value">
              {formatXlmExact(stake)} <span className="unit">XLM</span>
            </div>
            <div className="stat-sub">{c.participants.length} player{c.participants.length === 1 ? "" : "s"} in</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Progress</div>
            <div className="stat-value">
              {ended
                ? "Ended"
                : upcoming
                  ? timingLine(c).replace("Starts ", "Starts ")
                  : `Day ${c.currentDay} / ${c.durationDays}`}
            </div>
            <div className="stat-sub">
              {c.status === "settled"
                ? "Winners claim their payout"
                : ended
                  ? "Ready to finalize payouts"
                  : upcoming
                    ? startAt
                      ? `${formatExact(startAt)}. Join before then.`
                      : "Join before it starts."
                    : `${daysLeft} day${daysLeft === 1 ? "" : "s"} left, including today`}
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">To finish</div>
            <div className="stat-value">{c.requiredCheckins} days</div>
            <div className="stat-sub">
              {c.mode === "split"
                ? "Winners split the pot"
                : "Losers pay the charity pool"}
            </div>
          </div>
        </div>

        {message && (
          <p className="success" role="status" aria-live="polite">
            {message}
          </p>
        )}
      </section>

      <section className="panel streak-panel" aria-labelledby="streak-heading">
        <h2 id="streak-heading">Players and streaks</h2>
        <p className="panel-lede">
          {upcoming
            ? "Players are in and waiting. Check-ins begin when the challenge starts."
            : "Each box is one day. Miss too many days and you are out."}
        </p>
        {c.participants.length === 0 ? (
          <p className="notice">Nobody has joined yet. Join below to start the pot.</p>
        ) : (
          <>
          <ListControls
            idPrefix="demo-participants"
            label="participants"
            query={participantsList.query}
            onQueryChange={participantsList.setQuery}
            page={participantsList.page}
            totalPages={participantsList.totalPages}
            onPageChange={participantsList.setPage}
            total={participantsList.total}
            unfilteredTotal={participantsList.unfilteredTotal}
            from={participantsList.from}
            to={participantsList.to}
            searchLabel="Search participants"
            searchPlaceholder="Search by name"
          />
          {participantsList.pageItems.length === 0 ? (
            <p className="notice">No participants match your search. Clear the search to see everyone.</p>
          ) : (
          <div className="grid-wrap">
            <table className="streak">
              <caption className="stat-label table-caption">
                Players by day
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="participant-col">Player</th>
                  {Array.from({ length: c.durationDays }, (_, i) => (
                    <th
                      key={i}
                      scope="col"
                      className={group === "active" && i === c.currentDay - 1 ? "today-col" : undefined}
                    >
                      D{i + 1}
                      {group === "active" && i === c.currentDay - 1 ? (
                        <span className="today-dot" aria-label="today" />
                      ) : null}
                    </th>
                  ))}
                  <th scope="col" className="done-col">Done</th>
                </tr>
              </thead>
              <tbody>
                {participantsList.pageItems.map((p) => (
                  <tr key={p.id}>
                    <td className="participant-col">
                      <span className="participant-id">
                        <Avatar name={p.name} size="xs" dimmed={p.status === "failed"} />
                        <span className="participant-text">
                          <span className="participant-name">{p.name}</span>
                          <span className="participant-sub">
                            <StreakFlame participant={p} />
                            <span
                              className={`status-text status-${p.status}`}
                            >
                              {p.status}
                            </span>
                          </span>
                        </span>
                      </span>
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
                    <td className="done-col">
                      <strong>
                        {confirmedCount(p)}/{c.requiredCheckins}
                      </strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
          </>
        )}
        <div className="legend" aria-label="Legend">
          <span><span className="cell cell-confirmed">✓</span>Done</span>
          <span><span className="cell cell-pending">?</span>Waiting</span>
          <span><span className="cell cell-rejected">✕</span>Rejected</span>
          <span><span className="cell cell-missed">✕</span>Missed</span>
          <span><span className="cell cell-none">-</span>No check-in</span>
          <span><span className="cell cell-upcoming">·</span>Upcoming</span>
        </div>
      </section>

      {demoRole === "participant" && (
        <section className="panel" aria-labelledby="proof-status-heading">
          <h2 id="proof-status-heading">Proof status</h2>
          <p className="panel-lede">
            You are viewing as a participant. Referee actions are hidden.
            The referee for this demo is labelled {c.refereeName}. Switch
            the demo view above to Referee only to test that flow.
          </p>
          {pendingCheckins.length === 0 ? (
            <p className="notice">No proof waiting for the referee.</p>
          ) : (
            <>
            <ListControls
              idPrefix="demo-proof"
              label="proof items"
              labelSingular="proof item"
              query={pendingList.query}
              onQueryChange={pendingList.setQuery}
              page={pendingList.page}
              totalPages={pendingList.totalPages}
              onPageChange={pendingList.setPage}
              total={pendingList.total}
              unfilteredTotal={pendingList.unfilteredTotal}
              from={pendingList.from}
              to={pendingList.to}
              searchLabel="Search waiting proof"
              searchPlaceholder="Search by name"
            />
            {pendingList.pageItems.length === 0 ? (
              <p className="notice">No waiting proof matches your search. Clear the search to see it all.</p>
            ) : pendingList.pageItems.map((ci) => (
              <div key={ci.id} className="pending-item">
                <div>
                  <strong className="pending-who">
                    <Avatar name={nameOf(ci.participantId)} size="sm" />
                    {nameOf(ci.participantId)} · Day {ci.day}
                  </strong>
                  <p className="proof">{ci.proofText}</p>
                  <p className="proof">{ci.submittedLabel}</p>
                </div>
                <span className="pill">Waiting for referee</span>
              </div>
            ))}
            </>
          )}
        </section>
      )}

      {demoRole === "referee" && (
      <section className="panel" id="referee-panel" aria-labelledby="referee-heading">
        <h2 id="referee-heading">Referee panel (demo)</h2>
        <p className="panel-lede">
          {upcoming
            ? "No proof yet. Proof checking starts when the challenge begins. Demo only: the referee name is just a label, so anyone using this browser can test these buttons."
            : "Demo only: the referee name above is just a label, with no identity check. Anyone using this browser can test the referee buttons below. In live mode, only the referee wallet gets these controls."}
        </p>
        {pendingCheckins.length === 0 ? (
          <p className="notice">No proof waiting. The referee can relax for now.</p>
        ) : (
          <>
          <ListControls
            idPrefix="demo-referee-queue"
            label="proof items"
            labelSingular="proof item"
            query={pendingList.query}
            onQueryChange={pendingList.setQuery}
            page={pendingList.page}
            totalPages={pendingList.totalPages}
            onPageChange={pendingList.setPage}
            total={pendingList.total}
            unfilteredTotal={pendingList.unfilteredTotal}
            from={pendingList.from}
            to={pendingList.to}
            searchLabel="Search waiting proof"
            searchPlaceholder="Search by name"
          />
          {pendingList.pageItems.length === 0 ? (
            <p className="notice">No waiting proof matches your search. Clear the search to see it all.</p>
          ) : pendingList.pageItems.map((ci) => (
            <div key={ci.id} className="pending-item">
              <div>
                <strong className="pending-who">
                  <Avatar name={nameOf(ci.participantId)} size="sm" />
                  {nameOf(ci.participantId)} · Day {ci.day}
                </strong>
                <p className="proof">{ci.proofText}</p>
                {proofImages[ci.id] ? (
                  <a
                    href={proofImages[ci.id]}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="proof-thumb-link"
                    aria-label={`View ${nameOf(ci.participantId)} proof photo larger`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={proofImages[ci.id]}
                      alt={`Proof photo from ${nameOf(ci.participantId)}, day ${ci.day}`}
                      className="proof-thumb"
                    />
                    <span className="hint">Tap to view larger</span>
                  </a>
                ) : ci.proofFileName ? (
                  <p className="proof">
                    Photo: {ci.proofFileName}
                    {ci.proofFileSize
                      ? ` (${formatFileSize(ci.proofFileSize)})`
                      : ""}
                  </p>
                ) : null}
                <p className="proof">{ci.submittedLabel}</p>
                
              </div>
              <div className="pending-actions">
                <button
                  type="button"
                  className="btn btn-confirm btn-small"
                  onClick={() => judge(ci.id, "confirmed")}
                  aria-label={`Approve ${nameOf(ci.participantId)} day ${ci.day} check-in`}
                >
                  Approve ✓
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
          ))}
          </>
        )}
      </section>
      )}

      {group === "active" && (
        <section className="panel" id="checkin-panel" aria-labelledby="checkin-heading">
          <h2 id="checkin-heading">Check in: day {c.currentDay}</h2>
          <p className="panel-lede">
            Post proof that you did it today. The referee will check it.
          </p>
          {eligibleForCheckin.length === 0 ? (
            <p className="notice">
              Everyone still in has checked in today, or is out. Check the
              waiting proof above, then move to the next day below.
            </p>
          ) : (
            <form onSubmit={onCheckin} className="inline-form" noValidate>
              <div className="field">
                <label htmlFor="checkin-participant">Checking in as</label>
                <select
                  id="checkin-participant"
                  value={eligibleForCheckin.find((p) => p.id === checkinParticipant)?.id ?? eligibleForCheckin[0].id}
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
                <label htmlFor="proof-photo">
                  Proof photo or video <span className="hint">- photo up to 5MB, video up to 20MB</span>
                </label>
                <label className="upload-box" htmlFor="proof-photo">
                  <span className="upload-icon" aria-hidden="true">📷</span>
                  <span>
                    {proofFile
                      ? "Tap to replace the photo"
                      : "Tap to upload a photo"}
                  </span>
                </label>
                <input
                  id="proof-photo"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif,video/mp4,video/quicktime,video/webm"
                  capture="environment"
                  className="visually-hidden"
                  onChange={(e) => void onProofFile(e.target.files?.[0] ?? null)}
                  aria-describedby="proof-retention"
                />
                {proofFile && proofPreview && (
                  <div className="proof-preview">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={proofPreview}
                      alt="Your proof photo preview"
                      className="proof-thumb"
                    />
                    <span className="proof-file-meta">
                      {safeFileName(proofFile.name)} · {formatFileSize(proofFile.size)}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => void onProofFile(null)}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
              <div className="field">
                <label htmlFor="proof">
                  Short description <span className="hint">(optional)</span>
                </label>
                <input
                  id="proof"
                  value={proofText}
                  maxLength={500}
                  onChange={(e) => setProofText(e.target.value)}
                  placeholder="e.g. 50 push ups done at 7:12am"
                  aria-invalid={!!proofError}
                  aria-describedby={proofError ? "err-proof" : undefined}
                />
                {proofError && (
                  <p className="field-error" id="err-proof" role="alert">
                    {proofError}
                  </p>
                )}
              </div>
              <p className="hint proof-retention" id="proof-retention">
                Your proof is only shared with your referee and group. It
                deletes 24 hours after the challenge ends.
              </p>
              <button type="submit" className="btn btn-primary">
                Send proof
              </button>
            </form>
          )}

        </section>
      )}

      {group === "active" && (
        <section className="panel" aria-labelledby="join-heading">
          <h2 id="join-heading">Joining is closed</h2>
          <p className="panel-lede">
            Joining closes when the challenge starts. This challenge has
            already started, so no one else can join. You can still follow
            along and see who wins.
          </p>
        </section>
      )}

      {upcoming && (
        <section className="panel" aria-labelledby="join-heading">
          <h2 id="join-heading">Join this challenge</h2>
          <p className="panel-lede">
            Put in {formatXlmExact(stake)} XLM to join. There is no limit
            on how many can join. This is a demo, so no real money moves. The referee name, {c.refereeName}, is only a demo label. By joining,
            you accept their decisions. Joining closes when the challenge
            starts{startAt ? ` ${timingLine(c).toLowerCase()}, ${formatExact(startAt)}` : ""}. Proof photos
            are only shared with your referee and group, and delete 24
            hours after the challenge ends.
          </p>
          <form onSubmit={onJoin} className="inline-form" noValidate>
            <div className="field">
              <label htmlFor="join-name">Your display name</label>
              <input
                id="join-name"
                value={joinName}
                maxLength={60}
                onChange={(e) => setJoinName(e.target.value)}
                placeholder="e.g. Tobi, from the gym"
                aria-invalid={!!joinError}
                aria-describedby={joinError ? "err-join" : undefined}
              />
            </div>
            <div className="field">
              <label htmlFor="join-stake">Amount (XLM)</label>
              <input
                id="join-stake"
                inputMode="decimal"
                value={joinStake}
                maxLength={20}
                onChange={(e) => setJoinStake(e.target.value)}
                placeholder={formatXlmExact(stake)}
                aria-invalid={!!joinError}
                aria-describedby={joinError ? "err-join" : undefined}
              />
            </div>
            <button type="submit" className="btn btn-secondary">
              Join the challenge
            </button>
          </form>
          {joinError && (
            <p className="field-error u-mt-4" id="err-join" role="alert">
              {joinError}
            </p>
          )}
        </section>
      )}

      <section className="panel" id="settle-panel" aria-labelledby="settle-heading">
        <h2 id="settle-heading">
          Payouts {settlement.projected ? "(if it ended today)" : ""}
        </h2>
        <p className="panel-lede">
          {c.mode === "split"
            ? "Winners share the whole pot equally, including money from people who failed."
            : "Winners get their money back. Money from people who failed goes to the Forfeit charity pool, a public wallet anyone can track."}{" "}
          If nobody finishes, the whole pot goes to the Forfeit charity pool.
          After the end, payouts are finalized first, then each winner
          claims their own payout.
          {settlement.projected &&
            " This shows what would happen if everyone still in the challenge finishes."}
        </p>

        {c.participants.length === 0 ? (
          <p className="notice">Nobody has put money in yet, so there is no pot.</p>
        ) : (
          <>
          <ListControls
            idPrefix="demo-payouts"
            label="payout rows"
            labelSingular="payout row"
            query={payoutList.query}
            onQueryChange={payoutList.setQuery}
            page={payoutList.page}
            totalPages={payoutList.totalPages}
            onPageChange={payoutList.setPage}
            total={payoutList.total}
            unfilteredTotal={payoutList.unfilteredTotal}
            from={payoutList.from}
            to={payoutList.to}
            searchLabel="Search payouts"
            searchPlaceholder="Search by name"
          />
          {payoutList.pageItems.length === 0 ? (
            <p className="notice">No payout rows match your search. Clear the search to see everyone.</p>
          ) : (
          <div className="grid-wrap">
            <table className="payouts">
              <caption className="stat-label table-caption">
                Who gets what {settlement.projected ? "(if it ended today)" : ""}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Who</th>
                  <th scope="col">Why</th>
                  <th scope="col" className="amount">Payout</th>
                </tr>
              </thead>
              <tbody>
                {payoutList.pageItems.map((row, i) => (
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
                      {c.status === "settled" &&
                      row.kind === "finisher" &&
                      row.participantId ? (
                        c.participants.find((p) => p.id === row.participantId)
                          ?.claimed ? (
                          <span className="pill pill-finished u-ml-3">Claimed</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary btn-small u-ml-3"
                            onClick={() => {
                              updateChallenge(c.id, (ch) => {
                                const winner = ch.participants.find(
                                  (p) => p.id === row.participantId,
                                );
                                if (winner) winner.claimed = true;
                                return ch;
                              });
                              setMessage(
                                `${row.recipient} claimed ${formatXlmExact(row.stroops)} XLM. Demo only, no real money moved.`,
                              );
                            }}
                          >
                            Claim payout (demo)
                          </button>
                        )
                      ) : null}
                    </td>
                    <td>{row.note}</td>
                    <td className="amount" title={`${formatXlmExact(row.stroops)} XLM`}>
                      ≈{formatXlmApprox(row.stroops)} XLM
                      <span className="exact">{formatXlmExact(row.stroops)} XLM</span>
                    </td>
                  </tr>
                ))}
                <tr className="total">
                  <td colSpan={2}>Total pot</td>
                  <td className="amount">
                    {formatXlmApprox(settlement.pot)} XLM
                    <span className="exact">{formatXlmExact(settlement.pot)} XLM</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          )}
          </>
        )}

        <p className="hint u-mt-4">
          Demo controls below move time forward for testing. They are not
          referee actions. Finalizing payouts is not a referee action
          either: in live mode anyone can finalize after the end, the
          contract decides who gets what, and each winner then claims
          their own payout.
        </p>
        <div className="sim-controls">
          {upcoming && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                updateChallenge(c.id, (ch) => ({
                  ...ch,
                  status: "active",
                  currentDay: 1,
                  startAt: new Date().toISOString(),
                  participants: ch.participants.map((p) => ({
                    ...p,
                    days: p.days.map((d, i) => (i === 0 ? "none" : d)),
                  })),
                }));
                setMessage("Challenge started. Day 1 check-ins are open, joining is now closed.");
              }}
            >
              Start it now (demo only)
            </button>
          )}
          {group === "active" && (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  const hadPending = pendingCheckins.length > 0;
                  updateChallenge(c.id, advanceDay);
                  setMessage(
                    c.currentDay >= c.durationDays
                      ? "Final day done. The challenge has ended. Finalize the payouts below."
                      : `Now on day ${c.currentDay + 1}.${
                          hadPending
                            ? " Proof that was not checked in time counts as missed."
                            : ""
                        } Anyone without approved proof missed the day.`,
                  );
                }}
              >
                Move to next day →
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  updateChallenge(c.id, fastForward);
                  setMessage(
                    "Everyone still in finished their remaining days. The challenge has ended. Finalize the payouts below.",
                  );
                }}
              >
                Skip to the end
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
                  "Payouts finalized. Winners can now claim the amounts shown in the table above.",
                );
              }}
            >
              Finalize payouts
            </button>
          )}
          {c.isDemo && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                resetDemo();
                setLastHash("");
                setMessage("Demo reset to day 6. King is out, two proofs are waiting, Presh is still in bed.");
              }}
            >
              Restart demo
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
            <p className="celebration-title">🏆 Payouts finalized</p>
          <p className="success">
            Winners claim their own payout from the table above
            {settlement.dustStroops > 0n &&
              `, with a small leftover of ${formatXlmExact(settlement.dustStroops)} XLM going to the charity pool`}
            .
          </p>
          </div>
        )}
        {!ended && pendingCheckins.length > 0 && (
          <p className="notice">
            {pendingCheckins.length} proof still waiting for the referee.
            {demoRole === "referee"
              ? " If you move to the next day now, unchecked proof counts as missed. Check it first."
              : " Switch the demo view to Referee to test checking it."}
          </p>
        )}
      </section>
    </>
  );
}
