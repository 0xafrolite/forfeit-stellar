"use client";

// Shared list controls for long participant and proof lists.
// Challenges have no participant cap, so every list that can grow
// shows 10 rows at a time with Previous, Next, page numbers and a
// search box. Search always returns to page 1.

import { useEffect, useMemo, useState } from "react";

export const PAGE_SIZE = 10;

export function pageCountFor(total: number): number {
  return Math.max(1, Math.ceil(total / PAGE_SIZE));
}

export function clampPage(page: number, total: number): number {
  return Math.min(Math.max(1, page), pageCountFor(total));
}

/** Case-insensitive substring match across the given fields. */
export function matchesQuery(
  query: string,
  fields: Array<string | undefined>,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle));
}

export interface PagedList<T> {
  query: string;
  setQuery: (query: string) => void;
  page: number;
  setPage: (page: number) => void;
  /** Rows on the current page, at most PAGE_SIZE. */
  pageItems: T[];
  /** Rows after search filtering. */
  total: number;
  /** Rows before search filtering. */
  unfilteredTotal: number;
  totalPages: number;
  /** 1-based index of the first shown row, 0 when nothing shows. */
  from: number;
  /** 1-based index of the last shown row, 0 when nothing shows. */
  to: number;
}

/**
 * Client-side paging for lists already in memory (the demo).
 * Live lists page on the contract instead and use ListControls
 * directly with the page they fetched.
 */
export function usePagedList<T>(
  items: T[],
  searchFields: (item: T) => Array<string | undefined>,
): PagedList<T> {
  const [query, setQueryState] = useState("");
  const [page, setPageState] = useState(1);

  const filtered = useMemo(
    () => items.filter((item) => matchesQuery(query, searchFields(item))),
    // searchFields is a fresh closure each render; items and query
    // are the real inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, query],
  );
  const total = filtered.length;
  const totalPages = pageCountFor(total);
  const safePage = clampPage(page, total);

  // Keep the stored page in range when rows are removed or a search
  // narrows the list, so the controls never point past the end.
  useEffect(() => {
    if (page !== safePage) setPageState(safePage);
  }, [page, safePage]);

  const start = (safePage - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(start, start + PAGE_SIZE);
  return {
    query,
    setQuery: (next: string) => {
      setQueryState(next);
      setPageState(1);
    },
    page: safePage,
    setPage: (next: number) => setPageState(clampPage(next, total)),
    pageItems,
    total,
    unfilteredTotal: items.length,
    totalPages,
    from: total === 0 ? 0 : start + 1,
    to: start + pageItems.length,
  };
}

/** Compact page numbers: 1, an ellipsis, around the current page, last. */
export function pageNumbers(
  page: number,
  totalPages: number,
): Array<number | "ellipsis"> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const wanted = [1, page - 1, page, page + 1, totalPages].filter(
    (n) => n >= 1 && n <= totalPages,
  );
  const unique = [...new Set(wanted)].sort((a, b) => a - b);
  const out: Array<number | "ellipsis"> = [];
  for (const n of unique) {
    if (out.length > 0) {
      const prev = out[out.length - 1];
      if (typeof prev === "number" && n - prev > 1) out.push("ellipsis");
    }
    out.push(n);
  }
  return out;
}

export interface ListControlsProps {
  /** Unique prefix for input ids and aria labels on this page. */
  idPrefix: string;
  /** Plural noun for the count line, for example "participants". */
  label: string;
  /** Singular noun, for example "participant". Defaults to label minus s. */
  labelSingular?: string;
  query: string;
  onQueryChange: (query: string) => void;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  /** Rows after search filtering. */
  total: number;
  /** Rows before search filtering. */
  unfilteredTotal: number;
  from: number;
  to: number;
  searchLabel: string;
  searchPlaceholder: string;
  /** Plain note under the search box, for example search limits. */
  hint?: string;
}

/**
 * Search box, plain count line and page buttons. Renders nothing
 * for a short list with no active search, so small challenges stay
 * clean. Once a search is typed it stays visible so it can be cleared.
 */
export function ListControls(props: ListControlsProps) {
  const {
    idPrefix,
    label,
    query,
    onQueryChange,
    page,
    totalPages,
    onPageChange,
    total,
    unfilteredTotal,
    from,
    to,
    searchLabel,
    searchPlaceholder,
    hint,
  } = props;
  const singular = props.labelSingular ?? label.replace(/s$/, "");
  const searching = query.trim() !== "";
  if (unfilteredTotal <= PAGE_SIZE && !searching) return null;

  const countLine =
    total === 0
      ? searching
        ? `No ${label} match your search.`
        : `0 ${label}.`
      : searching
        ? `${total} of ${unfilteredTotal} ${unfilteredTotal === 1 ? singular : label} match, showing ${from} to ${to}.`
        : `${total} ${total === 1 ? singular : label}, showing ${from} to ${to}.`;

  return (
    <div className="list-controls">
      <div className="list-search field">
        <label htmlFor={`${idPrefix}-search`}>{searchLabel}</label>
        <input
          id={`${idPrefix}-search`}
          type="search"
          value={query}
          maxLength={80}
          autoComplete="off"
          spellCheck={false}
          placeholder={searchPlaceholder}
          onChange={(e) => onQueryChange(e.target.value)}
        />
        {hint ? <p className="hint">{hint}</p> : null}
      </div>
      <p className="list-count" role="status" aria-live="polite">
        {countLine}
      </p>
      {totalPages > 1 && (
        <nav className="pagination" aria-label={`${label} pages`}>
          <button
            type="button"
            className="btn btn-ghost btn-small pagination-step"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            Previous
          </button>
          <span className="pagination-pages">
            {pageNumbers(page, totalPages).map((entry, i) =>
              entry === "ellipsis" ? (
                <span key={`ellipsis-${i}`} className="pagination-ellipsis" aria-hidden="true">
                  ...
                </span>
              ) : (
                <button
                  key={entry}
                  type="button"
                  className={`pagination-page${entry === page ? " pagination-page-current" : ""}`}
                  aria-current={entry === page ? "page" : undefined}
                  aria-label={`Page ${entry}`}
                  onClick={() => onPageChange(entry)}
                >
                  {entry}
                </button>
              ),
            )}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-small pagination-step"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </div>
  );
}
