"use client";

// Live challenges from the Stellar testnet contract, listed on the
// Challenges page next to the demo. Data comes from
// /api/challenges, which reads the contract server side with a
// short cache and a bounded scan. Latest first by default, so a
// challenge you just created sits at the top. Trending ranks by
// players, proof waiting and pot size. A challenge created in this
// browser is merged in straight away, before the next cache window,
// and deduped by challenge number once the chain list catches up.

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatXlmApprox, formatXlmExact } from "../lib/forfeit";
import { relativeDistance } from "../lib/time";

type Group = "all" | "active" | "upcoming" | "ended";
type Sort = "latest" | "trending" | "ending";

interface LiveItem {
  id: string;
  title: string;
  creator: string;
  referee: string;
  stakeStroops: string;
  potStroops: string;
  participantCount: number;
  pendingCheckins: number;
  mode: "split" | "charity";
  status: "open" | "settled" | "cancelled";
  group: "active" | "upcoming" | "ended";
  startTime: number;
  endTime: number;
  numPeriods: number;
  requiredCheckins: number;
  trendingScore: number;
}

interface ApiResult {
  items: LiveItem[];
  total: number;
  contractCount: number;
  scanned: number;
  counts: Record<"active" | "upcoming" | "ended", number>;
  page: number;
  pageSize: number;
  totalPages: number;
}

export const LIVE_CREATED_KEY = "forfeit:live-created";

const SORTS: { key: Sort; label: string }[] = [
  { key: "latest", label: "Latest" },
  { key: "trending", label: "Trending" },
  { key: "ending", label: "Ending soon" },
];

const GROUPS: { key: Group; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "upcoming", label: "Upcoming" },
  { key: "ended", label: "Ended" },
];

const PAGE_SIZE = 10;

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}...${address.slice(-4)}` : address;
}

function timingText(item: LiveItem, now: Date): string {
  const start = new Date(item.startTime * 1000);
  const end = new Date(item.endTime * 1000);
  if (item.group === "upcoming") {
    return `Starts ${relativeDistance(start, now)} · joining open`;
  }
  if (item.group === "ended") {
    return item.status === "cancelled"
      ? "Cancelled before it started"
      : `Ended ${relativeDistance(end, now)}`;
  }
  return `Ends ${relativeDistance(end, now)} · joining closed`;
}

function readOptimistic(): LiveItem[] {
  try {
    const raw = window.localStorage.getItem(LIVE_CREATED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LiveItem[];
    return Array.isArray(parsed)
      ? parsed.filter((i) => i && typeof i.id === "string" && typeof i.title === "string")
      : [];
  } catch {
    return [];
  }
}

export default function LiveChallengeList() {
  const [sort, setSort] = useState<Sort>("latest");
  const [group, setGroup] = useState<Group>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ApiResult | null>(null);
  const [optimistic, setOptimistic] = useState<LiveItem[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const now = useMemo(() => new Date(), [data]);

  const load = useCallback(
    async (refresh: boolean) => {
      setLoading(true);
      setError("");
      const params = new URLSearchParams({
        sort,
        group,
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (query.trim()) params.set("q", query.trim());
      if (refresh) params.set("refresh", "1");
      try {
        const res = await fetch(`/api/challenges?${params.toString()}`);
        const body = (await res.json()) as ApiResult & { error?: string };
        if (!res.ok) throw new Error(body.error ?? "load failed");
        setData(body);
      } catch (err) {
        setError(
          err instanceof Error && err.message !== "load failed"
            ? err.message
            : "Live challenges could not be loaded from Stellar testnet right now. Try Refresh in a minute.",
        );
      } finally {
        setLoading(false);
      }
    },
    [sort, group, page, query],
  );

  useEffect(() => {
    setOptimistic(readOptimistic());
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void load(false), query ? 350 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  // Merge a challenge created in this browser that the cached chain
  // list has not picked up yet. Dedupe by challenge number.
  const items = useMemo(() => {
    if (!data) return [];
    const seen = new Set(data.items.map((i) => i.id));
    const mine = optimistic.filter((i) => {
      if (seen.has(i.id)) return false;
      if (group !== "all" && i.group !== group) return false;
      if (page !== 1 || sort !== "latest") return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        return i.title.toLowerCase().includes(q) || i.id === q;
      }
      return true;
    });
    return [...mine, ...data.items].slice(0, PAGE_SIZE);
  }, [data, optimistic, group, page, sort, query]);

  const counts = data?.counts;

  return (
    <section aria-labelledby="live-challenges-heading">
      <h2 id="live-challenges-heading" className="list-heading">
        Live challenges
      </h2>
      <p className="hint list-hint">Live on testnet. Test money only. Join before it starts.</p>

      <div className="tab-row" role="tablist" aria-label="Live challenge status">
        {GROUPS.map((g) => (
          <button
            key={g.key}
            type="button"
            role="tab"
            aria-selected={group === g.key}
            className={`tab-pill${group === g.key ? " tab-pill-active" : ""}`}
            onClick={() => {
              setGroup(g.key);
              setPage(1);
            }}
          >
            {g.label}
            {counts && g.key !== "all" && (
              <span className="tab-count">{counts[g.key]}</span>
            )}
            {counts && g.key === "all" && (
              <span className="tab-count">
                {counts.active + counts.upcoming + counts.ended}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="list-controls">
        <div className="field">
          <label className="sr-only" htmlFor="live-sort">Sort by</label>
          <select
            id="live-sort"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as Sort);
              setPage(1);
            }}
          >
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="sr-only" htmlFor="live-search">Search live challenges</label>
          <input
            id="live-search"
            value={query}
            maxLength={120}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Search title or number"
          />
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-small list-refresh"
          onClick={() => void load(true)}
          disabled={loading}
        >
          {loading ? "Loading..." : "Refresh"}
        </button>
      </div>

      {error && (
        <p className="field-error u-mt-4" role="alert">
          {error}
        </p>
      )}

      {loading && !data ? (
        <div className="skeleton-card u-mt-6" role="status" aria-label="Loading live challenges">
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line short" />
          <div className="skeleton skeleton-line" />
        </div>
      ) : items.length === 0 ? (
        <div className="empty-panel">
          <p>
            {query
              ? "No live challenge matches that search. Try the title or the challenge number."
              : "No live challenges here yet. Create one and it will show at the top of this list."}
          </p>
          <Link href="/create?mode=live" className="btn btn-primary">
            Create a live challenge
          </Link>
        </div>
      ) : (
        <div className="challenge-grid challenge-list">
          {items.map((item) => (
            <Link key={item.id} href={`/live/${item.id}`} className="card challenge-card">
              <div className="card-topline">
                <span
                  className={`pill${
                    item.group === "upcoming"
                      ? " pill-pending"
                      : item.group === "ended"
                        ? " pill-finished"
                        : " pill-live"
                  }`}
                >
                  {item.group === "upcoming"
                    ? "Upcoming"
                    : item.group === "ended"
                      ? item.status === "cancelled"
                        ? "Cancelled"
                        : "Ended"
                      : "Active"}
                </span>
                <span className="pill">{item.mode === "split" ? "Split pot" : "Charity"}</span>
                {item.pendingCheckins > 0 && (
                  <span className="pill pill-pending">{item.pendingCheckins} proof waiting</span>
                )}
                <span className="card-live-id">Live #{item.id}</span>
              </div>
              <h3>{item.title}</h3>
              <p className="card-timing">
                <strong>{timingText(item, now)}</strong>
                <span> · {item.requiredCheckins} check-ins</span>
              </p>
              <div className="card-stats">
                <span title={`${formatXlmExact(BigInt(item.potStroops))} XLM exactly`}>
                  <span className="card-stat-label">Pot</span>{" "}
                  <strong>{formatXlmApprox(BigInt(item.potStroops))} XLM</strong>
                </span>
                <span>
                  <span className="card-stat-label">Stake</span>{" "}
                  <strong>{formatXlmExact(BigInt(item.stakeStroops))}</strong>
                </span>
                <span>
                  <span className="card-stat-label">Players</span>{" "}
                  <strong>{item.participantCount}</strong>
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}

      {data && data.totalPages > 1 && (
        <div className="hero-ctas u-mt-6">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </button>
          <span className="hint">
            Page {data.page} of {data.totalPages} · {data.total} live challenges
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={page >= data.totalPages || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      )}
      {data && data.contractCount > data.scanned && (
        <p className="hint u-mt-4">
          Showing the newest {data.scanned} of {data.contractCount} live
          challenges. Search by challenge number to open an older one.
        </p>
      )}
    </section>
  );
}
