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

export function hasCachedProofToken(address: string): boolean { return readToken(address) !== null; }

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

export type CodeStatusClient = "found" | "not_found" | "unsure";

export interface ProofChecksClient {
  codeStatus: CodeStatusClient;
  codeHash: string;
  onTime: boolean;
  duplicate: boolean;
  duplicateOf?: { participant: string; period: number };
  ocrConfidence?: number;
}

export type ProofTypeSettingClient = "photo" | "video" | "either";

export interface ProofSettingsClient {
  challengeId: string;
  proofType: ProofTypeSettingClient;
  publicToGroup: true;
  creator: string;
  updatedAt: number;
}

export type FlagReasonClient = "fake" | "reused" | "wrong" | "code_missing";

export async function uploadProofPhoto(args: {
  wallet: ConnectedWallet;
  challengeId: bigint;
  period: number;
  file: File;
  description: string;
}): Promise<{ checks: ProofChecksClient | null }> {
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
  const body = (await res.json().catch(() => null)) as
    | { checks?: ProofChecksClient }
    | null;
  return { checks: body?.checks ?? null };
}

export interface ProofMetaClient {
  kind: string;
  participant: string;
  period: number;
  hash: string;
  description: string;
  submittedAt: number;
  checks?: ProofChecksClient | null;
  flagCount?: number;
  flagReasons?: Partial<Record<FlagReasonClient, number>>;
  disputed?: boolean;
}

/** Daily code for a period, for example FORFEIT-4821. Group only. */
export async function fetchDailyCode(
  wallet: ConnectedWallet,
  challengeId: bigint,
  period: number,
): Promise<string> {
  const token = await ensureProofToken(wallet);
  const params = new URLSearchParams({
    challengeId: challengeId.toString(),
    period: String(period),
  });
  const res = await fetch(`/api/proof/code?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw await apiError(res, "Could not load the daily code.");
  const body = (await res.json()) as { code: string };
  return body.code;
}

export async function fetchProofSettings(
  wallet: ConnectedWallet,
  challengeId: bigint,
): Promise<ProofSettingsClient> {
  const token = await ensureProofToken(wallet);
  const res = await fetch(
    `/api/proof/settings?challengeId=${encodeURIComponent(challengeId.toString())}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw await apiError(res, "Could not load proof settings.");
  const body = (await res.json()) as { settings: ProofSettingsClient };
  return body.settings;
}

/** Creator only. The server checks the wallet against the chain. */
export async function saveProofSettings(
  wallet: ConnectedWallet,
  challengeId: bigint,
  proofType: ProofTypeSettingClient,
): Promise<ProofSettingsClient> {
  const token = await ensureProofToken(wallet);
  const res = await fetch("/api/proof/settings", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ challengeId: challengeId.toString(), proofType }),
  });
  if (!res.ok) throw await apiError(res, "Could not save proof settings.");
  const body = (await res.json()) as { settings: ProofSettingsClient };
  return body.settings;
}

/**
 * Flag another player's proof once, with a reason. This is the
 * off-chain record; disputing a confirmed check-in on-chain is a
 * separate contract call.
 */
export async function flagProof(
  wallet: ConnectedWallet,
  challengeId: bigint,
  participant: string,
  period: number,
  reason: FlagReasonClient,
): Promise<{ flagCount: number; disputed: boolean; threshold: number }> {
  const token = await ensureProofToken(wallet);
  const res = await fetch("/api/proof/flag", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      challengeId: challengeId.toString(),
      participant,
      period,
      reason,
    }),
  });
  if (!res.ok) throw await apiError(res, "Could not flag that proof.");
  return (await res.json()) as {
    flagCount: number;
    disputed: boolean;
    threshold: number;
  };
}

/** Referee only: uphold the proof and clear its flags. */
export async function resolveProofFlags(
  wallet: ConnectedWallet,
  challengeId: bigint,
  participant: string,
  period: number,
): Promise<void> {
  const token = await ensureProofToken(wallet);
  const res = await fetch("/api/proof/flag/resolve", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      challengeId: challengeId.toString(),
      participant,
      period,
    }),
  });
  if (!res.ok) throw await apiError(res, "Could not clear those flags.");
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

/**
 * Normalize a still photo before its fingerprint is taken.
 *
 * Phone cameras can produce very large JPEGs, EXIF-rotated photos,
 * HEIC and other formats that a referee browser may refuse to
 * decode, which showed up as a broken preview. Decoding here,
 * resizing to at most 1920px and re-encoding as JPEG means the
 * stored proof and its on-chain fingerprint are for a file every
 * browser can show. It also strips EXIF location data. Video and
 * GIF pass through unchanged. If this browser cannot decode the
 * photo at all, fail plainly before any check-in is sent.
 */
export async function normalizeProofPhoto(
  file: File,
  kind: string,
): Promise<File> {
  if (kind === "mp4" || kind === "mov" || kind === "webm" || kind === "gif") {
    return file;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(
      kind === "heic"
        ? "This browser cannot read HEIC photos. Share or save it as JPG, then upload that."
        : "That photo could not be read. Use a JPG or PNG photo.",
    );
  }
  try {
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("That photo could not be prepared. Try another one.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.86),
    );
    if (!blob) throw new Error("That photo could not be prepared. Try another one.");
    return new File([blob], "proof.jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}

/**
 * Fetch proof media as an object URL. Caller revokes it.
 *
 * The auth token travels in the Authorization header, which an
 * img tag cannot send, so the file is fetched here and handed to
 * the page as a blob URL. display=1 asks the server for its
 * browser-safe resized JPEG copy of a stored photo. Images are
 * decode-checked before the URL is returned, so the UI never
 * renders a broken-image icon: failures throw a plain error the
 * card can show with a retry button.
 */
export async function fetchProofImageUrl(
  wallet: ConnectedWallet,
  challengeId: bigint,
  participant: string,
  period: number,
  kind = "",
): Promise<string> {
  const token = await ensureProofToken(wallet);
  const params = new URLSearchParams({
    challengeId: challengeId.toString(),
    participant,
    period: String(period),
    display: "1",
  });
  const res = await fetch(`/api/proof/file?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw await apiError(res, "Could not load that proof photo.");
  const blob = await res.blob();
  if (blob.size === 0) throw new Error("That proof file is empty. Tap retry.");
  const url = URL.createObjectURL(blob);
  const isVideo =
    kind === "mp4" || kind === "mov" || kind === "webm" ||
    blob.type.startsWith("video/");
  if (!isVideo) {
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (!img.naturalWidth) throw new Error("decode");
    } catch {
      URL.revokeObjectURL(url);
      throw new Error(
        "That proof photo cannot be previewed in this browser. Ask the player to resubmit a JPG or PNG photo.",
      );
    }
  }
  return url;
}
