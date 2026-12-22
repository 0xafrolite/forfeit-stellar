"use client";

import { useState } from "react";
import type { Participant } from "../lib/forfeit";
import { confirmedCount } from "../lib/forfeit";

const AVATAR_HUES = [140, 32, 210, 18, 96, 262, 45, 180];

export function avatarHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_HUES[h % AVATAR_HUES.length];
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Initials avatar, deterministic colour per name, no external images. */
export function Avatar({
  name,
  size = "md",
  dimmed = false,
}: {
  name: string;
  size?: "xs" | "sm" | "md" | "lg";
  dimmed?: boolean;
}) {
  const hue = avatarHue(name);
  return (
    <span
      className={`avatar avatar-${size}${dimmed ? " avatar-dimmed" : ""}`}
      style={{
        background: `hsl(${hue} 38% 84%)`,
      }}
      aria-hidden="true"
      title={name}
    >
      {initials(name)}
    </span>
  );
}

/** Current consecutive confirmed streak ending at the latest confirmed day. */
export function currentStreak(p: Participant): number {
  let best = 0;
  let run = 0;
  for (const d of p.days) {
    if (d === "confirmed") {
      run += 1;
      best = Math.max(best, run);
    } else if (d === "missed" || d === "rejected") {
      run = 0;
    }
  }
  return p.status === "failed" ? best : run || best;
}

export function StreakFlame({ participant }: { participant: Participant }) {
  const streak = currentStreak(participant);
  const confirmed = confirmedCount(participant);
  if (confirmed === 0) {
    return <span className="flame flame-cold" title="No confirmed check-ins yet">○ 0</span>;
  }
  return (
    <span
      className={`flame${participant.status === "failed" ? " flame-out" : ""}`}
      title={
        participant.status === "failed"
          ? `Best streak ${streak}, then they flaked`
          : `${streak}-day confirmed streak`
      }
      aria-label={`${streak} day streak`}
    >
      <span aria-hidden="true">🔥</span> {streak}
    </span>
  );
}

export function AvatarStack({ participants }: { participants: Participant[] }) {
  if (participants.length === 0) {
    return <span className="avatar-stack-empty">No one in yet, be first</span>;
  }
  return (
    <span className="avatar-stack" aria-label={`${participants.length} participants: ${participants.slice(0, 6).map((p) => p.name).join(", ")}${participants.length > 6 ? ` and ${participants.length - 6} more` : ""}`}>
      {participants.slice(0, 6).map((p) => (
        <Avatar key={p.id} name={p.name} size="sm" dimmed={p.status === "failed"} />
      ))}
      {participants.length > 6 && (
        <span className="avatar avatar-sm avatar-more" aria-hidden="true">
          +{participants.length - 6}
        </span>
      )}
    </span>
  );
}

/** Copy invite link (Web Share API when available, clipboard fallback). */
export function ShareButton({
  title,
  text,
  className = "btn btn-ghost btn-small",
  label = "Copy invite link",
  url,
}: {
  title: string;
  text: string;
  className?: string;
  label?: string;
  url?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function onShare() {
    const shareUrl = url ?? window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title, text, url: shareUrl });
        return;
      }
      throw new Error("no web share");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      try {
        await navigator.clipboard.writeText(`${text} ${shareUrl}`);
        setState("copied");
      } catch {
        setState("failed");
      }
      window.setTimeout(() => setState("idle"), 2600);
    }
  }

  return (
    <button type="button" className={className} onClick={onShare} aria-live="polite">
      {state === "copied"
        ? "✓ Copied"
        : state === "failed"
          ? "Copy failed, copy the URL above"
          : `🔗 ${label}`}
    </button>
  );
}
