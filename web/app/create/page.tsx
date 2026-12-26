"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Challenge, SettlementMode } from "../../lib/forfeit";
import { formatXlmExact, xlmToStroops } from "../../lib/forfeit";
import { LIVE_CREATED_KEY } from "../../components/LiveChallengeList";
import { createLiveChallenge, explorerTx, LiveError } from "../../lib/live";
import { saveProofSettings, type ProofTypeSettingClient } from "../../lib/proofClient";
import { registerPrivate } from "../../lib/privateClient";
import { useChallenges } from "../../lib/store";
import {
  defaultStart,
  formatExact,
  localTimezoneLabel,
  relativeDistance,
  toLocalInputValue,
} from "../../lib/time";
import { cleanText, isValidStellarAddress } from "../../lib/validate";
import {
  connectWallet,
  shortAddress,
  useWallet,
  WalletError,
} from "../../lib/wallet";

type Errors = Partial<Record<string, string>>;
type CreateKind = "demo" | "live";

const PRESETS = [
  { label: "🌅 6am Club", title: "Wake up at 6am for 7 days", goal: "Out of bed and proof posted before 06:15 every morning. Photo with the daily code in frame.", stake: "20", duration: "7", required: "7" },
  { label: "🏋️ Gym streak", title: "Gym every day for 14 days", goal: "Train every day and post a gym selfie with the daily code. Rest days don't count unless the referee says so.", stake: "10", duration: "14", required: "12" },
  { label: "📱 Post daily", title: "Post one video daily for 14 days", goal: "Publish one public post/video per day and drop the link as proof before midnight.", stake: "15", duration: "14", required: "14" },
  { label: "💻 Code daily", title: "Ship code daily for 30 days", goal: "One public commit or shipped feature per day; proof is the commit link.", stake: "25", duration: "30", required: "27" },
];

// Check-in period options for live challenges. Daily is the real
// setting. The shorter ones exist so a full challenge can be tested
// on testnet in minutes instead of days, and they say so plainly.
const PERIODS = [
  { value: "86400", label: "Every day (normal challenge)" },
  { value: "3600", label: "Every hour (short, for testing on testnet)" },
  { value: "300", label: "Every 5 minutes (short, for testing on testnet)" },
];

const MAX_STAKE_STROOPS = 1_000_000n * 10_000_000n; // 1,000,000 XLM
const STAGE_COPY: Record<string, string> = {
  simulating: "Checking with the network first...",
  signing: "Approve in your wallet. Check what it shows before you sign.",
  submitting: "Sending to Stellar testnet...",
  confirming: "Waiting for the network to confirm...",
};

export default function CreatePage() {
  const router = useRouter();
  const wallet = useWallet();
  const { addChallenge } = useChallenges();
  const [kind, setKind] = useState<CreateKind>("demo");
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [stake, setStake] = useState("20");
  const [duration, setDuration] = useState("7");
  const [periodSecs, setPeriodSecs] = useState("86400");
  const [startAt, setStartAt] = useState(() => toLocalInputValue(defaultStart()));
  const [required, setRequired] = useState("7");
  const [refereeName, setRefereeName] = useState("");
  const [refereeAddress, setRefereeAddress] = useState("");
  const [mode, setMode] = useState<SettlementMode>("split");
  const [proofType, setProofType] = useState<ProofTypeSettingClient>("either");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [joinPassword, setJoinPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [liveError, setLiveError] = useState("");
  const [created, setCreated] = useState<{ id: string; hash: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const submitting = useRef(false);

  // Links from live pages arrive as /create?mode=live.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("mode") === "live") {
      setKind("live");
    }
  }, []);

  const live = kind === "live";
  const period = Number(periodSecs);
  const periods = Number(duration);

  function validate(): Errors {
    const e: Errors = {};
    const cleanTitle = cleanText(title, 140);
    if (cleanTitle.length < 3) e.title = "Give it a name people will remember (at least 3 characters).";
    if (live && new TextEncoder().encode(cleanTitle).length > 128)
      e.title = "Keep the title shorter. Live challenge titles fit in 128 bytes on the network.";
    if (!live && cleanText(goal, 600).length < 10)
      e.goal = "Describe the goal and what counts as proof (at least 10 characters).";
    const stakeStroops = xlmToStroops(stake);
    if (stakeStroops === null || stakeStroops <= 0n)
      e.stake = "Enter an amount above zero, like 20. Up to 7 decimal places.";
    else if (stakeStroops > MAX_STAKE_STROOPS)
      e.stake = "That stake is too large. Keep it at 1,000,000 XLM or less.";
    const start = startAt ? new Date(startAt) : null;
    if (!start || Number.isNaN(start.getTime()) || start.getTime() <= Date.now())
      e.startAt = "Pick a start date and time in the future. Joining closes when the challenge starts, so friends need time to join first.";
    else if (live && start.getTime() > Date.now() + 30 * 86400 * 1000)
      e.startAt = "Live challenges can start at most 30 days from now, so stakes are never locked far into the future.";
    if (!Number.isInteger(periods) || periods < 1 || periods > 366)
      e.duration = live
        ? "Number of check-in periods must be a whole number, 1 to 366."
        : "Duration must be a whole number of days, 1 to 90.";
    else if (!live && periods > 90)
      e.duration = "Duration must be a whole number of days, 1 to 90.";
    else if (live && period * periods > 90 * 86400)
      e.duration = "That runs longer than 90 days in total. Shorten the periods or use fewer of them.";
    const req = Number(required);
    if (!Number.isInteger(req) || req < 1)
      e.required = "Required check-ins must be at least 1.";
    else if (Number.isInteger(periods) && req > periods)
      e.required = live
        ? "Required check-ins can't exceed the number of periods."
        : "Required check-ins can't exceed the number of days.";
    if (live) {
      if (!isValidStellarAddress(refereeAddress.trim()))
        e.refereeAddress =
          "Enter the referee's Stellar wallet address. It starts with G, has 56 characters, and only that wallet can approve proof.";
      if (!wallet)
        e.wallet = "Connect your wallet first. Creating a live challenge is a testnet transaction your wallet signs.";
      if (visibility === "private" && (joinPassword.length < 4 || joinPassword.length > 64))
        e.joinPassword = "Set a password of 4 to 64 characters. Friends need it to join.";
    } else {
      if (cleanText(refereeName, 80).length < 2)
        e.refereeName = "Add a referee name label for the demo, so participants see who is meant to judge proof.";
    }
    return e;
  }

  async function onConnect() {
    setLiveError("");
    try {
      await connectWallet();
      setErrors((prev) => ({ ...prev, wallet: undefined }));
    } catch (err) {
      setLiveError(
        err instanceof WalletError ? err.message : "Connection failed. Try again.",
      );
    }
  }

  async function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    if (submitting.current) return;
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length > 0) return;

    if (!live) {
      const challenge: Challenge = {
        id: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        title: cleanText(title, 140),
        goal: cleanText(goal, 600),
        stakeStroops: (xlmToStroops(stake) ?? 0n).toString(),
        durationDays: periods,
        requiredCheckins: Number(required),
        refereeName: cleanText(refereeName, 80),
        refereeAddress: "",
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
      return;
    }

    if (!wallet) return;
    submitting.current = true;
    setBusy(true);
    setLiveError("");
    setCreated(null);
    try {
      const result = await createLiveChallenge(
        {
          creator: wallet.address,
          referee: refereeAddress.trim(),
          title: cleanText(title, 140),
          stakeStroops: xlmToStroops(stake) ?? 0n,
          startTime: Math.floor(new Date(startAt).getTime() / 1000),
          periodSecs: period,
          numPeriods: periods,
          requiredCheckins: Number(required),
          mode,
        },
        { onStage: (s) => setStage(s) },
      );
      if (result.id <= 0n) {
        setLiveError(
          `The transaction went through (${result.hash}) but the challenge number could not be read. Check the transaction on the explorer, then look the challenge up on the Challenges page.`,
        );
        return;
      }
      setCreated({ id: result.id.toString(), hash: result.hash });
      if (visibility === "private") {
        try {
          await registerPrivate(wallet, result.id, joinPassword);
        } catch (err) {
          setLiveError(
            `The challenge was created on testnet, but making it private failed: ${err instanceof Error ? err.message : "unknown error"}. It may show in the public list until this is fixed. Open the challenge and do not share the link yet.`,
          );
          router.push(`/live/${result.id.toString()}?created=${result.hash}`);
          return;
        }
      }
      try {
        await saveProofSettings(wallet, result.id, proofType);
      } catch {
        // Challenge exists on-chain. Proof type stays either until
        // the creator saves it again; do not block the invite page.
      }
      // Remember it in this browser so the Challenges page shows it
      // at the top under Latest straight away, even before the
      // cached chain list catches up. The list dedupes by number.
      try {
        if (visibility === "private") throw new Error("private: keep off the public list");
        const startTime = Math.floor(new Date(startAt).getTime() / 1000);
        const entry = {
          id: result.id.toString(),
          title: cleanText(title, 140),
          creator: wallet.address,
          referee: refereeAddress.trim(),
          stakeStroops: (xlmToStroops(stake) ?? 0n).toString(),
          potStroops: "0",
          participantCount: 0,
          pendingCheckins: 0,
          mode,
          status: "open",
          group: "upcoming",
          startTime,
          endTime: startTime + period * periods,
          numPeriods: periods,
          requiredCheckins: Number(required),
          trendingScore: 0,
        };
        const raw = window.localStorage.getItem(LIVE_CREATED_KEY);
        const existing = raw ? (JSON.parse(raw) as unknown[]) : [];
        const kept = (Array.isArray(existing) ? existing : []).filter(
          (i) =>
            i &&
            typeof i === "object" &&
            (i as { id?: string }).id !== entry.id,
        );
        window.localStorage.setItem(
          LIVE_CREATED_KEY,
          JSON.stringify([entry, ...kept].slice(0, 20)),
        );
      } catch {
        // Storage is a nicety here. The chain list picks the
        // challenge up within one cache window either way.
      }
      // Route to the invite page, carrying the creation transaction
      // hash so it stays visible there with its explorer link.
      router.push(`/live/${result.id.toString()}?created=${result.hash}`);
    } catch (err) {
      setLiveError(
        err instanceof LiveError || err instanceof WalletError
          ? err.message
          : "Something went wrong. Nothing was sent. Try again.",
      );
    } finally {
      submitting.current = false;
      setBusy(false);
      setStage("");
    }
  }

  const fieldError = (key: string) =>
    errors[key] ? (
      <p className="field-error" id={`err-${key}`} role="alert">
        {errors[key]}
      </p>
    ) : null;

  const inviteUrl =
    created && typeof window !== "undefined"
      ? `${window.location.origin}/live/${created.id}`
      : "";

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

      <div className="field full u-mt-6">
        <span id="kind-label" className="field-label">
          Live on testnet, or free demo?
        </span>
        <div className="radio-row" role="radiogroup" aria-labelledby="kind-label">
          <label className="radio-card">
            <input
              type="radio"
              name="kind"
              value="live"
              checked={live}
              onChange={() => {
                setKind("live");
                setErrors({});
                setLiveError("");
              }}
            />
            <strong>Live on Stellar testnet</strong>
            <span className="radio-desc">
              Real testnet XLM, held by the contract. Wallet required.
              Testnet money has no real value. Friends join with your invite
              link before it starts.
            </span>
          </label>
          <label className="radio-card">
            <input
              type="radio"
              name="kind"
              value="demo"
              checked={!live}
              onChange={() => {
                setKind("demo");
                setErrors({});
                setLiveError("");
              }}
            />
            <strong>Demo, free</strong>
            <span className="radio-desc">
              No wallet, no money. Try the whole flow in this browser first.
            </span>
          </label>
        </div>
      </div>

      {!live && (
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
                  if (preset.label.includes("Gym")) setProofType("video");
                  setErrors({});
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <form className="panel" onSubmit={onSubmit} noValidate aria-label="Create challenge">
        <div className="form-grid">
          <div className="field full">
            <label htmlFor="title">Challenge title</label>
            <input
              id="title"
              value={title}
              maxLength={140}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="50 push ups daily"
              aria-invalid={!!errors.title}
              aria-describedby={errors.title ? "err-title" : undefined}
            />
            {fieldError("title")}
          </div>

          {!live && (
            <div className="field full">
              <label htmlFor="goal">
                Goal &amp; what counts as proof{" "}
                <span className="hint">- be specific, the referee judges against this</span>
              </label>
              <textarea
                id="goal"
                rows={3}
                maxLength={600}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="50 push ups every morning before 8am. Post a video or photo with today's code as proof."
                aria-invalid={!!errors.goal}
                aria-describedby={errors.goal ? "err-goal" : undefined}
              />
              {fieldError("goal")}
            </div>
          )}

          <div className="field">
            <label htmlFor="stake">
              Stake per person ({live ? "testnet XLM" : "XLM"})
            </label>
            <input
              id="stake"
              inputMode="decimal"
              placeholder="20"
              maxLength={20}
              value={stake}
              onChange={(e) => setStake(e.target.value)}
              aria-invalid={!!errors.stake}
              aria-describedby={errors.stake ? "err-stake" : undefined}
            />
            {fieldError("stake")}
          </div>

          {live && (
            <div className="field">
              <label htmlFor="periodSecs">Check in</label>
              <select
                id="periodSecs"
                value={periodSecs}
                onChange={(e) => setPeriodSecs(e.target.value)}
              >
                {PERIODS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              <p className="hint">
                {period === 86400
                  ? "One check-in per day."
                  : "Short periods are for testing the full flow quickly on testnet."}
              </p>
            </div>
          )}

          <div className="field">
            <label htmlFor="duration">
              {live
                ? period === 86400
                  ? "Duration (days)"
                  : "Number of periods"
                : "Duration (days)"}
            </label>
            <input
              id="duration"
              inputMode="numeric"
              placeholder="7"
              maxLength={3}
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
              maxLength={3}
              value={required}
              onChange={(e) => setRequired(e.target.value)}
              aria-invalid={!!errors.required}
              aria-describedby={errors.required ? "err-required" : undefined}
            />
            {fieldError("required")}
          </div>

          {!live && (
            <div className="field">
              <label htmlFor="refereeName">
                Referee name (demo label)
              </label>
              <input
                id="refereeName"
                value={refereeName}
                maxLength={80}
                onChange={(e) => setRefereeName(e.target.value)}
                placeholder="e.g. Maya, my sister"
                aria-invalid={!!errors.refereeName}
                aria-describedby={errors.refereeName ? "err-refereeName refereeName-hint" : "refereeName-hint"}
              />
              <p className="hint" id="refereeName-hint">
                Demo only: this is just a name label. It does not prove who
                anyone is, and anyone using this browser can test the
                referee buttons. In a live challenge, the referee is a
                wallet address instead.
              </p>
              {fieldError("refereeName")}
            </div>
          )}

          {live && (
            <div className="field">
              <span id="visibility-label" className="field-label">Who can join?</span>
              <div className="radio-row" role="radiogroup" aria-labelledby="visibility-label">
                <label className="radio-card">
                  <input type="radio" name="visibility" checked={visibility === "public"} onChange={() => setVisibility("public")} />
                  <strong>Public</strong>
                  <span className="radio-desc">Anyone can find it in the Challenges list and join.</span>
                </label>
                <label className="radio-card">
                  <input type="radio" name="visibility" checked={visibility === "private"} onChange={() => setVisibility("private")} />
                  <strong>Private, just my friends</strong>
                  <span className="radio-desc">Hidden from the public list. Friends need the link and a password to join.</span>
                </label>
              </div>
              {visibility === "private" && (
                <>
                  <label htmlFor="joinPassword">Join password</label>
                  <input
                    id="joinPassword"
                    type="text"
                    value={joinPassword}
                    maxLength={64}
                    autoComplete="off"
                    onChange={(e) => setJoinPassword(e.target.value)}
                    placeholder="e.g. pushups-with-the-boys"
                    aria-invalid={!!errors.joinPassword}
                    aria-describedby={errors.joinPassword ? "err-joinPassword joinPassword-hint" : "joinPassword-hint"}
                  />
                  <p className="hint" id="joinPassword-hint">
                    Send this password with the challenge link to your
                    friends. Without it, nobody can join through the app,
                    even with the link. Pick something easy to share, not
                    a password you use anywhere else.
                  </p>
                  {fieldError("joinPassword")}
                </>
              )}
            </div>
          )}
          {live && (
            <div className="field">
              <span id="proof-type-label" className="field-label">Proof type</span>
              <div className="radio-row" role="radiogroup" aria-labelledby="proof-type-label">
                {([
                  ["either", "Photo or video"],
                  ["photo", "Photo only"],
                  ["video", "Video only (physical challenges)"],
                ] as [ProofTypeSettingClient, string][]).map(([value, label]) => (
                  <label key={value} className="radio-card">
                    <input type="radio" name="proofType" checked={proofType === value} onChange={() => setProofType(value)} />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <p className="hint">
                Every proof must show the daily code. Everyone in the
                challenge group can see proof and flag fake proof.
                Photo up to 5MB, video up to 20MB.
              </p>
            </div>
          )}
          {live && (
            <div className="field">
            <label htmlFor="refereeAddress">
              Referee wallet address
            </label>
            <p className="hint" id="refereeAddress-hint">
              Only this wallet can confirm or reject proof. The name does
              not matter, the wallet proves who the referee is. Send them
              the challenge link after creating it. They open the link,
              connect that exact wallet, and the referee controls appear
              for them. Nobody else gets those controls.
            </p>
            <input
              id="refereeAddress"
              value={refereeAddress}
              maxLength={56}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setRefereeAddress(e.target.value)}
              placeholder="G... (56 characters)"
              aria-invalid={!!errors.refereeAddress}
              aria-describedby={errors.refereeAddress ? "err-refereeAddress refereeAddress-hint" : "refereeAddress-hint"}
            />
            {fieldError("refereeAddress")}
            {live && wallet && refereeAddress.trim() === wallet.address && (
              <p className="hint" role="note">
                That is your own wallet. You can referee, but the referee
                cannot join, so you would not be able to stake in this
                challenge yourself.
              </p>
            )}
          </div>
          )}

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

          {live && (
            <div className="field full">
              <span className="field-label">Your wallet</span>
              {wallet ? (
                <p className="hint" role="status">
                  Connected with {wallet.walletName}: {shortAddress(wallet.address)}.
                  Creating costs a small testnet network fee. Your stake is
                  only paid when you join the challenge, before it starts.
                </p>
              ) : (
                <>
                  <p className="hint">
                    Connect a Stellar wallet on testnet to create this
                    challenge. On a phone, use the Connect wallet button at
                    the top for wallet app options. Testnet money has no
                    real value.
                  </p>
                  <div>
                    <button type="button" className="btn btn-secondary" onClick={onConnect}>
                      Connect wallet
                    </button>
                  </div>
                </>
              )}
              {fieldError("wallet")}
            </div>
          )}

          <div className="field full">
            <p className="hint">
              There is no limit on how many can join before the challenge
              starts. Charity money always goes to the Forfeit charity pool, one
              public wallet that anyone can track. It is shown in the footer
              of this site. Nobody creating or joining a challenge can change
              where it goes. Proof is shared with everyone in the challenge group
              and group, and delete 24 hours after the challenge ends.
            </p>
          </div>
        </div>

        {stage && (
          <p className="notice" role="status" aria-live="polite">
            {STAGE_COPY[stage] ?? "Working..."}
          </p>
        )}
        {liveError && (
          <p className="field-error wallet-error" role="alert">
            {liveError}
          </p>
        )}
        {created && (
          <div className="success" role="status">
            <p>
              Live challenge #{created.id} created on Stellar testnet.
              Transaction:{" "}
              <a
                className="hash"
                href={explorerTx(created.hash)}
                target="_blank"
                rel="noopener noreferrer"
              >
                {created.hash.slice(0, 10)}...{created.hash.slice(-6)} on explorer
              </a>
            </p>
            <p>
              Invite link: <span className="hash">{inviteUrl}</span>{" "}
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(inviteUrl);
                    setCopied(true);
                  } catch {
                    setCopied(false);
                  }
                }}
              >
                {copied ? "Copied" : "Copy invite link"}
              </button>
            </p>
          </div>
        )}

        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy
              ? "Creating on testnet..."
              : live
                ? "Create live challenge on testnet"
                : "Create demo challenge"}
          </button>
          <span className="hint">
            {live ? (
              <>
                This is Stellar testnet, so the XLM has no real value. Your
                wallet shows the exact transaction before you sign. Next,
                you get the invite link to share before it starts.
              </>
            ) : (
              <>
                This is a demo, so no real money moves.{" "}
                {(() => {
                  const st = xlmToStroops(stake);
                  return st !== null && st > 0n
                    ? `If 4 friends join, the pot is ${formatXlmExact(st * 4n)} XLM. `
                    : "";
                })()}
                Next, you will see your challenge page, ready to join and check in.
              </>
            )}
          </span>
        </div>
      </form>
    </>
  );
}
