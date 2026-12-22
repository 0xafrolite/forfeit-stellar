"use client";

// Live testnet challenge page. State is read from the contract on
// Stellar testnet, never from browser storage. Actions are enabled
// by role and timing, every action is simulated before the wallet is
// asked to sign, and every success shows its real transaction hash.

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Avatar, ShareButton } from "./ui";
import {
  formatFileSize,
  formatXlmApprox,
  formatXlmExact,
  sha256Hex,
  sha256HexBytes,
} from "../lib/forfeit";
import {
  cancelLive,
  confirmLiveCheckin,
  explorerAccount,
  explorerContract,
  explorerTx,
  fetchBalanceStroops,
  fetchCheckin,
  fetchContractAsset,
  fetchLiveChallenge,
  fetchParticipants,
  fundWithFriendbot,
  joinLive,
  leaveLive,
  LiveError,
  markFailedLive,
  rejectLiveCheckin,
  settleLive,
  submitLiveCheckin,
  XLM_SAC,
  type LiveChallenge as LiveChallengeData,
  type LiveCheckin,
  type LiveParticipant,
} from "../lib/live";
import { connectWallet, shortAddress, useWallet, WalletError } from "../lib/wallet";
import { checkProofFile, cleanText, safeFileName } from "../lib/validate";
import { formatExact } from "../lib/time";

type Stage = "" | "simulating" | "signing" | "submitting" | "confirming";

const STAGE_COPY: Record<Exclude<Stage, "">, string> = {
  simulating: "Checking with the network first...",
  signing: "Approve in your wallet. Check what it shows before you sign.",
  submitting: "Sending to Stellar testnet...",
  confirming: "Waiting for the network to confirm...",
};

interface TxNote {
  label: string;
  hash: string;
}

function periodLabel(challenge: LiveChallengeData): string {
  if (challenge.periodSecs === 86400) return "day";
  if (challenge.periodSecs % 3600 === 0) return `${challenge.periodSecs / 3600} hour period`;
  if (challenge.periodSecs % 60 === 0) return `${challenge.periodSecs / 60} minute period`;
  return `${challenge.periodSecs} second period`;
}

export default function LiveChallenge({ idText }: { idText: string }) {
  const wallet = useWallet();
  const id = useMemo(() => {
    if (!/^\d{1,19}$/.test(idText)) return null;
    try {
      const value = BigInt(idText);
      return value > 0n ? value : null;
    } catch {
      return null;
    }
  }, [idText]);

  const [challenge, setChallenge] = useState<LiveChallengeData | null>(null);
  const [participants, setParticipants] = useState<LiveParticipant[]>([]);
  const [checkins, setCheckins] = useState<Record<string, LiveCheckin | null>>({});
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [stage, setStage] = useState<Stage>("");
  const [busyAction, setBusyAction] = useState("");
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [txNotes, setTxNotes] = useState<TxNote[]>([]);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [funding, setFunding] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [createdHash, setCreatedHash] = useState("");
  const [contractAsset, setContractAsset] = useState<string | null>(null);

  const [proofText, setProofText] = useState("");
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState("");
  const [proofError, setProofError] = useState("");
  const previewRef = useRef("");

  useEffect(() => {
    const timer = window.setInterval(
      () => setNowSec(Math.floor(Date.now() / 1000)),
      15000,
    );
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    return () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    };
  }, []);

  const refresh = useCallback(async () => {
    if (id === null) {
      setLoading(false);
      setLoadError("That challenge number does not look right. Live challenges are numbered, like /live/1.");
      return;
    }
    try {
      const [data, people, asset] = await Promise.all([
        fetchLiveChallenge(id),
        fetchParticipants(id),
        fetchContractAsset(),
      ]);
      setContractAsset(asset);
      setChallenge(data);
      setParticipants(people);
      setLoadError("");
      // Load check-in state for every player and period so the grid
      // and the referee panel show real contract state.
      const entries: Record<string, LiveCheckin | null> = {};
      // Only periods that have started can hold a check-in. Fetching
      // every future period for every player would hammer the RPC
      // (50 players x 366 periods) for guaranteed empty answers.
      const now = Math.floor(Date.now() / 1000);
      const elapsed =
        now < data.startTime
          ? 0
          : Math.min(
              data.numPeriods,
              Math.floor((now - data.startTime) / data.periodSecs) + 1,
            );
      const jobs = people.flatMap((p) =>
        Array.from({ length: elapsed }, (_, period) => ({ p, period })),
      );
      let cursor = 0;
      const worker = async () => {
        while (cursor < jobs.length) {
          const job = jobs[cursor++];
          try {
            entries[`${job.p.address}:${job.period}`] = await fetchCheckin(
              id,
              job.p.address,
              job.period,
            );
          } catch {
            entries[`${job.p.address}:${job.period}`] = null;
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(8, jobs.length) }, () => worker()),
      );
      setCheckins(entries);
    } catch (err) {
      setLoadError(
        err instanceof LiveError
          ? err.message
          : "We could not read this challenge from Stellar testnet. Check your connection and try again.",
      );
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Arriving from the create page: ?created=<tx hash>. Only a plain
  // 64 character hex hash is ever shown or linked.
  useEffect(() => {
    const hash = new URLSearchParams(window.location.search).get("created") ?? "";
    if (/^[0-9a-f]{64}$/.test(hash)) setCreatedHash(hash);
  }, []);

  useEffect(() => {
    if (!wallet) {
      setBalance(null);
      return;
    }
    let cancelled = false;
    fetchBalanceStroops(wallet.address).then((value) => {
      if (!cancelled) setBalance(value);
    });
    return () => {
      cancelled = true;
    };
  }, [wallet, txNotes]);

  async function runAction(
    label: string,
    action: (hooks: {
      onStage: (s: Stage) => void;
      onQuote: (fee: bigint) => void;
    }) => Promise<{ hash: string }>,
    successCopy: string,
  ) {
    setBusyAction(label);
    setActionError("");
    setMessage("");
    try {
      const result = await action({
        onStage: (s) => setStage(s),
        onQuote: () => undefined,
      });
      setTxNotes((prev) => [{ label, hash: result.hash }, ...prev]);
      setMessage(successCopy);
      await refresh();
    } catch (err) {
      setActionError(
        err instanceof LiveError || err instanceof WalletError
          ? err.message
          : "Something went wrong. Nothing was sent. Try again.",
      );
    } finally {
      setStage("");
      setBusyAction("");
    }
  }

  async function onConnect() {
    if (connecting) return;
    setConnecting(true);
    setActionError("");
    try {
      await connectWallet();
    } catch (err) {
      setActionError(
        err instanceof WalletError ? err.message : "Connection failed. Try again.",
      );
    } finally {
      setConnecting(false);
    }
  }

  async function onFund() {
    if (!wallet) return;
    setFunding(true);
    setActionError("");
    try {
      await fundWithFriendbot(wallet.address);
      setMessage("Free testnet XLM sent to your wallet. It has no real value.");
      setBalance(await fetchBalanceStroops(wallet.address));
    } catch (err) {
      setActionError(
        err instanceof LiveError ? err.message : "Friendbot could not fund this wallet.",
      );
    } finally {
      setFunding(false);
    }
  }

  async function onProofFile(file: File | null) {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = "";
    setProofPreview("");
    if (!file) {
      setProofFile(null);
      return;
    }
    const check = await checkProofFile(file);
    if (!check.ok) {
      setProofFile(null);
      setProofError(check.error ?? "Pick a photo.");
      return;
    }
    setProofError("");
    setProofFile(file);
    const url = URL.createObjectURL(file);
    previewRef.current = url;
    setProofPreview(url);
  }

  if (loading) {
    return (
      <div className="skeleton-card u-mt-8" role="status" aria-label="Loading live challenge">
        <div className="skeleton skeleton-line short" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line" />
      </div>
    );
  }

  if (!challenge || id === null) {
    return (
      <section className="hero">
        <p className="eyebrow">Live on Stellar testnet</p>
        <h1>Challenge not found</h1>
        <p className="lede">{loadError || "That challenge does not exist on testnet."}</p>
        <div className="hero-ctas">
          <Link href="/create?mode=live" className="btn btn-primary">
            Create a live challenge
          </Link>
          <Link href="/challenges" className="btn btn-ghost">
            See all challenges
          </Link>
        </div>
      </section>
    );
  }

  const c = challenge;
  const me = wallet?.address ?? "";
  const isCreator = me !== "" && me === c.creator;
  const isReferee = me !== "" && me === c.referee;
  const myEntry = participants.find((p) => p.address === me);
  const started = nowSec >= c.startTime;
  const ended = nowSec >= c.endTime;
  const currentPeriod = started && !ended
    ? Math.min(c.numPeriods - 1, Math.floor((nowSec - c.startTime) / c.periodSecs))
    : -1;
  const myCheckinNow =
    currentPeriod >= 0 && me ? checkins[`${me}:${currentPeriod}`] : null;
  const canJoin =
    c.status === "open" && !started && !myEntry && !isReferee &&
    participants.length < c.maxParticipants;
  const canCheckin =
    c.status === "open" && started && !ended && !!myEntry && !myEntry.failed &&
    (!myCheckinNow || myCheckinNow.status === "rejected");
  const pending = participants.flatMap((p) =>
    Array.from({ length: c.numPeriods }, (_, period) => ({
      participant: p,
      period,
      checkin: checkins[`${p.address}:${period}`],
    })).filter((row) => row.checkin?.status === "pending"),
  );
  const finishers = participants.filter(
    (p) => !p.failed && p.confirmedCheckins >= c.requiredCheckins,
  );
  const lowBalance =
    wallet !== null && balance !== null && balance < c.stakeStroops + 10_000_000n;
  const busy = busyAction !== "";

  const statusCopy =
    c.status === "settled"
      ? "Ended, winners paid"
      : c.status === "cancelled"
        ? "Cancelled, everyone refunded"
        : !started
          ? "Joining open"
          : ended
            ? "Ended, ready to pay out"
            : `Live, ${periodLabel(c)} ${currentPeriod + 1} of ${c.numPeriods}`;

  return (
    <>
      <section className="challenge-head">
        <span className="pill pill-live">
          Live on Stellar testnet · test money only ·{" "}
          {c.mode === "split" ? "Winners split the pot" : "Losers pay charity"}
        </span>
        <h1>{c.title}</h1>
        <p className="goal">
          Challenge #{id.toString()} on the public testnet contract.{" "}
          <a href={explorerContract} target="_blank" rel="noopener noreferrer">
            See the contract
          </a>
          . Everyone puts in {formatXlmExact(c.stakeStroops)} testnet XLM.
          Check in {c.requiredCheckins} of {c.numPeriods}{" "}
          {c.periodSecs === 86400 ? "days" : "periods"} to finish.
        </p>
        <p className="card-timing challenge-timing">
          <strong>{statusCopy}</strong>
          <span>
            {" "}· starts {formatExact(new Date(c.startTime * 1000))} · ends{" "}
            {formatExact(new Date(c.endTime * 1000))}
            {!started && c.status === "open"
              ? " · joining closes when it starts"
              : " · joining is closed"}
          </span>
        </p>
        <div className="challenge-actions">
          <ShareButton
            title={`Forfeit live challenge #${id.toString()}: ${c.title}`}
            text={`Join my Forfeit challenge on Stellar testnet. Put in ${formatXlmExact(c.stakeStroops)} testnet XLM before it starts:`}
            label="Copy invite link"
          />
          <button type="button" className="btn btn-ghost btn-small" onClick={() => void refresh()}>
            Refresh from network
          </button>
        </div>

        <div className="referee-banner" role="note">
          <strong>
            Referee:{" "}
            <a href={explorerAccount(c.referee)} target="_blank" rel="noopener noreferrer">
              {shortAddress(c.referee)}
            </a>
            {isReferee ? " (that is you)" : ""}
          </strong>
          <p>
            Chosen by the creator,{" "}
            <a href={explorerAccount(c.creator)} target="_blank" rel="noopener noreferrer">
              {shortAddress(c.creator)}
            </a>
            {isCreator ? " (that is you)" : ""}, and shown to everyone before
            they join. The referee is this wallet address, not a name. Only
            this wallet can confirm or reject proof, and the contract checks
            the signature on every decision.{" "}
            {isReferee
              ? "That wallet is connected now, so the referee controls below are yours."
              : `Connect wallet ${shortAddress(c.referee)} to judge proof. Other wallets never see the referee controls.`}{" "}
            The referee can never touch the money. Charity money always goes
            to the Forfeit charity pool in the footer.
          </p>
          <p>
            <ShareButton
              title={`You are the referee: ${c.title}`}
              text={`You are the referee for "${c.title}" on Forfeit (Stellar testnet). Open this link, connect wallet ${shortAddress(c.referee)}, and the referee controls will appear so you can confirm or reject proof:`}
              label="Copy referee invite"
              url={typeof window !== "undefined" ? `${window.location.origin}/live/${id.toString()}` : undefined}
            />
          </p>
        </div>

        <div className="stats-grid">
          <div className="stat-card">
            <div className="stat-label">Total pot</div>
            <div className="stat-value" title={`${formatXlmExact(c.potStroops)} XLM exactly`}>
              {formatXlmApprox(c.potStroops)} <span className="unit">XLM</span>
            </div>
            <div className="stat-sub">
              from {participants.length} of {c.maxParticipants} players
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Each person puts in</div>
            <div className="stat-value">
              {formatXlmExact(c.stakeStroops)} <span className="unit">XLM</span>
            </div>
            <div className="stat-sub">testnet XLM, no real value</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Progress</div>
            <div className="stat-value">
              {c.status !== "open"
                ? statusCopy.split(",")[0]
                : !started
                  ? "Not started"
                  : ended
                    ? "Ended"
                    : `${currentPeriod + 1} / ${c.numPeriods}`}
            </div>
            <div className="stat-sub">{statusCopy}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">To finish</div>
            <div className="stat-value">{c.requiredCheckins} check-ins</div>
            <div className="stat-sub">
              {c.mode === "split" ? "Winners split the pot" : "Losers pay the charity pool"}
            </div>
          </div>
        </div>

        {createdHash && (
          <p className="success" role="status">
            Challenge created on Stellar testnet. This link is your invite
            link, share it before the challenge starts. Creation
            transaction:{" "}
            <a
              className="hash"
              href={explorerTx(createdHash)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {createdHash.slice(0, 10)}...{createdHash.slice(-6)} on explorer
            </a>
          </p>
        )}
        {message && (
          <p className="success" role="status" aria-live="polite">{message}</p>
        )}
        {actionError && (
          <p className="field-error wallet-error" role="alert">{actionError}</p>
        )}
        {stage && (
          <p className="notice" role="status" aria-live="polite">{STAGE_COPY[stage]}</p>
        )}
        {txNotes.length > 0 && (
          <ul className="tx-notes" aria-label="Your transactions">
            {txNotes.map((note) => (
              <li key={note.hash}>
                {note.label}:{" "}
                <a
                  className="hash"
                  href={explorerTx(note.hash)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {note.hash.slice(0, 10)}...{note.hash.slice(-6)} on explorer
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      {contractAsset !== null && contractAsset !== XLM_SAC && (
        <p className="notice" role="alert">
          Warning: this contract stakes a different asset than testnet XLM
          ({contractAsset.slice(0, 6)}...{contractAsset.slice(-6)}). Do not
          join until this is checked. Nothing here can move real money, it
          is testnet only.
        </p>
      )}

      <section className="panel" aria-labelledby="live-wallet-heading">
        <h2 id="live-wallet-heading">Your wallet</h2>
        {!wallet ? (
          <>
            <p className="panel-lede">
              Connect a Stellar wallet to join, check in or referee. This is
              Stellar testnet, so the money has no real value. On a phone,
              use the Connect wallet button at the top for wallet app
              options.
            </p>
            <button type="button" className="btn btn-primary" onClick={onConnect}>
              Connect wallet
            </button>
          </>
        ) : (
          <>
            <p className="panel-lede">
              Connected with {wallet.walletName}:{" "}
              <a href={explorerAccount(wallet.address)} target="_blank" rel="noopener noreferrer">
                {shortAddress(wallet.address)}
              </a>
              {balance !== null
                ? ` · balance ${formatXlmExact(balance)} testnet XLM`
                : " · balance unknown, this account may not be funded yet"}
              {isCreator ? " · you created this challenge" : ""}
              {isReferee ? " · you are the referee" : ""}
              {myEntry ? " · you are in this challenge" : ""}
            </p>
            {(lowBalance || balance === null) && (
              <div className="friendbot-row">
                <p className="hint">
                  Need testnet XLM? Friendbot gives it free. It is test
                  money with no real value.
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  disabled={funding}
                  onClick={onFund}
                >
                  {funding ? "Asking Friendbot..." : "Get free testnet XLM"}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="panel streak-panel" aria-labelledby="live-players-heading">
        <h2 id="live-players-heading">Players and check-ins</h2>
        <p className="panel-lede">
          Read live from the contract. Each box is one{" "}
          {c.periodSecs === 86400 ? "day" : "period"}.
        </p>
        {participants.length === 0 ? (
          <p className="notice">Nobody has joined yet. Join below to start the pot.</p>
        ) : (
          <div className="grid-wrap">
            <table className="streak">
              <caption className="stat-label table-caption">Players by period</caption>
              <thead>
                <tr>
                  <th scope="col" className="participant-col">Player</th>
                  {Array.from({ length: c.numPeriods }, (_, i) => (
                    <th key={i} scope="col" className={i === currentPeriod ? "today-col" : undefined}>
                      {c.periodSecs === 86400 ? `D${i + 1}` : `P${i + 1}`}
                    </th>
                  ))}
                  <th scope="col" className="done-col">Done</th>
                </tr>
              </thead>
              <tbody>
                {participants.map((p) => (
                  <tr key={p.address}>
                    <td className="participant-col">
                      <span className="participant-id">
                        <Avatar name={p.address.slice(1, 3)} size="xs" dimmed={p.failed} />
                        <span className="participant-text">
                          <a
                            className="participant-name"
                            href={explorerAccount(p.address)}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {shortAddress(p.address)}
                            {p.address === me ? " (you)" : ""}
                          </a>
                          <span className="participant-sub">
                            <span className={`status-text${p.failed ? " status-failed" : ""}`}>
                              {p.failed
                                ? "failed"
                                : p.confirmedCheckins >= c.requiredCheckins
                                  ? "finished"
                                  : "active"}
                            </span>
                          </span>
                        </span>
                      </span>
                    </td>
                    {Array.from({ length: c.numPeriods }, (_, period) => {
                      const ci = checkins[`${p.address}:${period}`];
                      const cell = ci
                        ? ci.status
                        : period < currentPeriod || ended
                          ? "missed"
                          : period === currentPeriod
                            ? "none"
                            : "upcoming";
                      const symbol =
                        cell === "confirmed" ? "✓" : cell === "pending" ? "?" :
                        cell === "rejected" || cell === "missed" ? "✕" :
                        cell === "none" ? "-" : "·";
                      return (
                        <td key={period}>
                          <span
                            className={`cell cell-${cell}`}
                            role="img"
                            aria-label={`${shortAddress(p.address)}, period ${period + 1}: ${cell}`}
                            title={`Period ${period + 1}: ${cell}${ci?.proofHashHex ? `, proof hash ${ci.proofHashHex.slice(0, 12)}...` : ""}`}
                          >
                            {symbol}
                          </span>
                        </td>
                      );
                    })}
                    <td className="done-col">
                      <strong>{p.confirmedCheckins}/{c.requiredCheckins}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="legend" aria-label="Legend">
          <span><span className="cell cell-confirmed">✓</span>Approved</span>
          <span><span className="cell cell-pending">?</span>Waiting</span>
          <span><span className="cell cell-rejected">✕</span>Rejected</span>
          <span><span className="cell cell-missed">✕</span>Missed</span>
          <span><span className="cell cell-none">-</span>No check-in</span>
          <span><span className="cell cell-upcoming">·</span>Upcoming</span>
        </div>
      </section>

      {c.status === "open" && !started && (
        <section className="panel" aria-labelledby="live-join-heading">
          <h2 id="live-join-heading">Join this challenge</h2>
          <p className="panel-lede">
            Put in {formatXlmExact(c.stakeStroops)} testnet XLM to join. Your
            wallet will show the exact transaction before you sign. The money
            is held by the contract until the challenge ends. Joining closes
            when the challenge starts, {formatExact(new Date(c.startTime * 1000))}.
            The referee cannot join.
          </p>
          {myEntry ? (
            <>
              <p className="notice">You are in. Check-ins open when the challenge starts.</p>
              <div className="sim-controls">
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() =>
                    void runAction(
                      "Left challenge",
                      (hooks) => leaveLive(id, wallet!.address, hooks),
                      "You left and your stake was refunded in full. You can join again before it starts.",
                    )
                  }
                >
                  {busyAction === "Left challenge"
                    ? "Leaving..."
                    : "Leave and get my stake back"}
                </button>
                <span className="hint">Only before it starts. Full refund.</span>
              </div>
            </>
          ) : isReferee ? (
            <p className="notice">You are the referee, so you cannot join this challenge.</p>
          ) : participants.length >= c.maxParticipants ? (
            <p className="notice">This challenge is full.</p>
          ) : !wallet ? (
            <button type="button" className="btn btn-primary" onClick={onConnect}>
              Connect wallet to join
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !canJoin}
              onClick={() =>
                void runAction(
                  "Joined challenge",
                  (hooks) => joinLive(id, wallet.address, hooks),
                  `You are in. ${formatXlmExact(c.stakeStroops)} testnet XLM is locked in the pot.`,
                )
              }
            >
              {busyAction === "Joined challenge"
                ? "Joining..."
                : `Join with ${formatXlmExact(c.stakeStroops)} testnet XLM`}
            </button>
          )}
          {isCreator && (
            <div className="sim-controls">
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    "Cancelled challenge",
                    (hooks) => cancelLive(id, wallet!.address, hooks),
                    "Challenge cancelled. Everyone who joined was refunded in full.",
                  )
                }
              >
                Cancel challenge and refund everyone
              </button>
              <span className="hint">Creator only, before it starts.</span>
            </div>
          )}
        </section>
      )}

      {c.status === "open" && started && !ended && (
        <section className="panel" aria-labelledby="live-checkin-heading">
          <h2 id="live-checkin-heading">
            Check in: {c.periodSecs === 86400 ? "day" : "period"} {currentPeriod + 1}
          </h2>
          <p className="panel-lede">
            Post proof that you did it. Only a fingerprint of your proof (its
            SHA-256 hash) goes on the network, so it cannot be swapped later.
            The photo itself stays in this browser session. In the full
            product, proof files are only shared with your referee and group
            and delete 24 hours after the challenge ends.
          </p>
          {!wallet ? (
            <button type="button" className="btn btn-primary" onClick={onConnect}>
              Connect wallet to check in
            </button>
          ) : !myEntry ? (
            <p className="notice">
              Joining closed when this challenge started, and this wallet is
              not in it. You can still follow along.
            </p>
          ) : myEntry.failed ? (
            <p className="notice">You have been marked failed, so check-ins are closed for you.</p>
          ) : myCheckinNow && myCheckinNow.status === "pending" ? (
            <p className="notice">Proof sent for this period. Now the referee decides.</p>
          ) : myCheckinNow && myCheckinNow.status === "confirmed" ? (
            <p className="notice">Approved for this period. See you next period.</p>
          ) : (
            <form
              className="inline-form"
              noValidate
              onSubmit={(ev) => {
                ev.preventDefault();
                void (async () => {
                  const text = cleanText(proofText, 500);
                  if (!proofFile && text.length < 3) {
                    setProofError("Upload a proof photo, or describe your proof in a few words.");
                    return;
                  }
                  setProofError("");
                  const hash = proofFile
                    ? await sha256HexBytes(await proofFile.arrayBuffer())
                    : await sha256Hex(`${id.toString()}|${me}|period-${currentPeriod}|${text}`);
                  await runAction(
                    "Check-in submitted",
                    (hooks) => submitLiveCheckin(id, me, hash, hooks),
                    "Proof sent. Now the referee decides.",
                  );
                  setProofText("");
                  await onProofFile(null);
                })();
              }}
            >
              {myCheckinNow?.status === "rejected" && (
                <p className="notice proof-retention">
                  The referee rejected your last proof for this period. You can
                  send new proof now.
                </p>
              )}
              <div className="field">
                <label htmlFor="live-proof-photo">
                  Proof photo <span className="hint">- up to 20MB, JPG, PNG, WebP, GIF, HEIC or AVIF</span>
                </label>
                <label className="upload-box" htmlFor="live-proof-photo">
                  <span className="upload-icon" aria-hidden="true">📷</span>
                  <span>{proofFile ? "Tap to replace the photo" : "Tap to upload a photo"}</span>
                </label>
                <input
                  id="live-proof-photo"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif"
                  capture="environment"
                  className="visually-hidden"
                  onChange={(e) => void onProofFile(e.target.files?.[0] ?? null)}
                  aria-describedby="live-proof-retention"
                />
                {proofFile && proofPreview && (
                  <div className="proof-preview">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={proofPreview} alt="Your proof photo preview" className="proof-thumb" />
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
                <label htmlFor="live-proof-text">
                  Short description <span className="hint">(optional with a photo)</span>
                </label>
                <input
                  id="live-proof-text"
                  value={proofText}
                  maxLength={500}
                  onChange={(e) => setProofText(e.target.value)}
                  placeholder="e.g. 50 push ups done at 7:12am"
                  aria-invalid={!!proofError}
                  aria-describedby={proofError ? "err-live-proof" : undefined}
                />
                {proofError && (
                  <p className="field-error" id="err-live-proof" role="alert">{proofError}</p>
                )}
              </div>
              <p className="hint proof-retention" id="live-proof-retention">
                Your proof is only shared with your referee and group. It
                deletes 24 hours after the challenge ends.
              </p>
              <button type="submit" className="btn btn-primary" disabled={busy || !canCheckin}>
                {busyAction === "Check-in submitted" ? "Sending proof..." : "Send proof"}
              </button>
            </form>
          )}
        </section>
      )}

      <section className="panel" aria-labelledby="live-referee-heading">
        <h2 id="live-referee-heading">Referee</h2>
        <p className="panel-lede">
          {isReferee
            ? "You are the referee. Your connected wallet matches the referee address set at creation. Approve or reject the proof below. Your wallet signs each decision."
            : `Referee: ${shortAddress(c.referee)}. Connect that wallet to judge proof. Your current wallet does not get referee controls, and the contract would reject a decision signed by any other wallet.`}
        </p>
        {pending.length === 0 ? (
          <p className="notice">No proof waiting. The referee can relax for now.</p>
        ) : (
          pending.map((row) => (
            <div key={`${row.participant.address}:${row.period}`} className="pending-item">
              <div>
                <strong className="pending-who">
                  <Avatar name={row.participant.address.slice(1, 3)} size="sm" />
                  {shortAddress(row.participant.address)} ·{" "}
                  {c.periodSecs === 86400 ? "Day" : "Period"} {row.period + 1}
                </strong>
                <p className="proof hash">
                  Proof fingerprint: {row.checkin?.proofHashHex.slice(0, 24)}...
                </p>
                <p className="proof">
                  Ask the player to show you the photo or link that matches
                  this fingerprint before you decide.
                </p>
              </div>
              {!isReferee && (
                <span className="pill">Waiting for referee</span>
              )}
              {isReferee && wallet && (
                <div className="pending-actions">
                  <button
                    type="button"
                    className="btn btn-confirm btn-small"
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        "Proof approved",
                        (hooks) =>
                          confirmLiveCheckin(id, wallet.address, row.participant.address, row.period, hooks),
                        `Approved ${shortAddress(row.participant.address)} for period ${row.period + 1}.`,
                      )
                    }
                  >
                    Approve ✓
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-small"
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        "Proof rejected",
                        (hooks) =>
                          rejectLiveCheckin(id, wallet.address, row.participant.address, row.period, hooks),
                        `Rejected ${shortAddress(row.participant.address)} for period ${row.period + 1}. They can resubmit in the same period.`,
                      )
                    }
                  >
                    Reject ✕
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </section>

      <section className="panel" aria-labelledby="live-settle-heading">
        <h2 id="live-settle-heading">Payouts</h2>
        <p className="panel-lede">
          {c.mode === "split"
            ? "Winners share the whole pot equally, including money from people who failed. Any small leftover goes to the charity pool."
            : "Winners get their money back. Money from people who failed goes to the Forfeit charity pool."}{" "}
          If nobody finishes, the whole pot goes to the Forfeit charity pool.
          Payouts run on the contract, so nobody can forget or refuse to pay.
        </p>
        {participants.length === 0 ? (
          <p className="notice">Nobody has put money in yet, so there is no pot.</p>
        ) : (
          <div className="grid-wrap">
            <table className="payouts">
              <caption className="stat-label table-caption">Who is on track</caption>
              <thead>
                <tr>
                  <th scope="col">Who</th>
                  <th scope="col">Check-ins</th>
                  <th scope="col" className="amount">Status</th>
                </tr>
              </thead>
              <tbody>
                {participants.map((p) => {
                  // Mirror the contract: pending proof counts as
                  // possibly confirmable, so a slow referee can never
                  // cause an unfair failure marking.
                  const remainingPeriods = ended
                    ? 0
                    : Math.max(0, c.numPeriods - Math.max(currentPeriod, 0));
                  const reachable =
                    p.confirmedCheckins + p.pendingCheckins + remainingPeriods;
                  const canMarkFailed =
                    c.status === "open" && wallet && !p.failed &&
                    started &&
                    p.confirmedCheckins + p.pendingCheckins < c.requiredCheckins &&
                    reachable < c.requiredCheckins;
                  return (
                    <tr key={p.address}>
                      <td>
                        <strong>{shortAddress(p.address)}</strong>
                        {p.address === me ? " (you)" : ""}
                      </td>
                      <td>{p.confirmedCheckins} of {c.requiredCheckins} needed</td>
                      <td className="amount">
                        {p.failed
                          ? "Failed"
                          : p.confirmedCheckins >= c.requiredCheckins
                            ? "Finished"
                            : "Still in"}
                        {canMarkFailed ? (
                          <>
                            {" "}
                            <button
                              type="button"
                              className="btn btn-danger btn-small"
                              disabled={busy}
                              onClick={() =>
                                void runAction(
                                  "Player marked failed",
                                  (hooks) => markFailedLive(id, wallet.address, p.address, hooks),
                                  `${shortAddress(p.address)} marked failed. Their stake stays in the pot.`,
                                )
                              }
                            >
                              Mark failed
                            </button>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
                <tr className="total">
                  <td colSpan={2}>Total pot</td>
                  <td className="amount">
                    {formatXlmApprox(c.potStroops)} XLM
                    <span className="exact">{formatXlmExact(c.potStroops)} XLM</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {c.status === "open" && ended && c.pendingCheckins > 0 && (
          <p className="notice" role="status">
            Payouts are waiting on the referee. {c.pendingCheckins} proof
            {c.pendingCheckins === 1 ? " is" : "s are"} still unreviewed, so
            payouts unlock as soon as the referee approves or rejects{" "}
            {c.pendingCheckins === 1 ? "it" : "them"}, or on{" "}
            {formatExact(new Date((c.endTime + 3 * 86400) * 1000))} at the
            latest (3 days after the end), whichever comes first. This
            stops anyone paying out early and turning on-time proof into a
            failure.
          </p>
        )}
        {c.status === "settled" && (
          <p className="success" role="status">
            Winners paid by the contract. {finishers.length} finisher
            {finishers.length === 1 ? "" : "s"} shared the outcome above.
            Check the contract on the explorer for every payment.
          </p>
        )}
        {c.status === "cancelled" && (
          <p className="notice" role="status">
            This challenge was cancelled before it started. Everyone who
            joined was refunded in full.
          </p>
        )}
        {c.status === "open" && ended && (
          <div className="sim-controls">
            {wallet ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    "Winners paid",
                    (hooks) => settleLive(id, wallet.address, hooks),
                    "Paid out. Winners and the charity pool received what the rules say.",
                  )
                }
              >
                {busyAction === "Winners paid" ? "Paying out..." : "Pay out now"}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={onConnect}>
                Connect wallet to pay out
              </button>
            )}
            <span className="hint">
              Anyone can trigger payouts after the end. The contract decides
              who gets what.
              {c.pendingCheckins > 0
                ? ` ${c.pendingCheckins} proof still waiting for the referee, so payouts wait until the referee reviews it, or up to 3 days after the end.`
                : ""}
            </span>
          </div>
        )}
        {c.status === "open" && !ended && (
          <p className="hint u-mt-4">
            Payouts unlock after {formatExact(new Date(c.endTime * 1000))}.
            Players who can no longer reach {c.requiredCheckins} check-ins
            can be marked failed by anyone.
            {c.pendingCheckins > 0
              ? ` ${c.pendingCheckins} proof is waiting for the referee. If it is still unreviewed at the end, payouts wait for the referee, up to 3 extra days.`
              : ""}
          </p>
        )}
      </section>
    </>
  );
}
