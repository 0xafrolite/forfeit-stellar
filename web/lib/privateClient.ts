"use client";

// Client side of private challenge passwords. The password is sent
// to the app server over HTTPS to register or check it. It is
// never stored in the browser, except in session storage on the
// creator's own device so the share message can include it.

import { ensureProofToken } from "./proofClient";
import type { ConnectedWallet } from "./wallet";

const SHARE_KEY = "forfeit:private-share";

/**
 * True or false when the server answered, null when it could not
 * be reached. Null must never be treated as public: that would
 * drop the password gate exactly when the check failed.
 */
export async function fetchIsPrivate(id: bigint): Promise<boolean | null> {
  try {
    const res = await fetch(`/api/private?challengeId=${id.toString()}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { private?: boolean };
    return body.private === true;
  } catch {
    return null;
  }
}

export async function registerPrivate(
  wallet: ConnectedWallet,
  id: bigint,
  password: string,
): Promise<void> {
  const token = await ensureProofToken(wallet);
  const res = await fetch("/api/private", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      action: "register",
      challengeId: id.toString(),
      password,
    }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error || "Could not make the challenge private.");
  }
  try {
    window.sessionStorage.setItem(
      SHARE_KEY,
      JSON.stringify({ id: id.toString(), password }),
    );
  } catch {
    // Share text will just leave the password out.
  }
}

export async function verifyPrivatePassword(
  id: bigint,
  password: string,
): Promise<boolean> {
  const res = await fetch("/api/private", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "verify",
      challengeId: id.toString(),
      password,
    }),
  });
  if (res.status === 429) {
    throw new Error("Too many tries. Wait a minute and try again.");
  }
  if (!res.ok) return false;
  const body = (await res.json()) as { ok?: boolean };
  return body.ok === true;
}

/** Password the creator just set, for their share message only. */
export function creatorSharePassword(id: bigint): string {
  try {
    const raw = window.sessionStorage.getItem(SHARE_KEY);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as { id?: string; password?: string };
    return parsed.id === id.toString() && parsed.password
      ? parsed.password
      : "";
  } catch {
    return "";
  }
}
