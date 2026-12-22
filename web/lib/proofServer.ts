import "server-only";

// Live proof photo storage, server side only.
//
// Photos live on a Railway volume (PROOF_STORAGE_DIR, /data/proofs
// in production). Only the SHA-256 fingerprint goes on-chain, as
// before. A photo is accepted only when its fingerprint matches
// the check-in the participant already submitted on-chain, and
// only the referee or a challenge participant, proven by a wallet
// signature, can fetch it. Files delete 24 hours after the
// challenge ends (lazy cleanup on every proof request).

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  Address,
  Transaction,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
  Account,
} from "@stellar/stellar-sdk";
import sharp from "sharp";
import { CHARITY_WALLET, TESTNET_CONTRACT } from "./onchain";
import { isValidStellarAddress } from "./validate";

export const MAX_PROOF_BYTES = 20 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
export const isVideoKind = (kind: string) =>
  kind === "mp4" || kind === "mov" || kind === "webm";
const RPC_URL = "https://soroban-testnet.stellar.org";
const server = new rpc.Server(RPC_URL);

export function storageDir(): string {
  return (
    process.env.PROOF_STORAGE_DIR ||
    path.join(process.cwd(), ".proof-data")
  );
}

function authSecret(): string | null {
  const secret = process.env.PROOF_AUTH_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (process.env.NODE_ENV !== "production") return "dev-only-proof-secret-change-me-32chars";
  return null;
}

export interface ProofMeta {
  challengeId: string;
  participant: string;
  period: number;
  hash: string;
  kind: string;
  size: number;
  description: string;
  submittedAt: number;
  challengeEndTime: number;
}

const KIND_EXT: Record<string, string> = {
  jpeg: "jpg",
  png: "png",
  gif: "gif",
  webp: "webp",
  heic: "heic",
  avif: "avif",
  mp4: "mp4",
  mov: "mov",
  webm: "webm",
};
export const KIND_MIME: Record<string, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  avif: "image/avif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

/** Magic-byte sniffing, same rules as the client. SVG rejected. */
export function sniffKind(head: Uint8Array): string | null {
  const starts = (bytes: number[], offset = 0) =>
    bytes.every((b, i) => head[offset + i] === b);
  const ascii = (text: string, offset = 0) =>
    [...text].every((ch, i) => head[offset + i] === ch.charCodeAt(0));
  if (starts([0xff, 0xd8, 0xff])) return "jpeg";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (ascii("GIF87a") || ascii("GIF89a")) return "gif";
  if (ascii("RIFF") && ascii("WEBP", 8)) return "webp";
  if (ascii("ftyp", 4)) {
    const brand = String.fromCharCode(...head.slice(8, 12));
    if (["heic", "heix", "hevc", "heim", "heis", "mif1", "mif2", "msf1"].includes(brand))
      return "heic";
    if (brand === "avif" || brand === "avis") return "avif";
    if (brand === "qt  ") return "mov";
    if (
      ["isom", "iso2", "iso5", "mp41", "mp42", "avc1", "dash", "M4V ", "mmp4"].includes(brand)
    )
      return "mp4";
  }
  if (starts([0x1a, 0x45, 0xdf, 0xa3])) return "webm";
  return null;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Browser-safe display copy of a stored proof photo.
 *
 * The original bytes stay untouched in storage and still match the
 * on-chain fingerprint. Viewing uses a rotated, resized JPEG so a
 * very large phone photo, an EXIF-rotated photo, or a format the
 * referee browser cannot decode does not become a broken image.
 * GIF and video are served as stored. HEIC may still fail here on
 * builds without an HEVC decoder; the client normalizes new HEIC
 * uploads to JPEG before check-in where the browser can decode it,
 * and the API returns a plain error instead of broken bytes.
 */
export async function displayProof(
  bytes: Buffer,
  kind: string,
): Promise<{ bytes: Buffer; mime: string; ext: string } | null> {
  if (isVideoKind(kind) || kind === "gif") {
    return { bytes, mime: KIND_MIME[kind] ?? "application/octet-stream", ext: KIND_EXT[kind] ?? "bin" };
  }
  try {
    const out = await sharp(bytes, { failOn: "error" })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer();
    return { bytes: out, mime: "image/jpeg", ext: "jpg" };
  } catch {
    return null;
  }
}

/** True when an uploaded still image can be decoded for display. */
export async function proofImageDecodable(
  bytes: Uint8Array,
  kind: string,
): Promise<boolean> {
  if (isVideoKind(kind)) return true;
  // HEIC is normalized client-side when possible. Some server
  // builds cannot decode HEVC, so do not reject a stored HEIC
  // solely because this server cannot make its display copy.
  if (kind === "heic") return true;
  try {
    const meta = await sharp(Buffer.from(bytes), { failOn: "error" }).metadata();
    return Boolean(meta.width && meta.height);
  } catch {
    return false;
  }
}

// --- wallet signature auth -------------------------------------------
// The wallet signs a throwaway transaction carrying a manageData
// operation with a short-lived nonce. Nothing is submitted to the
// network; the signature alone proves the wallet. The server then
// issues a 30 minute HMAC token bound to that address.

const AUTH_WINDOW_SECS = 300;
const TOKEN_TTL_SECS = 1800;

function authNonce(address: string, exp: number): string {
  const secret = authSecret();
  if (!secret) return "";
  return createHmac("sha256", secret)
    .update(`proof-auth|${address}|${exp}`)
    .digest("hex")
    .slice(0, 32);
}

export function buildAuthChallenge(address: string): { xdr: string; expiresAt: number } | null {
  if (!authSecret() || !isValidStellarAddress(address)) return null;
  const exp = Math.floor(Date.now() / 1000) + AUTH_WINDOW_SECS;
  const value = `forfeit-proof|${exp}|${authNonce(address, exp)}`;
  const tx = new TransactionBuilder(new Account(address, "0"), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.manageData({ name: "forfeit-proof-auth", value }),
    )
    .setTimeout(AUTH_WINDOW_SECS)
    .build();
  return { xdr: tx.toXDR(), expiresAt: exp };
}

export function verifyAuthSignature(
  address: string,
  signedXdr: string,
): string | null {
  const secret = authSecret();
  if (!secret || !isValidStellarAddress(address)) return null;
  let tx;
  try {
    tx = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET);
  } catch {
    return null;
  }
  if (!(tx instanceof Transaction) || tx.source !== address) return null;
  const op = tx.operations.find(
    (o) => o.type === "manageData" && o.name === "forfeit-proof-auth",
  ) as { value?: Buffer } | undefined;
  if (!op?.value) return null;
  const parts = Buffer.from(op.value).toString("utf8").split("|");
  if (parts.length !== 3 || parts[0] !== "forfeit-proof") return null;
  const exp = Number(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(exp) || exp < now || exp > now + AUTH_WINDOW_SECS + 60)
    return null;
  const expected = authNonce(address, exp);
  const given = Buffer.from(parts[2]);
  const want = Buffer.from(expected);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  const keypair = Keypair.fromPublicKey(address);
  const hash = tx.hash();
  const signed = tx.signatures.some((sig) => {
    try {
      return keypair.verify(hash, sig.signature);
    } catch {
      return false;
    }
  });
  if (!signed) return null;
  const tokenExp = now + TOKEN_TTL_SECS;
  const payload = Buffer.from(
    JSON.stringify({ address, exp: tokenExp }),
  ).toString("base64url");
  const mac = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

export function verifyToken(token: string | null): string | null {
  const secret = authSecret();
  if (!secret || !token) return null;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return null;
  const want = createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(mac);
  const b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as { address?: string; exp?: number };
    if (!isValidStellarAddress(parsed.address)) return null;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed.address;
  } catch {
    return null;
  }
}

// --- on-chain reads ---------------------------------------------------

async function simulateRead(fn: string, args: xdr.ScVal[]): Promise<unknown> {
  const account = await server.getAccount(CHARITY_WALLET);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(new Contract(TESTNET_CONTRACT).call(fn, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

const u64 = (n: bigint) => xdr.ScVal.scvU64(xdr.Uint64.fromString(n.toString()));
const u32 = (n: number) => xdr.ScVal.scvU32(n);
const addr = (pub: string) => new Address(pub).toScVal();

export interface ChainChallenge {
  referee: string;
  creator: string;
  endTime: number;
}

export async function chainChallenge(id: bigint): Promise<ChainChallenge | null> {
  try {
    const raw = (await simulateRead("get_challenge", [u64(id)])) as Record<
      string,
      unknown
    > | null;
    if (!raw) return null;
    return {
      referee: isValidStellarAddress(raw.referee) ? raw.referee : "",
      creator: isValidStellarAddress(raw.creator) ? raw.creator : "",
      endTime: Number(raw.end_time ?? 0),
    };
  } catch {
    return null;
  }
}

export async function chainCheckinHash(
  id: bigint,
  participant: string,
  period: number,
): Promise<string | null> {
  try {
    const raw = (await simulateRead("get_checkin", [
      u64(id),
      addr(participant),
      u32(period),
    ])) as Record<string, unknown> | null;
    if (!raw) return null;
    const bytes = raw.proof_hash as Uint8Array | undefined;
    if (!bytes) return null;
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

export async function chainIsParticipant(
  id: bigint,
  address: string,
): Promise<boolean> {
  try {
    const raw = await simulateRead("get_participant", [u64(id), addr(address)]);
    return Boolean(raw);
  } catch {
    return false;
  }
}

/** Referee, creator or any participant may view group proof. */
export async function canViewProof(
  id: bigint,
  requester: string,
): Promise<ChainChallenge | null> {
  const challenge = await chainChallenge(id);
  if (!challenge) return null;
  if (requester === challenge.referee || requester === challenge.creator)
    return challenge;
  return (await chainIsParticipant(id, requester)) ? challenge : null;
}

// --- file storage ------------------------------------------------------

function proofBase(meta: Pick<ProofMeta, "challengeId" | "participant" | "period">): string {
  // Every part is validated before it reaches here: numeric id,
  // StrKey address, small integer period. No path traversal.
  return `${meta.challengeId}-${meta.participant}-${meta.period}`;
}

export async function cleanupExpired(): Promise<number> {
  const dir = storageDir();
  let removed = 0;
  try {
    const names = await readdir(dir);
    const now = Math.floor(Date.now() / 1000);
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const meta = JSON.parse(
          await readFile(path.join(dir, name), "utf8"),
        ) as ProofMeta;
        if (meta.challengeEndTime + 24 * 3600 < now) {
          await rm(path.join(dir, name), { force: true });
          await rm(
            path.join(dir, `${proofBase(meta)}.${KIND_EXT[meta.kind] ?? "bin"}`),
            { force: true },
          );
          removed++;
        }
      } catch {
        // Skip unreadable entries, cleanup retries next request.
      }
    }
  } catch {
    // Directory may not exist yet.
  }
  return removed;
}

export async function saveProof(
  meta: ProofMeta,
  bytes: Uint8Array,
): Promise<void> {
  const dir = storageDir();
  await mkdir(dir, { recursive: true });
  const base = proofBase(meta);
  await writeFile(path.join(dir, `${base}.${KIND_EXT[meta.kind]}`), bytes);
  await writeFile(path.join(dir, `${base}.json`), JSON.stringify(meta));
}

export async function readProof(
  challengeId: string,
  participant: string,
  period: number,
): Promise<{ meta: ProofMeta; bytes: Buffer } | null> {
  const dir = storageDir();
  const base = proofBase({ challengeId, participant, period });
  try {
    const meta = JSON.parse(
      await readFile(path.join(dir, `${base}.json`), "utf8"),
    ) as ProofMeta;
    if (meta.challengeEndTime + 24 * 3600 < Math.floor(Date.now() / 1000)) {
      await cleanupExpired();
      return null;
    }
    const bytes = await readFile(
      path.join(dir, `${base}.${KIND_EXT[meta.kind] ?? "bin"}`),
    );
    return { meta, bytes };
  } catch {
    return null;
  }
}

export async function listProofMeta(challengeId: string): Promise<ProofMeta[]> {
  const dir = storageDir();
  const out: ProofMeta[] = [];
  try {
    const names = await readdir(dir);
    for (const name of names) {
      if (!name.startsWith(`${challengeId}-`) || !name.endsWith(".json")) continue;
      try {
        out.push(
          JSON.parse(await readFile(path.join(dir, name), "utf8")) as ProofMeta,
        );
      } catch {
        // Skip unreadable entries.
      }
    }
  } catch {
    // No proofs stored yet.
  }
  return out.sort((a, b) => a.submittedAt - b.submittedAt);
}

// Basic in-memory rate limit per key, resets on redeploy.
const hits = new Map<string, { count: number; resetAt: number }>();
export function rateLimited(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.resetAt < now) {
    hits.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count++;
  return entry.count > limit;
}
