"use client";

// Live testnet challenge page. State is read from the contract on
// Stellar testnet, never from browser storage. Actions are enabled
// by role and timing, every action is simulated before the wallet is
// asked to sign, and every success shows its real transaction hash.

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Avatar, ShareButton } from "./ui";
import {
  ListControls,
  PAGE_SIZE,
  matchesQuery,
  pageCountFor,
  usePagedList,
} from "./Pagination";
import {
  formatFileSize,
  formatXlmApprox,
  formatXlmExact,
  sha256Hex,
  sha256HexBytes,
} from "../lib/forfeit";
import {
  cancelLive,
  claimLive,
  confirmLiveCheckin,
  disputeLiveCheckin,
  explorerAccount,
  explorerContract,
  explorerTx,
  fetchBalanceStroops,
  fetchCheckin,
  fetchClaimable,
  fetchContractAsset,
  fetchArchivedChallenge,
  fetchLiveChallenge,
  fetchParticipant,
  fetchParticipantsPage,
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
import {
  checkProofFile,
  isVideoKind,
  cleanText,
  isValidStellarAddress,
  safeFileName,
} from "../lib/validate";
import { formatExact } from "../lib/time";
import {
  ensureProofToken,
  fetchDailyCode,
  fetchProofImageUrl,
  fetchProofMeta,
  fetchProofSettings,
  hasCachedProofToken,
  flagProof,
  normalizeProofPhoto,
  resolveProofFlags,
  uploadProofPhoto,
  type FlagReasonClient,
  type ProofMetaClient,
  type ProofSettingsClient,
} from "../lib/proofClient";
import {
  creatorSharePassword,
  fetchIsPrivate,
  verifyPrivatePassword,
} from "../lib/privateClient";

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

interface QueueRow {
  participant: LiveParticipant;
  period: number;
  checkin: LiveCheckin;
}

/** Periods that have started, so can hold a check-in. */
function elapsedPeriods(challenge: LiveChallengeData, nowSec: number): number {
  if (nowSec < challenge.startTime) return 0;
  return Math.min(
    challenge.numPeriods,
    Math.floor((nowSec - challenge.startTime) / challenge.periodSecs) + 1,
  );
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
  // A challenge from the previous contract version, read-only.
  const [archived, setArchived] = useState<LiveChallengeData | null>(null);
  // Only one page of participants is ever held for the list: there
  // is no participant cap, so the full list is never fetched or
  // rendered at once. The connected wallet and address search use
  // direct single-participant lookups instead.
  const [participants, setParticipants] = useState<LiveParticipant[]>([]);
  const [participantPage, setParticipantPage] = useState(1);
  const [participantQuery, setParticipantQuery] = useState("");
  const [searchHit, setSearchHit] = useState<LiveParticipant | null>(null);
  const [searchLooking, setSearchLooking] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [myEntry, setMyEntry] = useState<LiveParticipant | null>(null);
  const [claimableStroops, setClaimableStroops] = useState<bigint | null>(null);
  const [queueRows, setQueueRows] = useState<QueueRow[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState("");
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
  // null means the private check has not answered yet (or failed).
  // Joining stays blocked until it answers, so the password gate
  // can never be skipped by a slow or failed check.
  const [isPrivate, setIsPrivate] = useState<boolean | null>(null);
  const [privateUnlocked, setPrivateUnlocked] = useState(false);
  const [joinPassword, setJoinPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);

  const [proofText, setProofText] = useState("");
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState("");
  const [proofError, setProofError] = useState("");
  const [proofMeta, setProofMeta] = useState<Record<string, ProofMetaClient>>({});
  const [proofImages, setProofImages] = useState<Record<string, string>>({});
  const [proofViewError, setProofViewError] = useState("");
  const [proofViewBusy, setProofViewBusy] = useState(false);
  const [proofLoadErrors, setProofLoadErrors] = useState<Record<string, string>>({});
  const [proofViewStarted, setProofViewStarted] = useState(false);
  const [proofKind, setProofKind] = useState("");
  const [dailyCode, setDailyCode] = useState("");
  const [codeBusy, setCodeBusy] = useState(false);
  const [proofSettings, setProofSettings] = useState<ProofSettingsClient | null>(null);
  const [flagReasons, setFlagReasons] = useState<Record<string, FlagReasonClient>>({});
  const [flagBusy, setFlagBusy] = useState("");
  const [lightbox, setLightbox] = useState<{ url: string; kind: string } | null>(null);
  const proofImagesRef = useRef<Record<string, string>>({});
  const autoProofTried = useRef(false);
  const previewRef = useRef("");
  const pageRef = useRef(1);
  const loadedPageRef = useRef(1);
  const queryRef = useRef("");
  const walletAddress = wallet?.address ?? "";

  // Referee queue rows are already collected; paging and search
  // over them is client-side, 10 at a time.
  const queueList = usePagedList(queueRows, (row) => [
    row.participant.address,
  ]);
  const feedRows = useMemo(
    () =>
      Object.values(proofMeta).sort(
        (a, b) => b.submittedAt - a.submittedAt || b.period - a.period,
      ),
    [proofMeta],
  );
  const feedList = usePagedList(feedRows, (row) => [
    row.participant,
    row.description,
    String(row.period + 1),
  ]);

  // Role and period derived from possibly-null challenge state.
  // These, and every hook below, must stay above the loading,
  // archived and not-found early returns: a hook that only runs
  // once data arrives changes the hook count between renders and
  // React throws, which is what crashed every live challenge page
  // into the error boundary after loading.
  const me = wallet?.address ?? "";
  const isCreator = me !== "" && challenge !== null && me === challenge.creator;
  const isReferee = me !== "" && challenge !== null && me === challenge.referee;
  const currentPeriod =
    challenge !== null &&
    challenge.periodSecs > 0 &&
    challenge.numPeriods > 0 &&
    nowSec >= challenge.startTime &&
    nowSec < challenge.endTime
      ? Math.min(
          challenge.numPeriods - 1,
          Math.floor((nowSec - challenge.startTime) / challenge.periodSecs),
        )
      : -1;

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

  useEffect(() => {
    if (id === null) return;
    let live = true;
    void fetchIsPrivate(id).then((value) => {
      if (live && value !== null) setIsPrivate(value);
    });
    return () => {
      live = false;
    };
  }, [id]);

  /**
   * Check-in state for a bounded set of people (one list page, the
   * queue, the connected wallet). Only periods that have started
   * can hold a check-in, and reads run 8 at a time.
   */
  const loadCheckins = useCallback(
    async (
      data: LiveChallengeData,
      people: LiveParticipant[],
    ): Promise<Record<string, LiveCheckin | null>> => {
      if (id === null) return {};
      const elapsed = elapsedPeriods(data, Math.floor(Date.now() / 1000));
      const unique = [...new Map(people.map((person) => [person.address, person])).values()];
      const jobs = unique.flatMap((person) =>
        Array.from({ length: elapsed }, (_, period) => ({ person, period })),
      );
      const entries: Record<string, LiveCheckin | null> = {};
      let cursor = 0;
      const worker = async () => {
        while (cursor < jobs.length) {
          const job = jobs[cursor++];
          try {
            entries[`${job.person.address}:${job.period}`] = await fetchCheckin(
              id,
              job.person.address,
              job.period,
            );
          } catch {
            entries[`${job.person.address}:${job.period}`] = null;
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(8, jobs.length) }, () => worker()),
      );
      return entries;
    },
    [id],
  );

  /**
   * Collect waiting proof for the referee queue. The contract has
   * no pending-proof list in the expected ABI, so this scans
   * participants in bounded pages of 25 and stops as soon as every
   * waiting proof the challenge reports has been found. Worst case
   * (waiting proof from the last players) is a full scan, but each
   * request stays bounded and only 10 rows render at a time. Only
   * players whose record says proof is waiting get check-in reads.
   */
  const loadQueue = useCallback(
    async (
      data: LiveChallengeData,
    ): Promise<{ rows: QueueRow[]; entries: Record<string, LiveCheckin | null> }> => {
      if (id === null || data.pendingCheckins === 0) {
        return { rows: [], entries: {} };
      }
      const rows: QueueRow[] = [];
      const entries: Record<string, LiveCheckin | null> = {};
      const scanPageSize = 25;
      for (
        let start = 0;
        start < data.participantCount && rows.length < data.pendingCheckins;
        start += scanPageSize
      ) {
        const people = await fetchParticipantsPage(id, start, scanPageSize);
        if (people.length === 0) break;
        const waiting = people.filter((person) => person.pendingCheckins > 0);
        if (waiting.length === 0) continue;
        const found = await loadCheckins(data, waiting);
        Object.assign(entries, found);
        for (const person of waiting) {
          for (let period = 0; period < data.numPeriods; period++) {
            const checkin = found[`${person.address}:${period}`];
            if (checkin?.status === "pending" || checkin?.status === "disputed") {
              rows.push({ participant: person, period, checkin });
            }
          }
        }
      }
      return { rows, entries };
    },
    [id, loadCheckins],
  );

  const refresh = useCallback(async () => {
    if (id === null) {
      setLoading(false);
      setLoadError("That challenge number does not look right. Live challenges are numbered, like /live/1.");
      return;
    }
    try {
      // Old invite links can ask for the previous contract explicitly
      // with ?contract=previous, because challenge numbers restart on
      // every contract version.
      const wantsArchived =
        typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("contract") ===
          "previous";
      if (wantsArchived) {
        const old = await fetchArchivedChallenge(id);
        if (old) {
          setArchived(old);
          setLoadError("");
          return;
        }
      }
      const [data, asset] = await Promise.all([
        fetchLiveChallenge(id),
        fetchContractAsset(),
      ]);
      setContractAsset(asset);
      setChallenge(data);
      setLoadError("");
      const searchingAddress = isValidStellarAddress(queryRef.current.trim());
      const [pagePeople, mine] = await Promise.all([
        searchingAddress
          ? Promise.resolve<LiveParticipant[]>([])
          : fetchParticipantsPage(
              id,
              (pageRef.current - 1) * PAGE_SIZE,
              PAGE_SIZE,
            ),
        walletAddress
          ? fetchParticipant(id, walletAddress).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (!searchingAddress) {
        setParticipants(pagePeople);
        loadedPageRef.current = pageRef.current;
      }
      setMyEntry(mine);
      setClaimableStroops(
        mine && data.status !== "open"
          ? await fetchClaimable(id, walletAddress)
          : null,
      );
      setQueueLoading(data.pendingCheckins > 0);
      setQueueError("");
      let queue: { rows: QueueRow[]; entries: Record<string, LiveCheckin | null> } = {
        rows: [],
        entries: {},
      };
      try {
        queue = await loadQueue(data);
        setQueueRows(queue.rows);
      } catch {
        setQueueError(
          "We could not load all waiting proof from the network. The count above is from the contract. Refresh to try again.",
        );
      } finally {
        setQueueLoading(false);
      }
      const entries = await loadCheckins(data, [
        ...pagePeople,
        ...(mine ? [mine] : []),
      ]);
      setCheckins((prev) => ({ ...prev, ...queue.entries, ...entries }));
    } catch (err) {
      // Not on the current contract: it may be an old link from
      // before a contract upgrade. Show it read-only as archived
      // instead of a dead page.
      const old = await fetchArchivedChallenge(id).catch(() => null);
      if (old) {
        setArchived(old);
        setLoadError("");
      } else {
        console.error("[forfeit] live challenge load failed:", err);
        setLoadError(
          err instanceof LiveError
            ? err.message
            : "We could not read this challenge from Stellar testnet. Check your connection and try again.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [id, loadCheckins, loadQueue, walletAddress]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Load one list page from the contract. Search resets to page 1. */
  const loadParticipantPage = useCallback(
    async (page: number) => {
      if (id === null || !challenge) return;
      pageRef.current = page;
      setParticipantPage(page);
      setListLoading(true);
      try {
        const people = await fetchParticipantsPage(
          id,
          (page - 1) * PAGE_SIZE,
          PAGE_SIZE,
        );
        setParticipants(people);
        loadedPageRef.current = page;
        const entries = await loadCheckins(challenge, people);
        setCheckins((prev) => ({ ...prev, ...entries }));
      } catch (err) {
        setActionError(
          err instanceof LiveError
            ? err.message
            : "We could not load that page of participants. Try again.",
        );
      } finally {
        setListLoading(false);
      }
    },
    [challenge, id, loadCheckins],
  );

  function onParticipantQuery(next: string) {
    queryRef.current = next;
    setParticipantQuery(next);
    setSearchHit(null);
    // Search always returns to page 1. Reload page 1 when the rows
    // in hand came from another page, for example after clearing a
    // full-address lookup made from page 3.
    if (loadedPageRef.current !== 1 && !isValidStellarAddress(next.trim())) {
      void loadParticipantPage(1);
    } else {
      pageRef.current = 1;
      setParticipantPage(1);
    }
  }

  // A full wallet address in search is a direct contract lookup, so
  // anyone can be found without paging through the whole challenge.
  // A partial search only checks the players on the current page,
  // and the hint under the search box says so plainly.
  useEffect(() => {
    const query = participantQuery.trim();
    if (id === null || !challenge || !isValidStellarAddress(query)) {
      setSearchLooking(false);
      return;
    }
    let cancelled = false;
    setSearchLooking(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const hit = await fetchParticipant(id, query);
          if (cancelled) return;
          setSearchHit(hit);
          if (hit) {
            const entries = await loadCheckins(challenge, [hit]);
            if (!cancelled) {
              setCheckins((prev) => ({ ...prev, ...entries }));
            }
          }
        } catch {
          if (!cancelled) setSearchHit(null);
        } finally {
          if (!cancelled) setSearchLooking(false);
        }
      })();
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [challenge, id, loadCheckins, participantQuery]);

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
      return true;
    } catch (err) {
      setActionError(
        err instanceof LiveError || err instanceof WalletError
          ? err.message
          : "Something went wrong. Nothing was sent. Try again.",
      );
      return false;
    } finally {
      setStage("");
      setBusyAction("");
    }
  }

  async function loadProofPhotos(onlyKeys?: string[]) {
    if (!wallet || id === null || proofViewBusy) return;
    setProofViewBusy(true);
    setProofViewError("");
    setProofViewStarted(true);
    try {
      const [meta, settings] = await Promise.all([
        fetchProofMeta(wallet, id),
        fetchProofSettings(wallet, id).catch(() => null),
      ]);
      if (settings) setProofSettings(settings);
      const byKey: Record<string, ProofMetaClient> = {};
      for (const entry of meta) byKey[`${entry.participant}:${entry.period}`] = entry;
      setProofMeta(byKey);
      // Only the visible page of the queue plus the connected
      // wallet own proof is fetched, never every participant.
      // Each file loads independently: one missing or unreadable
      // proof shows a retry on its own card, not a broken icon
      // and not a failure for the whole list.
      const wanted = new Map<string, { participant: string; period: number }>();
      for (const row of queueList.pageItems) {
        wanted.set(`${row.participant.address}:${row.period}`, {
          participant: row.participant.address,
          period: row.period,
        });
      }
      for (const row of feedList.pageItems) {
        wanted.set(`${row.participant}:${row.period}`, {
          participant: row.participant,
          period: row.period,
        });
      }
      if (walletAddress && currentPeriod >= 0) {
        wanted.set(`${walletAddress}:${currentPeriod}`, {
          participant: walletAddress,
          period: currentPeriod,
        });
      }
      const keys = (onlyKeys ?? [...wanted.keys()]).filter(
        (key) => byKey[key] && !proofImagesRef.current[key],
      );
      const results = await Promise.allSettled(
        keys.map(async (key) => {
          const [participant, periodText] = key.split(":");
          const url = await fetchProofImageUrl(
            wallet,
            id,
            participant,
            Number(periodText),
            byKey[key]?.kind ?? "",
          );
          return { key, url };
        }),
      );
      const images: Record<string, string> = {};
      const errors: Record<string, string> = {};
      results.forEach((result, i) => {
        if (result.status === "fulfilled") {
          images[result.value.key] = result.value.url;
        } else {
          errors[keys[i]] =
            result.reason instanceof Error
              ? result.reason.message
              : "Could not load that proof. Tap retry.";
        }
      });
      proofImagesRef.current = { ...proofImagesRef.current, ...images };
      setProofImages(proofImagesRef.current);
      setProofLoadErrors((prev) => {
        const next = { ...prev };
        for (const key of keys) delete next[key];
        return { ...next, ...errors };
      });
      if (meta.length === 0) {
        setProofViewError(
          "No proof files stored yet. Older check-ins only have a fingerprint on-chain. New check-ins will show here.",
        );
      }
    } catch (err) {
      setProofViewError(
        err instanceof Error ? err.message : "Could not load proof.",
      );
    } finally {
      setProofViewBusy(false);
    }
  }

  // After Show proof has been tapped once, paging the queue loads
  // that page previews automatically. No second wallet signature:
  // the proof token is cached for 30 minutes.
  const queuePageKey = [
    ...queueList.pageItems.map((row) => `${row.participant.address}:${row.period}`),
    ...feedList.pageItems.map((row) => `${row.participant}:${row.period}`),
  ].join(",");
  useEffect(() => {
    if (!proofViewStarted || proofViewBusy || !wallet) return;
    const missing = queuePageKey
      .split(",")
      .filter((key) => key && proofMeta[key] && !proofImagesRef.current[key] && !proofLoadErrors[key]);
    if (missing.length > 0) void loadProofPhotos(missing);
    // loadProofPhotos reads current state; queuePageKey is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queuePageKey, proofViewStarted]);

  const feedPageKey = feedList.pageItems
    .map((row) => `${row.participant}:${row.period}`)
    .join(",");
  useEffect(() => {
    if (!proofViewStarted || id === null) return;
    const missing = feedList.pageItems.filter(
      (row) => checkins[`${row.participant}:${row.period}`] === undefined,
    );
    if (missing.length === 0) return;
    let cancelled = false;
    void Promise.all(
      missing.map(async (row) => {
        try {
          return [`${row.participant}:${row.period}`, await fetchCheckin(id, row.participant, row.period)] as const;
        } catch {
          return [`${row.participant}:${row.period}`, null] as const;
        }
      }),
    ).then((entries) => {
      if (!cancelled) setCheckins((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedPageKey, proofViewStarted, id]);

  async function onShowDailyCode() {
    if (!wallet || id === null || currentPeriod < 0 || codeBusy) return;
    setCodeBusy(true);
    setProofError("");
    try {
      const [code, settings] = await Promise.all([
        fetchDailyCode(wallet, id, currentPeriod),
        fetchProofSettings(wallet, id).catch(() => null),
      ]);
      setDailyCode(code);
      if (settings) setProofSettings(settings);
    } catch (err) {
      setProofError(err instanceof Error ? err.message : "Could not load the daily code.");
    } finally {
      setCodeBusy(false);
    }
  }

  async function onFlagProof(meta: ProofMetaClient) {
    if (!wallet || id === null || flagBusy) return;
    const key = `${meta.participant}:${meta.period}`;
    const reason = flagReasons[key] ?? "fake";
    setFlagBusy(key);
    setActionError("");
    try {
      const status = checkins[key]?.status;
      if (status === "confirmed") {
        const sent = await runAction(
          "Proof flagged",
          (hooks) => disputeLiveCheckin(id, wallet.address, meta.participant, meta.period, hooks),
          "Flag recorded on-chain. If enough players flag it, the referee must review it again.",
        );
        if (!sent) return;
      }
      const result = await flagProof(wallet, id, meta.participant, meta.period, reason);
      setMessage(
        result.disputed
          ? `That proof is now disputed (${result.flagCount} flags). The referee must review it again before payout.`
          : `Flag recorded (${result.flagCount} of ${result.threshold} needed to dispute).`,
      );
      await loadProofPhotos([]);
      await refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not flag that proof.");
    } finally {
      setFlagBusy("");
    }
  }

  function checkBadges(meta?: ProofMetaClient) {
    if (!meta) return null;
    const checks = meta.checks;
    return (
      <span className="proof-badges">
        {checks ? (
          <>
            <span className={`pill proof-badge ${checks.codeStatus === "found" ? "ok" : "warn"}`}>
              {checks.codeStatus === "found" ? "Code found" : checks.codeStatus === "not_found" ? "Code not found" : "Code unsure"}
            </span>
            <span className={`pill proof-badge ${checks.onTime ? "ok" : "warn"}`}>
              {checks.onTime ? "On time" : "Late upload"}
            </span>
            {checks.duplicate && <span className="pill proof-badge warn">Duplicate warning</span>}
          </>
        ) : (
          <span className="pill proof-badge">No auto-checks</span>
        )}
        {(meta.flagCount ?? 0) > 0 && (
          <span className="pill proof-badge warn">
            {meta.flagCount} flag{meta.flagCount === 1 ? "" : "s"}{meta.disputed ? " - disputed" : ""}
          </span>
        )}
      </span>
    );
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
      setProofKind("");
      return;
    }
    const check = await checkProofFile(file);
    if (check.ok && proofSettings && proofSettings.proofType !== "either") {
      const isVideo = isVideoKind(check.kind ?? "");
      if ((proofSettings.proofType === "video") !== isVideo) {
        setProofFile(null);
        setProofError(
          proofSettings.proofType === "video"
            ? "This challenge takes video proof only. Upload a video."
            : "This challenge takes photo proof only. Upload a photo.",
        );
        return;
      }
    }
    if (!check.ok) {
      setProofFile(null);
      setProofError(check.error ?? "Pick a photo.");
      return;
    }
    let prepared = file;
    try {
      prepared = await normalizeProofPhoto(file, check.kind ?? "");
    } catch (err) {
      setProofFile(null);
      setProofKind("");
      setProofError(
        err instanceof Error ? err.message : "That photo could not be read.",
      );
      return;
    }
    setProofError("");
    setProofKind(prepared === file ? (check.kind ?? "") : "jpeg");
    setProofFile(prepared);
    const url = URL.createObjectURL(prepared);
    previewRef.current = url;
    setProofPreview(url);
  }

  // Auto-load proof previews when a cached proof token exists.
  // This hook must stay above every early return below, or the
  // hook count changes once data loads and React crashes the page.
  useEffect(() => {
    if (autoProofTried.current || proofViewStarted || !wallet) return;
    if (!(isReferee || myEntry || isCreator)) return;
    if (!hasCachedProofToken(wallet.address)) return;
    autoProofTried.current = true;
    void loadProofPhotos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet, isReferee, myEntry, isCreator, proofViewStarted]);

  if (loading) {
    return (
      <div className="skeleton-card u-mt-8" role="status" aria-label="Loading live challenge">
        <div className="skeleton skeleton-line short" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line" />
      </div>
    );
  }

  if (archived && !challenge && id !== null) {
    return (
      <section className="hero">
        <p className="eyebrow">Archived challenge</p>
        <h1>{archived.title}</h1>
        <p className="lede">
          This challenge was created on the previous version of Forfeit
          on Stellar testnet, so it is read-only here. Joining, check-ins
          and payouts for it are closed in this app. New challenges run
          on the current version.
        </p>
        <p>
          Pot {formatXlmExact(archived.potStroops)} testnet XLM ·{" "}
          {archived.participantCount} player
          {archived.participantCount === 1 ? "" : "s"} · referee{" "}
          {shortAddress(archived.referee)} · status {archived.status}
        </p>
        <div className="hero-ctas">
          <Link href="/challenges" className="btn btn-primary">
            See current challenges
          </Link>
          <Link href="/create?mode=live" className="btn btn-ghost">
            Create a live challenge
          </Link>
        </div>
      </section>
    );
  }

  if (!challenge || id === null) {
    return (
      <section className="hero">
        <p className="eyebrow">Live on Stellar testnet</p>
        <h1>Challenge not found</h1>
        <p className="lede">{loadError || "That challenge does not exist on testnet."}</p>
        <div className="hero-ctas">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => window.location.reload()}
          >
            Reload this page
          </button>
          <Link href="/create?mode=live" className="btn btn-ghost">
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
  const started = nowSec >= c.startTime;
  const ended = nowSec >= c.endTime;
  const myCheckinNow =
    currentPeriod >= 0 && me ? checkins[`${me}:${currentPeriod}`] : null;
  // No participant cap: joining only needs the challenge to be open,
  // not started, and the wallet to not be in already or the referee.
  const canJoin =
    c.status === "open" && !started && !myEntry && !isReferee;
  const canCheckin =
    c.status === "open" && started && !ended && !!myEntry && !myEntry.failed &&
    (!myCheckinNow || myCheckinNow.status === "rejected");
  const participantTotal = Math.max(c.participantCount, participants.length);
  const query = participantQuery.trim();
  const searchingAddress = isValidStellarAddress(query);
  const searching = query !== "";
  // Display rows: a direct address lookup, a partial search of the
  // current page only, or the current contract page.
  const displayParticipants = searchingAddress
    ? searchHit
      ? [searchHit]
      : []
    : searching
      ? participants.filter((person) =>
          matchesQuery(query, [person.address]),
        )
      : participants;
  const listTotal = searchingAddress
    ? displayParticipants.length
    : searching
      ? displayParticipants.length
      : participantTotal;
  const listUnfilteredTotal = searching && !searchingAddress
    ? participants.length
    : participantTotal;
  const listFrom = searching
    ? displayParticipants.length === 0
      ? 0
      : 1
    : participantTotal === 0
      ? 0
      : (participantPage - 1) * PAGE_SIZE + 1;
  const listTo = searching
    ? displayParticipants.length
    : Math.min(participantTotal, participantPage * PAGE_SIZE);
  const listTotalPages = searching
    ? 1
    : pageCountFor(participantTotal);

  // Settlement display amounts. Contract settlement fields are read
  // defensively in live.ts; when a figure is missing it is computed
  // from the pot, stake and finisher count instead.
  const finisherCount = c.finisherCount;
  const shareStroops =
    c.shareStroops ??
    (c.mode === "charity"
      ? c.stakeStroops
      : finisherCount !== null && finisherCount > 0
        ? c.potStroops / BigInt(finisherCount)
        : null);
  const charityStroops =
    c.charityStroops ??
    (finisherCount === null
      ? null
      : finisherCount === 0
        ? c.potStroops
        : c.mode === "split" && shareStroops !== null
          ? c.potStroops - shareStroops * BigInt(finisherCount)
          : c.potStroops - c.stakeStroops * BigInt(finisherCount));
  const iAmFinisher =
    !!myEntry && !myEntry.failed &&
    (myEntry.finisher || myEntry.confirmedCheckins >= c.requiredCheckins);
  const claimStroops =
    claimableStroops !== null && claimableStroops > 0n
      ? claimableStroops
      : (myEntry?.claimStroops ??
        (c.status === "cancelled" ? c.stakeStroops : shareStroops));
  const canClaimPayout =
    c.status === "settled" && iAmFinisher && !!myEntry && !myEntry.claimed;
  const canClaimRefund =
    c.status === "cancelled" && !!myEntry && !myEntry.claimed;
  const alreadyClaimed =
    (c.status === "settled" || c.status === "cancelled") &&
    !!myEntry && myEntry.claimed;
  const claimNotes = txNotes.filter((note) => note.label.startsWith("Claim"));
  const lowBalance =
    wallet !== null && balance !== null && balance < c.stakeStroops + 10_000_000n;

  const busy = busyAction !== "";

  const statusCopy =
    c.status === "settled"
      ? "Ended, winners claim their payout"
      : c.status === "cancelled"
        ? "Cancelled, claim your refund"
        : !started
          ? "Joining open"
          : ended
            ? "Ended, ready to finalize payouts"
            : `Live, ${periodLabel(c)} ${currentPeriod + 1} of ${c.numPeriods}`;

  return (
    <>
      <section className="challenge-head">
        <span className="pill pill-live">
          Live on Stellar testnet · test money only ·{" "}
          {c.mode === "split" ? "Winners split the pot" : "Losers pay charity"}
          {isPrivate ? " · Private, password to join" : ""}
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
            text={
              isPrivate
                ? `Join my private Forfeit challenge on Stellar testnet. Put in ${formatXlmExact(c.stakeStroops)} testnet XLM before it starts. The join password is: ${creatorSharePassword(id) || "(ask me for the password)"}. Open this link and enter the password to join:`
                : `Join my Forfeit challenge on Stellar testnet. Put in ${formatXlmExact(c.stakeStroops)} testnet XLM before it starts:`
            }
            label={isPrivate ? "Copy invite link and password" : "Copy invite link"}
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
              from {participantTotal} player{participantTotal === 1 ? "" : "s"}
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
          Read live from the contract, 10 players at a time. There is no
          limit on how many can join. Each box is one{" "}
          {c.periodSecs === 86400 ? "day" : "period"}.
        </p>
        <ListControls
          idPrefix="live-participants"
          label="participants"
          query={participantQuery}
          onQueryChange={onParticipantQuery}
          page={participantPage}
          totalPages={listTotalPages}
          onPageChange={(page) => void loadParticipantPage(page)}
          total={listTotal}
          unfilteredTotal={listUnfilteredTotal}
          from={listFrom}
          to={listTo}
          searchLabel="Search participants"
          searchPlaceholder="Search by wallet address"
          hint="Paste a full wallet address to look up anyone in this challenge. A shorter search only checks the players on this page."
        />
        {listLoading || searchLooking ? (
          <p className="notice" role="status">Loading participants from the network...</p>
        ) : participantTotal === 0 ? (
          <p className="notice">Nobody has joined yet. Join below to start the pot.</p>
        ) : displayParticipants.length === 0 ? (
          <p className="notice">
            {searchingAddress
              ? "No participant with that wallet address has joined this challenge."
              : "No participants on this page match your search. Paste a full wallet address to look up anyone, or clear the search."}
          </p>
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
                {displayParticipants.map((p) => (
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
                                : p.finisher || p.confirmedCheckins >= c.requiredCheckins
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
            Put in {formatXlmExact(c.stakeStroops)} testnet XLM to join. There
            is no limit on how many can join. Your wallet will show the exact
            transaction before you sign. The money is held by the contract
            until the challenge ends. Joining closes when the challenge
            starts, {formatExact(new Date(c.startTime * 1000))}. The referee
            cannot join.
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
          ) : isPrivate === null && !isCreator ? (
            <p className="notice" role="status">
              Checking whether this challenge is private. One moment.{" "}
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() =>
                  void fetchIsPrivate(id).then((value) => {
                    if (value !== null) setIsPrivate(value);
                  })
                }
              >
                Check again
              </button>
            </p>
          ) : isPrivate && !privateUnlocked && !isCreator ? (
            <form
              className="inline-form"
              noValidate
              onSubmit={(ev) => {
                ev.preventDefault();
                setPasswordBusy(true);
                setPasswordError("");
                void verifyPrivatePassword(id, joinPassword)
                  .then((ok) => {
                    if (ok) setPrivateUnlocked(true);
                    else setPasswordError("That password is not right. Ask the creator for the join password.");
                  })
                  .catch((err) =>
                    setPasswordError(err instanceof Error ? err.message : "Could not check the password. Try again."),
                  )
                  .finally(() => setPasswordBusy(false));
              }}
            >
              <div className="field">
                <label htmlFor="private-join-password">This is a private challenge</label>
                <p className="hint">
                  Just the creator and their friends. Enter the join
                  password they sent you. The link on its own is not
                  enough to join.
                </p>
                <input
                  id="private-join-password"
                  type="password"
                  value={joinPassword}
                  maxLength={64}
                  autoComplete="off"
                  onChange={(e) => setJoinPassword(e.target.value)}
                  placeholder="Join password"
                />
                {passwordError && (
                  <p className="field-error" role="alert">{passwordError}</p>
                )}
              </div>
              <button type="submit" className="btn btn-primary" disabled={passwordBusy || joinPassword.length < 4}>
                {passwordBusy ? "Checking..." : "Unlock joining"}
              </button>
            </form>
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
                    "Challenge cancelled. Everyone who joined can claim a full refund on this page.",
                  )
                }
              >
                Cancel challenge
              </button>
              <span className="hint">Creator only, before it starts. Everyone who joined then claims their stake back in full.</span>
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
            Post proof that you did it, with today's code visible in it.
            Everyone in the challenge group can see proof, so fake proof
            gets flagged fast. It deletes 24 hours after the challenge ends.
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
            <>
              <p className="notice">Proof sent. Now the referee decides.</p>
              {wallet && !proofFile && (
                <div className="own-proof-row">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    disabled={proofViewBusy}
                    onClick={() => void loadProofPhotos([`${me}:${currentPeriod}`])}
                  >
                    {proofViewBusy ? "Loading..." : "Show my proof"}
                  </button>
                  {proofLoadErrors[`${me}:${currentPeriod}`] && (
                    <span className="proof-load-error" role="alert">
                      {proofLoadErrors[`${me}:${currentPeriod}`]}
                    </span>
                  )}
                  {proofImages[`${me}:${currentPeriod}`] && (
                    <button
                      type="button"
                      className="proof-square proof-square-btn"
                      aria-label="Open my proof"
                      onClick={() =>
                        setLightbox({
                          url: proofImages[`${me}:${currentPeriod}`],
                          kind: proofMeta[`${me}:${currentPeriod}`]?.kind ?? "",
                        })
                      }
                    >
                      {isVideoKind(proofMeta[`${me}:${currentPeriod}`]?.kind) ? (
                        <>
                          <video src={proofImages[`${me}:${currentPeriod}`]} className="proof-thumb" muted playsInline preload="metadata" />
                          <span className="proof-play" aria-hidden="true">▶</span>
                        </>
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={proofImages[`${me}:${currentPeriod}`]} alt="My proof" className="proof-thumb" />
                      )}
                    </button>
                  )}
                </div>
              )}
              {proofFile && wallet && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void (async () => {
                      try {
                        await uploadProofPhoto({
                          wallet,
                          challengeId: id,
                          period: currentPeriod,
                          file: proofFile,
                          description: cleanText(proofText, 500),
                        });
                        setMessage("Proof uploaded. Your referee can see it now.");
                        setProofText("");
                        await onProofFile(null);
                      } catch (err) {
                        setActionError(
                          err instanceof Error ? err.message : "Proof upload failed. Try again.",
                        );
                      }
                    })()
                  }
                >
                  Retry proof upload for the referee
                </button>
              )}
            </>
          ) : myCheckinNow && myCheckinNow.status === "disputed" ? (
            <p className="notice">Your proof was flagged by the group and is disputed. The referee must review it again.</p>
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
                  const file = proofFile;
                  const period = currentPeriod;
                  try {
                    if (file && wallet) await ensureProofToken(wallet);
                  } catch (err) {
                    setProofError(
                      err instanceof Error
                        ? err.message
                        : "Wallet proof failed. Nothing was sent.",
                    );
                    return;
                  }
                  const hash = file
                    ? await sha256HexBytes(await file.arrayBuffer())
                    : await sha256Hex(`${id.toString()}|${me}|period-${period}|${text}`);
                  const sent = await runAction(
                    "Check-in submitted",
                    (hooks) => submitLiveCheckin(id, me, hash, hooks),
                    file
                      ? "Proof sent. Uploading your proof for the referee..."
                      : "Proof sent. Now the referee decides.",
                  );
                  if (!sent) return;
                  if (file && wallet) {
                    try {
                      await uploadProofPhoto({
                        wallet,
                        challengeId: id,
                        period,
                        file,
                        description: text,
                      });
                      setMessage("Proof sent. Your referee can see your proof now.");
                    } catch (err) {
                      setActionError(
                        `Check-in is on-chain, but the proof upload failed: ${err instanceof Error ? err.message : "try again"}. Keep this page open and use the retry button below.`,
                      );
                      return;
                    }
                  }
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
              <div className="daily-code-card">
                <div>
                  <strong>Today code: {dailyCode || "tap to reveal"}</strong>
                  <p className="hint">
                    Write it on paper or show it on a screen in your photo
                    or video. The system reads the code from your proof.
                    No code means the referee checks it closely.
                    {proofSettings
                      ? ` Proof type: ${proofSettings.proofType === "either" ? "photo or video" : proofSettings.proofType + " only"}.`
                      : ""}
                  </p>
                </div>
                {!dailyCode && (
                  <button type="button" className="btn btn-ghost btn-small" disabled={codeBusy} onClick={() => void onShowDailyCode()}>
                    {codeBusy ? "Loading..." : "Show code"}
                  </button>
                )}
              </div>
              <div className="field">
                <label htmlFor="live-proof-photo">
                  Proof photo or video <span className="hint">- photo up to 5MB, video up to 20MB</span>
                </label>
                <label className="upload-box" htmlFor="live-proof-photo">
                  <span className="upload-icon" aria-hidden="true">📷</span>
                  <span>{proofFile ? "Tap to replace" : "Tap to upload photo or video"}</span>
                </label>
                <input
                  id="live-proof-photo"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif,video/mp4,video/quicktime,video/webm"
                  capture="environment"
                  className="visually-hidden"
                  onChange={(e) => void onProofFile(e.target.files?.[0] ?? null)}
                  aria-describedby="live-proof-retention"
                />
                {proofFile && proofPreview && (
                  <div className="proof-preview">
                    {isVideoKind(proofKind) ? (
                      <span className="proof-square">
                        <video src={proofPreview} className="proof-thumb" muted playsInline preload="metadata" />
                        <span className="proof-play" aria-hidden="true">▶</span>
                      </span>
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={proofPreview} alt="Your proof preview" className="proof-thumb" />
                    )}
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

      <section className="panel proof-review-panel" aria-labelledby="live-referee-heading">
        <div className="proof-review-head">
          <h2 id="live-referee-heading">Proof to review</h2>
          <span className="pill">{c.pendingCheckins} waiting</span>
        </div>
        <p className="panel-lede proof-review-lede">
          {isReferee
            ? "You are the referee. Tap a preview to view it, then approve or reject."
            : `Referee ${shortAddress(c.referee)} decides. Connect that wallet to judge.`}
        </p>
        {c.pendingCheckins === 0 ? (
          <p className="notice">No proof waiting. The referee can relax for now.</p>
        ) : queueLoading ? (
          <p className="notice" role="status">
            Loading {c.pendingCheckins} waiting proof...
          </p>
        ) : (
          <>
            {wallet && (isReferee || myEntry) && (
              <div className="proof-review-tools">
                <button
                  type="button"
                  className="btn btn-primary btn-small"
                  disabled={proofViewBusy}
                  onClick={() => void loadProofPhotos()}
                >
                  {proofViewBusy ? "Loading proof..." : proofViewStarted ? "Refresh proof" : "Show proof"}
                </button>
                <span className="hint">Group only. Deletes 24 hours after the challenge ends.</span>
              </div>
            )}
            {proofViewError && (
              <p className="notice" role="alert">{proofViewError}</p>
            )}
            <ListControls
              idPrefix="live-referee-queue"
              label="proof items"
              labelSingular="proof item"
              query={queueList.query}
              onQueryChange={queueList.setQuery}
              page={queueList.page}
              totalPages={queueList.totalPages}
              onPageChange={queueList.setPage}
              total={queueList.total}
              unfilteredTotal={queueList.unfilteredTotal}
              from={queueList.from}
              to={queueList.to}
              searchLabel="Search waiting proof"
              searchPlaceholder="Search by wallet address"
            />
            {queueError && (
              <p className="notice" role="alert">{queueError}</p>
            )}
            {queueList.pageItems.length === 0 ? (
              <p className="notice">
                {queueList.query.trim()
                  ? "No waiting proof matches your search. Clear the search to see it all."
                  : "Waiting proof could not be loaded. Refresh to try again."}
              </p>
            ) : (
              <div className="proof-queue">
                {queueList.pageItems.map((row) => {
                  const key = `${row.participant.address}:${row.period}`;
                  const meta = proofMeta[key];
                  const imageUrl = proofImages[key];
                  const loadError = proofLoadErrors[key];
                  return (
                    <article key={key} className="pending-item proof-review-card">
                      {imageUrl ? (
                        <button
                          type="button"
                          className="proof-square proof-square-btn"
                          aria-label={`Open proof from ${shortAddress(row.participant.address)}`}
                          onClick={() => setLightbox({ url: imageUrl, kind: meta?.kind ?? "" })}
                        >
                          {isVideoKind(meta?.kind) ? (
                            <>
                              <video src={imageUrl} className="proof-thumb" muted playsInline preload="metadata" />
                              <span className="proof-play" aria-hidden="true">▶</span>
                            </>
                          ) : (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={imageUrl} alt={`Proof from ${shortAddress(row.participant.address)}`} className="proof-thumb" />
                          )}
                        </button>
                      ) : (
                        <div className="proof-square proof-placeholder" aria-hidden="true">
                          {proofViewBusy && proofViewStarted ? "Loading" : proofViewStarted ? "No file" : "Tap Show proof"}
                        </div>
                      )}
                      <div className="proof-review-main">
                        <strong className="pending-who">
                          <Avatar name={row.participant.address.slice(1, 3)} size="sm" />
                          <span>{shortAddress(row.participant.address)}</span>
                          <span className="proof-review-day">
                            {c.periodSecs === 86400 ? "Day" : "Period"} {row.period + 1}
                          </span>
                        </strong>
                        {meta?.description && (
                          <p className="proof-review-desc">{meta.description}</p>
                        )}
                        {checkBadges(meta)}
                        {row.checkin.status === "disputed" && (
                          <p className="proof-review-meta">
                            Disputed by {row.checkin.disputeFlags} flags. Review it again: uphold or overturn.
                          </p>
                        )}
                        <p className="proof-review-meta">
                          {meta
                            ? `Sent ${formatExact(new Date(meta.submittedAt * 1000))}`
                            : proofViewStarted
                              ? "No file stored for this check-in."
                              : "Tap Show proof above. One wallet signature loads previews."}
                        </p>
                        <details className="proof-fingerprint">
                          <summary>Fingerprint {row.checkin.proofHashHex.slice(0, 8)}...</summary>
                          <span className="hash">{row.checkin.proofHashHex.slice(0, 16)}...{row.checkin.proofHashHex.slice(-8)}</span>
                          <button type="button" className="proof-retry" onClick={() => void navigator.clipboard?.writeText(row.checkin.proofHashHex)}>Copy</button>
                        </details>
                        {loadError && (
                          <p className="proof-load-error" role="alert">
                            {loadError}{" "}
                            <button
                              type="button"
                              className="proof-retry"
                              disabled={proofViewBusy}
                              onClick={() => void loadProofPhotos([key])}
                            >
                              Retry
                            </button>
                          </p>
                        )}
                      </div>
                      {!isReferee && <span className="pill proof-waiting">Waiting</span>}
                      {isReferee && wallet && (
                        <div className="pending-actions">
                          <button
                            type="button"
                            className="btn btn-confirm btn-small"
                            disabled={busy}
                            onClick={() =>
                              void (async () => {
                                const ok = await runAction(
                                "Proof approved",
                                (hooks) => confirmLiveCheckin(id, wallet.address, row.participant.address, row.period, hooks),
                                `Approved ${shortAddress(row.participant.address)} for period ${row.period + 1}.`,
                                );
                                if (ok && wallet) await resolveProofFlags(wallet, id, row.participant.address, row.period).catch(() => undefined);
                              })()
                            }
                          >
                            {row.checkin.status === "disputed" ? "Uphold ✓" : "Approve ✓"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-small"
                            disabled={busy}
                            onClick={() =>
                              void (async () => {
                                const ok = await runAction(
                                "Proof rejected",
                                (hooks) => rejectLiveCheckin(id, wallet.address, row.participant.address, row.period, hooks),
                                `Rejected ${shortAddress(row.participant.address)} for period ${row.period + 1}. They can resubmit in the same period.`,
                                );
                                if (ok && wallet) await resolveProofFlags(wallet, id, row.participant.address, row.period).catch(() => undefined);
                              })()
                            }
                          >
                            {row.checkin.status === "disputed" ? "Overturn ✕" : "Reject ✕"}
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>


      <section className="panel proof-feed-panel" aria-labelledby="live-proof-feed-heading">
        <div className="proof-review-head">
          <h2 id="live-proof-feed-heading">Group proof</h2>
          <span className="pill">{feedRows.length} posted</span>
        </div>
        <p className="panel-lede proof-review-lede">
          Everyone in this challenge can see everyone proof. Flag fake,
          reused or wrong proof. Enough flags and the referee must review
          it again, even if it was accepted. Proof deletes 24 hours after
          the challenge ends.
        </p>
        {!proofViewStarted ? (
          wallet && (isReferee || myEntry || isCreator) ? (
            <button type="button" className="btn btn-primary btn-small" disabled={proofViewBusy} onClick={() => void loadProofPhotos()}>
              {proofViewBusy ? "Loading proof..." : "Show group proof"}
            </button>
          ) : (
            <p className="notice">Connect a wallet in this challenge to see group proof.</p>
          )
        ) : feedRows.length === 0 ? (
          <p className="notice">No stored proof yet. New check-ins will show here.</p>
        ) : (
          <>
            <ListControls
              idPrefix="live-proof-feed"
              label="proof items"
              labelSingular="proof item"
              query={feedList.query}
              onQueryChange={feedList.setQuery}
              page={feedList.page}
              totalPages={feedList.totalPages}
              onPageChange={feedList.setPage}
              total={feedList.total}
              unfilteredTotal={feedList.unfilteredTotal}
              from={feedList.from}
              to={feedList.to}
              searchLabel="Search group proof"
              searchPlaceholder="Search by wallet or description"
            />
            <div className="proof-queue">
              {feedList.pageItems.map((meta) => {
                const key = `${meta.participant}:${meta.period}`;
                const imageUrl = proofImages[key];
                const status = checkins[key]?.status;
                return (
                  <article key={key} className="pending-item proof-review-card">
                    {imageUrl ? (
                      <button type="button" className="proof-square proof-square-btn" aria-label={`Open proof from ${shortAddress(meta.participant)}`} onClick={() => setLightbox({ url: imageUrl, kind: meta.kind })}>
                        {isVideoKind(meta.kind) ? (
                          <>
                            <video src={imageUrl} className="proof-thumb" muted playsInline preload="metadata" />
                            <span className="proof-play" aria-hidden="true">▶</span>
                          </>
                        ) : (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={imageUrl} alt={`Proof from ${shortAddress(meta.participant)}`} className="proof-thumb" />
                        )}
                      </button>
                    ) : (
                      <div className="proof-square proof-placeholder" aria-hidden="true">{proofViewBusy ? "Loading" : "No preview"}</div>
                    )}
                    <div className="proof-review-main">
                      <strong className="pending-who">
                        <Avatar name={meta.participant.slice(1, 3)} size="sm" />
                        <span>{shortAddress(meta.participant)}</span>
                        <span className="proof-review-day">{c.periodSecs === 86400 ? "Day" : "Period"} {meta.period + 1}</span>
                        {status && <span className="pill proof-badge">{status}</span>}
                      </strong>
                      {meta.description && <p className="proof-review-desc">{meta.description}</p>}
                      {checkBadges(meta)}
                      <p className="proof-review-meta">Sent {formatExact(new Date(meta.submittedAt * 1000))}</p>
                      {proofLoadErrors[key] && <p className="proof-load-error" role="alert">{proofLoadErrors[key]}</p>}
                    </div>
                    {myEntry && me !== meta.participant && status !== "rejected" && (
                      <div className="proof-flag-controls">
                        <select
                          aria-label="Flag reason"
                          value={flagReasons[key] ?? "fake"}
                          onChange={(e) => setFlagReasons((prev) => ({ ...prev, [key]: e.target.value as FlagReasonClient }))}
                        >
                          <option value="fake">Fake proof</option>
                          <option value="reused">Reused proof</option>
                          <option value="wrong">Wrong challenge</option>
                          <option value="code_missing">Code missing</option>
                        </select>
                        <button type="button" className="btn btn-ghost btn-small" disabled={flagBusy === key || busy} onClick={() => void onFlagProof(meta)}>
                          {flagBusy === key ? "Flagging..." : "Flag"}
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>

      {lightbox && (
        <div
          className="proof-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Proof viewer"
          onClick={() => setLightbox(null)}
        >
          <button type="button" className="btn btn-ghost proof-lightbox-close" onClick={() => setLightbox(null)}>
            Close
          </button>
          {isVideoKind(lightbox.kind) ? (
            <video
              src={lightbox.url}
              className="proof-lightbox-media"
              controls
              autoPlay
              playsInline
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={lightbox.url}
              alt="Proof full size"
              className="proof-lightbox-media"
              onClick={(e) => e.stopPropagation()}
            />
          )}
        </div>
      )}

      <section className="panel" aria-labelledby="live-settle-heading">
        <h2 id="live-settle-heading">Payouts</h2>
        <p className="panel-lede">
          {c.mode === "split"
            ? "Winners share the whole pot equally, including money from people who failed. Any small leftover goes to the charity pool."
            : "Winners get their money back. Money from people who failed goes to the Forfeit charity pool."}{" "}
          If nobody finishes, the whole pot goes to the Forfeit charity pool.
          After the end, anyone finalizes the payouts, then each winner
          claims their own money. Nobody can forget or refuse to pay,
          because the contract holds the pot.
        </p>
        {(c.status === "settled" || c.status === "cancelled") && (
          <div className="sim-controls">
            {alreadyClaimed ? (
              <p className="success" role="status">
                You have already claimed
                {claimStroops !== null
                  ? ` ${formatXlmExact(claimStroops)} testnet XLM`
                  : " your money"}
                . Nothing more to do here.
              </p>
            ) : canClaimPayout || canClaimRefund ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void runAction(
                      canClaimRefund ? "Claim refund" : "Claim payout",
                      (hooks) => claimLive(id, me, hooks),
                      canClaimRefund
                        ? "Refund claimed. Your stake is back in your wallet. The transaction link is below."
                        : "Payout claimed. The money is in your wallet. The transaction link is below.",
                    )
                  }
                >
                  {busyAction.startsWith("Claim")
                    ? "Claiming..."
                    : canClaimRefund
                      ? `Claim refund${claimStroops !== null ? ` of ${formatXlmExact(claimStroops)} testnet XLM` : ""}`
                      : `Claim payout${claimStroops !== null ? ` of ${formatXlmExact(claimStroops)} testnet XLM` : ""}`}
                </button>
                <span className="hint">
                  {canClaimRefund
                    ? "This challenge was cancelled before it started, so your full stake is waiting for you to claim it."
                    : "You finished. Your payout is waiting for you to claim it."}{" "}
                  Your wallet shows the exact transaction before you sign.
                </span>
              </>
            ) : !wallet ? (
              <>
                <button type="button" className="btn btn-primary" onClick={onConnect}>
                  Connect wallet to claim
                </button>
                <span className="hint">
                  {c.status === "cancelled"
                    ? "Connect the wallet you joined with to claim your refund."
                    : "Connect the wallet you finished with to claim your payout."}
                </span>
              </>
            ) : c.status === "settled" && myEntry && !iAmFinisher ? (
              <p className="notice" role="status">
                This wallet did not finish, so there is no payout to claim.
              </p>
            ) : (
              <p className="notice" role="status">
                This wallet has nothing to claim in this challenge. Connect
                the wallet you joined with.
              </p>
            )}
          </div>
        )}
        {claimNotes.length > 0 && (
          <ul className="tx-notes" aria-label="Your claim transactions">
            {claimNotes.map((note) => (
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
        {participantTotal === 0 ? (
          <p className="notice">Nobody has put money in yet, so there is no pot.</p>
        ) : (
          <>
          <p className="hint">
            Showing the same players as the list above, 10 at a time. Use
            the search and page buttons there to find someone.
            {c.status === "settled" && finisherCount !== null
              ? ` ${finisherCount} finisher${finisherCount === 1 ? "" : "s"} can claim${shareStroops !== null && finisherCount > 0 ? ` ${formatXlmExact(shareStroops)} testnet XLM each` : ""}.`
              : ""}
            {c.status === "settled" && charityStroops !== null && charityStroops > 0n
              ? ` The charity pool gets ${formatXlmExact(charityStroops)} testnet XLM.`
              : ""}
          </p>
          {displayParticipants.length === 0 ? (
            <p className="notice">No players match the search above.</p>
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
                {displayParticipants.map((p) => {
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
                          : p.finisher || p.confirmedCheckins >= c.requiredCheckins
                            ? "Finished"
                            : "Still in"}
                        {p.claimed ? (
                          <span className="pill pill-finished u-ml-3">Claimed</span>
                        ) : null}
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
          </>
        )}

        {c.status === "open" && ended && c.pendingCheckins > 0 && (
          <p className="notice" role="status">
            Finalizing payouts is waiting on the referee. {c.pendingCheckins} proof
            {c.pendingCheckins === 1 ? " is" : "s are"} still unreviewed, so
            finalizing unlocks as soon as the referee approves or rejects{" "}
            {c.pendingCheckins === 1 ? "it" : "them"}, or on{" "}
            {formatExact(new Date((c.endTime + 3 * 86400) * 1000))} at the
            latest (3 days after the end), whichever comes first. This
            stops anyone finalizing early and turning on-time proof into a
            failure.
          </p>
        )}
        {c.status === "settled" && (
          <p className="success" role="status">
            Payouts are finalized.
            {finisherCount !== null
              ? ` ${finisherCount} finisher${finisherCount === 1 ? "" : "s"} can claim their payout on this page.`
              : " Winners can claim their payout on this page."}
            {charityStroops !== null && charityStroops > 0n
              ? ` The charity pool gets ${formatXlmExact(charityStroops)} testnet XLM.`
              : ""}
            {c.claimedCount !== null && finisherCount !== null && finisherCount > 0
              ? ` ${c.claimedCount} of ${finisherCount} winners have claimed so far.`
              : ""}{" "}
            Check the contract on the explorer for every payment.
          </p>
        )}
        {c.status === "cancelled" && (
          <p className="notice" role="status">
            This challenge was cancelled before it started. Everyone who
            joined can claim their stake back in full on this page.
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
                    "Payouts finalized",
                    (hooks) => settleLive(id, wallet.address, hooks),
                    "Payouts are finalized. Winners can now claim their payout on this page.",
                  )
                }
              >
                {busyAction === "Payouts finalized" ? "Finalizing..." : "Finalize payouts"}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={onConnect}>
                Connect wallet to finalize payouts
              </button>
            )}
            <span className="hint">
              Anyone can finalize payouts after the end. The contract decides
              who gets what, then each winner claims their own payout.
              {c.pendingCheckins > 0
                ? ` ${c.pendingCheckins} proof still waiting for the referee, so finalizing waits until the referee reviews it, or up to 3 days after the end.`
                : ""}
            </span>
          </div>
        )}
        {c.status === "open" && !ended && (
          <p className="hint u-mt-4">
            Finalizing payouts unlocks after {formatExact(new Date(c.endTime * 1000))}.
            Winners then claim their own payout.
            Players who can no longer reach {c.requiredCheckins} check-ins
            can be marked failed by anyone.
            {c.pendingCheckins > 0
              ? ` ${c.pendingCheckins} proof is waiting for the referee. If it is still unreviewed at the end, finalizing waits for the referee, up to 3 extra days.`
              : ""}
          </p>
        )}
      </section>
    </>
  );
}
