"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Challenge, SettlementMode } from "../../lib/forfeit";
import { formatXlmExact, isStellarAddress, xlmToStroops } from "../../lib/forfeit";
import { useChallenges } from "../../lib/store";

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
  const [required, setRequired] = useState("7");
  const [refereeName, setRefereeName] = useState("");
  const [refereeAddress, setRefereeAddress] = useState("");
  const [mode, setMode] = useState<SettlementMode>("split");
  const [charityName, setCharityName] = useState("");
  const [charityAddress, setCharityAddress] = useState("");
  const [errors, setErrors] = useState<Errors>({});

  function validate(): Errors {
    const e: Errors = {};
    if (title.trim().length < 3) e.title = "Give it a name people will remember (at least 3 characters).";
    if (goal.trim().length < 10) e.goal = "Describe the goal and what counts as proof (at least 10 characters).";
    const stakeStroops = xlmToStroops(stake);
    if (stakeStroops === null || stakeStroops <= 0n)
      e.stake = "Stake must be a positive XLM amount, up to 7 decimal places.";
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
      e.refereeAddress = "That doesn't look like a Stellar address (starts with G, 56 characters). Leave blank in demo mode.";
    if (charityName.trim().length < 2)
      e.charityName = "Name a charity, it receives forfeits in charity mode, dust, and the pot if nobody finishes.";
    if (charityAddress.trim() && !isStellarAddress(charityAddress))
      e.charityAddress = "That doesn't look like a Stellar address (starts with G, 56 characters). Leave blank in demo mode.";
    return e;
  }

  function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length > 0) return;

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
      mode,
      charityName: charityName.trim(),
      charityAddress: charityAddress.trim(),
      status: "active",
      currentDay: 1,
      participants: [],
      checkins: [],
      isDemo: false,
      createdLabel: "Created in demo mode (simulated locally)",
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
      <section className="hero" style={{ paddingBottom: "0.5rem" }}>
        <p className="eyebrow">New challenge</p>
        <h1 style={{ fontSize: "clamp(2.2rem, 6vw, 3.6rem)" }}>
          Set the goal. <span className="accent">Stake the pot.</span>
        </h1>
        <p className="lede">
          In live mode these terms are locked into the Soroban escrow contract
          at creation. Here they&apos;re saved in your browser so you can run
          the whole loop in demo mode.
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
              Referee Stellar address <span className="hint">(optional in demo mode)</span>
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
            <span id="mode-label" style={{ fontWeight: 800 }}>
              Settlement mode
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
                <strong>Split the pot</strong>
                <span className="radio-desc">
                  Finishers split everything, including forfeited stakes.
                  Flake, and you fund your friends.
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
                <strong>Forfeits to charity</strong>
                <span className="radio-desc">
                  Finishers get their stake back; forfeited stakes go to the
                  charity below.
                </span>
              </label>
            </div>
          </div>

          <div className="field">
            <label htmlFor="charityName">
              Charity name{" "}
              <span className="hint">- also receives dust &amp; the pot if nobody finishes</span>
            </label>
            <input
              id="charityName"
              value={charityName}
              onChange={(e) => setCharityName(e.target.value)}
              placeholder="e.g. Local food bank in Lagos"
              aria-invalid={!!errors.charityName}
              aria-describedby={errors.charityName ? "err-charityName" : undefined}
            />
            {fieldError("charityName")}
          </div>

          <div className="field">
            <label htmlFor="charityAddress">
              Charity Stellar address <span className="hint">(optional in demo mode)</span>
            </label>
            <input
              id="charityAddress"
              value={charityAddress}
              onChange={(e) => setCharityAddress(e.target.value)}
              placeholder="G… (56 characters)"
              aria-invalid={!!errors.charityAddress}
              aria-describedby={errors.charityAddress ? "err-charityAddress" : undefined}
            />
            {fieldError("charityAddress")}
          </div>
        </div>

        <div className="form-actions">
          <button type="submit" className="btn btn-primary">
            Create challenge (demo mode)
          </button>
          <span className="hint" style={{ color: "var(--muted)" }}>
            No real funds move.{" "}
            {(() => {
              const st = xlmToStroops(stake);
              return st !== null && st > 0n
                ? `4 friends staking = ${formatXlmExact(st * 4n)} XLM pot. `
                : "";
            })()}
            You&apos;ll land on the challenge page, ready to join and check in.
          </span>
        </div>
      </form>
    </>
  );
}
