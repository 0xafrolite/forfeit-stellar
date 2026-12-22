import type { Challenge } from "./forfeit";

export type ChallengeGroup = "active" | "upcoming" | "ended";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Start instant. Falls back to the legacy date-only field at 6:00am local. */
export function startAtOf(c: Challenge): Date | null {
  if (c.startAt) {
    const d = new Date(c.startAt);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (c.startDate) {
    const d = new Date(`${c.startDate}T06:00:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function endAtOf(c: Challenge): Date | null {
  const start = startAtOf(c);
  if (!start) return null;
  return new Date(start.getTime() + c.durationDays * DAY);
}

/** Which list a challenge belongs in right now. */
export function groupOf(c: Challenge, now: Date = new Date()): ChallengeGroup {
  if (c.status === "ended" || c.status === "settled") return "ended";
  const start = startAtOf(c);
  const end = endAtOf(c);
  if (start && now < start) return "upcoming";
  if (end && now >= end && c.status !== "active") return "ended";
  if (c.status === "open") return "upcoming";
  return "active";
}

export function isJoinOpen(c: Challenge, now: Date = new Date()): boolean {
  return groupOf(c, now) === "upcoming";
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/**
 * Human distance to an instant, e.g. "in 6 days", "in 5 hours",
 * "in 45 minutes", "2 days ago". Days at 48h or more, hours under
 * 48h, minutes under 1h.
 */
export function relativeDistance(target: Date, now: Date = new Date()): string {
  const diff = target.getTime() - now.getTime();
  const abs = Math.abs(diff);
  let amount: string;
  if (abs >= 48 * HOUR) amount = plural(Math.round(abs / DAY), "day");
  else if (abs >= HOUR) amount = plural(Math.max(1, Math.round(abs / HOUR)), "hour");
  else amount = plural(Math.max(1, Math.round(abs / (60 * 1000))), "minute");
  return diff >= 0 ? `in ${amount}` : `${amount} ago`;
}

export function formatClock(d: Date): string {
  return d
    .toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true })
    .replace(/\s/g, "")
    .toLowerCase();
}

/** Exact date and time in small text, e.g. "Mon 28 Dec, 6:00am". */
export function formatExact(d: Date): string {
  const date = d.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  return `${date}, ${formatClock(d)}`;
}

function isTomorrow(d: Date, now: Date): boolean {
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  return startOf(d) - startOf(now) === DAY;
}

/**
 * Plain timing line for cards and pages:
 * - Upcoming: "Starts in 6 days" / "Starts tomorrow at 6:00am" / "Starts in 5 hours"
 * - Active: "Started 2 days ago, ends in 5 days"
 * - Ended: "Ended 3 days ago"
 */
export function timingLine(c: Challenge, now: Date = new Date()): string {
  const start = startAtOf(c);
  const end = endAtOf(c);
  const group = groupOf(c, now);
  if (!start || !end) return "";
  if (group === "upcoming") {
    if (isTomorrow(start, now) && start.getTime() - now.getTime() >= 12 * HOUR) {
      return `Starts tomorrow at ${formatClock(start)}`;
    }
    return `Starts ${relativeDistance(start, now)}`;
  }
  if (group === "ended") {
    return `Ended ${relativeDistance(end, now)}`;
  }
  return `Started ${relativeDistance(start, now)}, ends ${relativeDistance(end, now)}`;
}

/** Value for a datetime-local input, in the user's local time. */
export function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Default start: tomorrow at 6:00am local. */
export function defaultStart(now: Date = new Date()): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 6, 0, 0, 0);
  return d;
}

export function localTimezoneLabel(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, " ");
  } catch {
    return "your local time";
  }
}
