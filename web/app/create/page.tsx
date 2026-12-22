"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Challenge, SettlementMode } from "../../lib/forfeit";
import { formatXlmExact, isStellarAddress, xlmToStroops } from "../../lib/forfeit";
import { useChallenges } from "../../lib/store";
import {
  defaultStart,
  formatExact,
  localTimezoneLabel,
  relativeDistance,
  toLocalInputValue,
} from "../../lib/time";

type Errors = Partial<Record<string, string>>;

const PRESETS = [
  { label: "🌅 6am Club", title: "Wake up at 6am for 7 days", goal: "Out of bed and proof posted before 06:15 every morning. Photo with the daily code in frame.", stake: "20", duration: "7", required: "7" },
  { label: "🏋️ Gym streak", title: "Gym every day for 14 days", goal: "Train every day and post a gym selfie with the daily code. Rest days don't count unless the referee says so.", stake: "10", duration: "14", required: "12" },
  { label: "📱 Post daily", title: "Post one video daily for 14 days", goal: "Publish one public post/video per day and drop the link as proof before midnight.", stake: "15", duration: "14", required: "14" },
  { label: "💻 Code daily", title: "Ship code daily for 30 days", goal: "One public commit or shipped feature per day; proof is the commit link.", stake: "25", duration: "30", required: "27" },
];


export default function CreatePage() {
  const router = useRouter();
  const { addChallenge } = useChallenges();
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [stake, setStake] = useState("20");
  const [duration, setDuration] = useState("7");
  const [startAt, setStartAt] = useState(() => toLocalInputValue(defaultStart()));
  const [required, setRequired] = useState("7");
  const [refereeName, setRefereeName] = useState("");
  const [refereeAddress, setRefereeAddress] = useState("");
  const [mode, setMode] = useState<SettlementMode>("split");
  const [errors, setErrors] = useState<Errors>({});

  function validate(): Errors {
    const e: Errors = {};
    if (title.trim().length < 3) e.title = "Give it a name people will remember (at least 3 characters).";
    if (goal.trim().length < 10) e.goal = "Describe the goal and what counts as proof (at least 10 characters).";
    const stakeStroops = xlmToStroops(stake);
    if (stakeStroops === null || stakeStroops <= 0n)
      e.stake = "Enter an amount above zero, like 20.";
    const start = startAt ? new Date(startAt) : null;
    if (!start || Number.isNaN(start.getTime()) || start.getTime() <= Date.now())
      e.startAt = "Pick a start date and time in the future. Joining closes when the challenge starts, so friends need time to join first.";
    const dur = Number(duration);
    if (!Number.isInteger(dur) || dur < 1 || dur > 90)
      e.duration = "Duration must be a whole number of days, 1-90.";
    const req = Number(required);
    if (!Number.isInteger(req) || req < 1)
      e.required = "Required check-ins must be at least 1.";
    else if (Number.isInteger(dur) && req > dur)
      e.required = "Required check-ins can't exceed the number of days.";
    if (refereeName.trim().length < 2)
      e.refereeName = "Name the referee, participants see who judges them before joining.";
    if (refereeAddress.trim() && !isStellarAddress(refereeAddress))
      e.refereeAddress = "That does not look like a valid wallet address. It starts with G and has 56 characters. You can also leave it blank.";
    return e;
  }

  function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length > 0) return;

    const start = startAt ? new Date(startAt) : null;
    if (!start || Number.isNaN(start.getTime()) || start.getTime() <= Date.now())
      e.startAt = "Pick a start date and time in the future. Joining closes when the challenge starts, so friends need time to join first.";
    const dur = Number(duration);
    const challenge: Challenge = {
      id: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      title: title.trim(),
      goal: goal.trim(),
      stakeStroops: (xlmToStroops(stake) ?? 0n).toString(),
      durationDays: dur,
      requiredCheckins: Number(required),
      refereeName: refereeName.trim(),
      refereeAddress: refereeAddress.trim(),
      startAt: new Date(startAt).toISOString(),
      mode,
      status: "open",
      currentDay: 0,
      participants: [],
      checkins: [],
      isDemo: false,
      createdLabel: "Demo challenge",
    };
    addChallenge(challenge);
    router.push(`/challenge/${challenge.id}`);
  }

  const fieldError = (key: string) =>
    errors[key] ? (
      <p className="field-error" id={`err-${key}`} role="alert">
        {errors[key]}
      </p>
    ) : null;

  return (
    <>
      <section className="hero hero-compact">
        <p className="eyebrow">New challenge</p>
        <h1>
          Set the goal. <span className="accent">Put money on it.</span>
        </h1>
        <p className="lede">
          Win your challenge, get your money back. Lose, and it goes to the
          other participants or the charity pool. Set your rules below.
        </p>
      </section>

      <div className="preset-row" role="group" aria-label="Challenge presets">
        <span className="stat-label">Start from a preset</span>
        <div className="preset-chips">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => {
                setTitle(preset.title);
                setGoal(preset.goal);
                setStake(preset.stake);
                setDuration(preset.duration);
                setRequired(preset.required);
                setErrors({});
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <form className="panel" onSubmit={onSubmit} noValidate aria-label="Create challenge">
        <div className="form-grid">
          <div className="field full">
            <label htmlFor="title">Challenge title</label>
            <input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="50 push ups daily"
              aria-invalid={!!errors.title}
              aria-describedby={errors.title ? "err-title" : undefined}
            />
            {fieldError("title")}
          </div>

          <div className="field full">
            <label htmlFor="goal">
              Goal &amp; what counts as proof{" "}
              <span className="hint">- be specific, the referee judges against this</span>
            </label>
            <textarea
              id="goal"
              rows={3}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="50 push ups every morning before 8am. Post a video or photo with today's code as proof."
              aria-invalid={!!errors.goal}
              aria-describedby={errors.goal ? "err-goal" : undefined}
            />
            {fieldError("goal")}
          </div>

          <div className="field">
            <label htmlFor="stake">Stake per person (XLM)</label>
            <input
              id="stake"
              inputMode="decimal"
              placeholder="20"
              value={stake}
              onChange={(e) => setStake(e.target.value)}
              aria-invalid={!!errors.stake}
              aria-describedby={errors.stake ? "err-stake" : undefined}
            />
            {fieldError("stake")}
          </div>

          <div className="field">
            <label htmlFor="duration">Duration (days)</label>
            <input
              id="duration"
              inputMode="numeric"
              placeholder="7"
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              aria-invalid={!!errors.duration}
              aria-describedby={errors.duration ? "err-duration" : undefined}
            />
            {fieldError("duration")}
          </div>

          <div className="field">
            <label htmlFor="startAt">
              Starts on{" "}
              <span className="hint">- date and time, joining closes then</span>
            </label>
            <input
              id="startAt"
              type="datetime-local"
              value={startAt}
              min={toLocalInputValue(new Date())}
              onChange={(e) => setStartAt(e.target.value)}
              aria-invalid={!!errors.startAt}
              aria-describedby={errors.startAt ? "err-startAt" : "start-hint"}
            />
            {fieldError("startAt")}
            {(() => {
              const start = startAt ? new Date(startAt) : null;
              if (!start || Number.isNaN(start.getTime())) return null;
              const future = start.getTime() > Date.now();
              return (
                <p className="hint start-hint" id="start-hint" aria-live="polite">
                  {future ? (
                    <>
                      <strong>Starts {relativeDistance(start)}</strong> ·{" "}
                      {formatExact(start)} ({localTimezoneLabel()} time).
                      Friends can join until then.
                    </>
                  ) : (
                    "That time has passed. Pick a time in the future."
                  )}
                </p>
              );
            })()}
          </div>

          <div className="field">
            <label htmlFor="required">
              Required check-ins{" "}
              <span className="hint">- confirmed check-ins needed to finish</span>
            </label>
            <input
              id="required"
              inputMode="numeric"
              placeholder="7"
              value={required}
              onChange={(e) => setRequired(e.target.value)}
              aria-invalid={!!errors.required}
              aria-describedby={errors.required ? "err-required" : undefined}
            />
            {fieldError("required")}
          </div>

          <div className="field">
            <label htmlFor="refereeName">
              Referee name{" "}
              <span className="hint">- shown to everyone before they join</span>
            </label>
            <input
              id="refereeName"
              value={refereeName}
              onChange={(e) => setRefereeName(e.target.value)}
              placeholder="e.g. Maya, my sister"
              aria-invalid={!!errors.refereeName}
              aria-describedby={errors.refereeName ? "err-refereeName" : undefined}
            />
            {fieldError("refereeName")}
          </div>

          <div className="field">
            <label htmlFor="refereeAddress">
              Referee wallet address <span className="hint">(optional)</span>
            </label>
            <input
              id="refereeAddress"
              value={refereeAddress}
              onChange={(e) => setRefereeAddress(e.target.value)}
              placeholder="G… (56 characters)"
              aria-invalid={!!errors.refereeAddress}
              aria-describedby={errors.refereeAddress ? "err-refereeAddress" : undefined}
            />
            {fieldError("refereeAddress")}
          </div>

          <div className="field full">
            <span id="mode-label" className="field-label">
              Where does the money go?
            </span>
            <div className="radio-row" role="radiogroup" aria-labelledby="mode-label">
              <label className="radio-card">
                <input
                  type="radio"
                  name="mode"
                  value="split"
                  checked={mode === "split"}
                  onChange={() => setMode("split")}
                />
                <strong>Winners split the pot</strong>
                <span className="radio-desc">
                  Everyone who finishes shares the whole pot, including money
                  from people who failed.
                </span>
              </label>
              <label className="radio-card">
                <input
                  type="radio"
                  name="mode"
                  value="charity"
                  checked={mode === "charity"}
                  onChange={() => setMode("charity")}
                />
                <strong>Losers pay charity</strong>
                <span className="radio-desc">
                  Winners get their money back. Money from people who failed
                  goes to the Forfeit charity pool.
                </span>
              </label>
            </div>
          </div>

          <div className="field full">
            <p className="hint">
              Charity money always goes to the Forfeit charity pool, one
              public wallet that anyone can track. It is shown in the footer
              of this site. Nobody creating or joining a challenge can change
              where it goes. Proof photos are only shared with the referee
              and group, and delete 24 hours after the challenge ends.
            </p>
          </div>
        </div>

        <div className="form-actions">
          <button type="submit" className="btn btn-primary">
            Create challenge
          </button>
          <span className="hint">
            This is a demo, so no real money moves.{" "}
            {(() => {
              const st = xlmToStroops(stake);
              return st !== null && st > 0n
                ? `If 4 friends join, the pot is ${formatXlmExact(st * 4n)} XLM. `
                : "";
            })()}
            Next, you will see your challenge page, ready to join and check in.
          </span>
        </div>
      </form>
    </>
  );
}
