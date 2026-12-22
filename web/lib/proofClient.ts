"use client";

// Client side of live proof photo storage. The wallet signs a
// throwaway transaction to prove ownership (nothing is submitted
// to the network), the server returns a 30 minute token, and proof
// photos upload and fetch with that token. Only the referee and
// challenge group can fetch a photo.

import { signWithWallet, type ConnectedWallet } from "./wallet";

const TOKEN_KEY = "forfeit:proof-token";

interface StoredToken {
  address: string;
  token: string;
  exp: number;
}

function readToken(address: string): string | null {
  try {
    const raw = window.sessionStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredToken;
    if (parsed.address !== address) return null;
    if (parsed.exp < Math.floor(Date.now() / 1000) + 30) return null;
    return parsed.token;
  } catch {
    return null;
  }
}

async function apiError(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return new Error(body?.error || fallback);
}

export async function ensureProofToken(wallet: ConnectedWallet): Promise<string> {
  const cached = readToken(wallet.address);
  if (cached) return cached;
  const challengeRes = await fetch("/api/proof/auth/challenge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: wallet.address }),
  });
  if (!challengeRes.ok) throw await apiError(challengeRes, "Proof storage is not ready.");
  const challenge = (await challengeRes.json()) as { xdr: string };
  const signedXdr = await signWithWallet(challenge.xdr, wallet.address);
  const authRes = await fetch("/api/proof/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: wallet.address, signedXdr }),
  });
  if (!authRes.ok) throw await apiError(authRes, "Wallet proof failed. Try again.");
  const { token } = (await authRes.json()) as { token: string };
  try {
    window.sessionStorage.setItem(
      TOKEN_KEY,
      JSON.stringify({
        address: wallet.address,
        token,
        exp: Math.floor(Date.now() / 1000) + 1700,
      } satisfies StoredToken),
    );
  } catch {
    // Session storage blocked: token still works for this call.
  }
  return token;
}

export async function uploadProofPhoto(args: {
  wallet: ConnectedWallet;
  challengeId: bigint;
  period: number;
  file: File;
  description: string;
}): Promise<void> {
  const token = await ensureProofToken(args.wallet);
  const form = new FormData();
  form.set("file", args.file);
  form.set("challengeId", args.challengeId.toString());
  form.set("period", String(args.period));
  form.set("description", args.description);
  const res = await fetch("/api/proof/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) throw await apiError(res, "Photo upload failed. Try again.");
}

export interface ProofMetaClient {
  kind: string;
  participant: string;
  period: number;
  hash: string;
  description: string;
  submittedAt: number;
}

export async function fetchProofMeta(
  wallet: ConnectedWallet,
  challengeId: bigint,
): Promise<ProofMetaClient[]> {
  const token = await ensureProofToken(wallet);
  const res = await fetch(
    `/api/proof/meta?challengeId=${encodeURIComponent(challengeId.toString())}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw await apiError(res, "Could not load proof photos.");
  const body = (await res.json()) as { proofs: ProofMetaClient[] };
  return body.proofs;
}

/** Fetch a proof photo as an object URL. Caller revokes it. */
export async function fetchProofImageUrl(
  wallet: ConnectedWallet,
  challengeId: bigint,
  participant: string,
  period: number,
): Promise<string> {
  const token = await ensureProofToken(wallet);
  const params = new URLSearchParams({
    challengeId: challengeId.toString(),
    participant,
    period: String(period),
  });
  const res = await fetch(`/api/proof/file?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw await apiError(res, "Could not load that proof photo.");
  return URL.createObjectURL(await res.blob());
}
