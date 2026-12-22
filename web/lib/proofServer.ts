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

import { spawn } from "node:child_process";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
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

export type CodeStatus = "found" | "not_found" | "unsure";

/**
 * Advisory auto-checks run at upload time. They never reject an
 * upload by themselves: the referee and the group still decide.
 * The expected daily code is never stored, only an HMAC of it, and
 * no OCR text is stored, only the status and confidence.
 */
export interface ProofChecks {
  codeStatus: CodeStatus;
  /** HMAC of the expected code for this period, "" if no secret. */
  codeHash: string;
  onTime: boolean;
  duplicate: boolean;
  duplicateOf?: { participant: string; period: number };
  ocrConfidence?: number;
}

export const FLAG_REASONS = ["fake", "reused", "wrong", "code_missing"] as const;
export type FlagReason = (typeof FLAG_REASONS)[number];

export interface ProofFlag {
  wallet: string;
  reason: FlagReason;
  at: number;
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
  checks?: ProofChecks;
  flags?: ProofFlag[];
  flagCount?: number;
  disputed?: boolean;
}

export type ProofTypeSetting = "photo" | "video" | "either";

export interface ProofSettings {
  challengeId: string;
  proofType: ProofTypeSetting;
  /** Proof is always visible to the whole challenge group. */
  publicToGroup: true;
  creator: string;
  updatedAt: number;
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
  startTime: number;
  endTime: number;
  periodSecs: number;
  numPeriods: number;
  participantCount: number;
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
      startTime: Number(raw.start_time ?? 0),
      endTime: Number(raw.end_time ?? 0),
      periodSecs: Number(raw.period_secs ?? 0),
      numPeriods: Number(raw.num_periods ?? 0),
      participantCount: Number(raw.participant_count ?? 0),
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
      if (!name.endsWith(".json") || name.startsWith("settings-")) continue;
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

// --- daily code --------------------------------------------------------
// Each period has a short code, for example FORFEIT-4821, that the
// participant writes on paper or holds up in the proof. The code is
// an HMAC of challenge id and period under PROOF_AUTH_SECRET, so
// nobody can guess a future period code without the secret, and the
// server stores only an HMAC of the expected code in proof checks.

export function dailyCode(
  challengeId: string | bigint,
  period: number,
): string | null {
  const secret = authSecret();
  if (!secret) return null;
  const digest = createHmac("sha256", secret)
    .update(`forfeit-daily-code|${challengeId.toString()}|${period}`)
    .digest();
  const digits = String(digest.readUInt32BE(0) % 10000).padStart(4, "0");
  return `FORFEIT-${digits}`;
}

export function dailyCodeHash(
  challengeId: string | bigint,
  period: number,
): string {
  const secret = authSecret();
  const code = dailyCode(challengeId, period);
  if (!secret || !code) return "";
  return createHmac("sha256", secret)
    .update(`forfeit-code-hash|${challengeId.toString()}|${period}|${code}`)
    .digest("hex");
}

// --- proof settings ----------------------------------------------------
// One small JSON file per challenge next to the proof files. The
// creator picks photo, video or either. Proof stays public to the
// whole group; there is no private mode.

function settingsPath(challengeId: string): string {
  return path.join(storageDir(), `settings-${challengeId}.json`);
}

export function defaultProofSettings(challengeId: string): ProofSettings {
  return {
    challengeId,
    proofType: "either",
    publicToGroup: true,
    creator: "",
    updatedAt: 0,
  };
}

export async function readProofSettings(
  challengeId: string,
): Promise<ProofSettings> {
  try {
    const raw = JSON.parse(
      await readFile(settingsPath(challengeId), "utf8"),
    ) as Partial<ProofSettings>;
    const proofType =
      raw.proofType === "photo" || raw.proofType === "video"
        ? raw.proofType
        : "either";
    return {
      challengeId,
      proofType,
      publicToGroup: true,
      creator: typeof raw.creator === "string" ? raw.creator : "",
      updatedAt: Number(raw.updatedAt ?? 0),
    };
  } catch {
    return defaultProofSettings(challengeId);
  }
}

export async function saveProofSettings(
  settings: ProofSettings,
): Promise<void> {
  await mkdir(storageDir(), { recursive: true });
  await writeFile(settingsPath(settings.challengeId), JSON.stringify(settings));
}

// --- flags and dispute threshold ---------------------------------------
// Off-chain flag record: participants flag a proof they think is
// fake, reused, wrong or missing the code. When flags reach the
// threshold the proof shows as disputed in the group feed. This is
// a record and a signal only. A confirmed check-in is disputed
// on-chain through the contract dispute call from the UI; this
// backend flag never moves money or changes a check-in by itself.
// The referee can uphold the proof here, which clears the flags.

export function disputeThreshold(participantCount: number): number {
  const n = Math.max(0, Math.floor(participantCount));
  if (n <= 2) return 1;
  return Math.min(10, Math.max(2, Math.ceil(n / 10)), n - 1);
}

export function isDisputed(flagCount: number, participantCount: number): boolean {
  return flagCount > 0 && flagCount >= disputeThreshold(participantCount);
}

export async function readProofMetaOnly(
  challengeId: string,
  participant: string,
  period: number,
): Promise<ProofMeta | null> {
  try {
    return JSON.parse(
      await readFile(
        path.join(storageDir(), `${proofBase({ challengeId, participant, period })}.json`),
        "utf8",
      ),
    ) as ProofMeta;
  } catch {
    return null;
  }
}

export async function writeProofMeta(meta: ProofMeta): Promise<void> {
  await mkdir(storageDir(), { recursive: true });
  await writeFile(
    path.join(storageDir(), `${proofBase(meta)}.json`),
    JSON.stringify(meta),
  );
}

/**
 * Shape sent to the group: checks, flag count, reason summary and
 * disputed state, without naming who flagged.
 */
export function publicProofMeta(meta: ProofMeta, participantCount: number) {
  const flags = meta.flags ?? [];
  const flagReasons: Partial<Record<FlagReason, number>> = {};
  for (const flag of flags) {
    flagReasons[flag.reason] = (flagReasons[flag.reason] ?? 0) + 1;
  }
  return {
    challengeId: meta.challengeId,
    participant: meta.participant,
    period: meta.period,
    hash: meta.hash,
    kind: meta.kind,
    size: meta.size,
    description: meta.description,
    submittedAt: meta.submittedAt,
    checks: meta.checks ?? null,
    flagCount: flags.length,
    flagReasons,
    disputed: isDisputed(flags.length, participantCount),
  };
}

// --- auto-checks: duplicate and on time --------------------------------

export function findDuplicate(
  existing: ProofMeta[],
  candidate: { hash: string; participant: string; period: number },
): { participant: string; period: number } | null {
  for (const meta of existing) {
    if (meta.hash !== candidate.hash) continue;
    // Same wallet, same period is a re-upload of the same proof.
    if (meta.participant === candidate.participant && meta.period === candidate.period)
      continue;
    return { participant: meta.participant, period: meta.period };
  }
  return null;
}

export function isOnTime(
  challenge: Pick<ChainChallenge, "startTime" | "endTime" | "periodSecs">,
  period: number,
  nowSecs: number,
): boolean {
  if (!challenge.startTime || !challenge.periodSecs) {
    return !challenge.endTime || nowSecs <= challenge.endTime;
  }
  const windowStart = challenge.startTime + period * challenge.periodSecs;
  const windowEnd = windowStart + challenge.periodSecs;
  return nowSecs >= windowStart && nowSecs < windowEnd;
}

// --- OCR code check ------------------------------------------------------
// tesseract.js in the Node server runtime. The worker is created
// once and reused; the English language file (about 5MB) downloads
// on first use and caches in the proof storage dir, so on Railway
// it persists on the volume. Every failure, timeout or missing
// tool degrades to "unsure". OCR never rejects an upload.
//
// Video frames come from ffmpeg when it is on the server. The
// Railway image is not guaranteed to ship ffmpeg, so when it is
// missing video proof simply gets codeStatus "unsure" and the
// group and referee judge it by eye, same as before this check.

const OCR_TIMEOUT_MS = 20_000;
const FFMPEG_TIMEOUT_MS = 8_000;

// Letters OCR commonly swaps for digits, and the reverse.
const OCR_DIGIT_CONFUSIONS: Record<string, string> = {
  O: "0", Q: "0", D: "0",
  I: "1", L: "1", "|": "1", "!": "1",
  Z: "2",
  A: "4",
  S: "5",
  $: "5",
  "§": "5",
  G: "6",
  "¢": "6",
  T: "7",
  B: "8",
};

/** Pure matcher, exported for tests. */
export function codeStatusFromOcrText(
  text: string,
  confidence: number,
  expectedDigits: string,
): CodeStatus {
  const compact = text.toUpperCase().replace(/[^A-Z0-9|!$§¢]/g, "");
  const mapped = [...compact]
    .map((ch) => OCR_DIGIT_CONFUSIONS[ch] ?? ch)
    .join("");
  if (mapped.includes(expectedDigits)) return "found";
  // Plenty of readable text and the code is not in it: not found.
  // Little text or low confidence: we cannot tell either way.
  if (compact.length >= 6 && confidence >= 40) return "not_found";
  return "unsure";
}

type OcrWorker = {
  recognize: (
    image: Buffer,
  ) => Promise<{ data: { text: string; confidence: number } }>;
};

let ocrWorkerPromise: Promise<OcrWorker> | null = null;

function getOcrWorker(): Promise<OcrWorker> {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = (async () => {
      const cachePath = path.join(storageDir(), ".tessdata");
      await mkdir(cachePath, { recursive: true });
      // Dynamic import keeps the OCR engine out of every route
      // bundle and lets the server load it from node_modules.
      const mod = (await import("tesseract.js")) as unknown as {
        createWorker: (
          lang: string,
          oem: number,
          options: Record<string, unknown>,
        ) => Promise<OcrWorker>;
        default?: {
          createWorker: (
            lang: string,
            oem: number,
            options: Record<string, unknown>,
          ) => Promise<OcrWorker>;
        };
      };
      const createWorker = mod.createWorker ?? mod.default?.createWorker;
      if (!createWorker) throw new Error("OCR engine unavailable");
      return createWorker("eng", 1, { cachePath, logger: () => {} });
    })();
    // A failed start (for example no network for the language
    // file) should retry on the next upload, not stick forever.
    ocrWorkerPromise.catch(() => {
      ocrWorkerPromise = null;
    });
  }
  return ocrWorkerPromise;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("timeout")), ms),
    ),
  ]);
}

async function ocrImage(
  png: Buffer,
  expectedDigits: string,
): Promise<{ status: CodeStatus; confidence?: number }> {
  const worker = await getOcrWorker();
  const { data } = await worker.recognize(png);
  return {
    status: codeStatusFromOcrText(data.text ?? "", data.confidence ?? 0, expectedDigits),
    confidence: Math.round(data.confidence ?? 0),
  };
}

async function preprocessForOcr(bytes: Uint8Array): Promise<Buffer> {
  return sharp(Buffer.from(bytes), { failOn: "error" })
    .rotate()
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: false })
    .grayscale()
    .normalize()
    .png()
    .toBuffer();
}

function runTool(
  cmd: string,
  args: string[],
  timeoutMs: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("timeout"));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 16 * 1024 * 1024) {
        child.kill("SIGKILL");
        reject(new Error("frame too large"));
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
      else reject(new Error(`${cmd} exited ${code}`));
    });
  });
}

async function videoFrames(bytes: Uint8Array, kind: string): Promise<Buffer[]> {
  const tmpFile = path.join(
    os.tmpdir(),
    `forfeit-proof-${randomUUID()}.${KIND_EXT[kind] ?? "mp4"}`,
  );
  try {
    await writeFile(tmpFile, bytes);
    let duration = 0;
    try {
      const probe = await runTool(
        "ffprobe",
        ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", tmpFile],
        FFMPEG_TIMEOUT_MS,
      );
      duration = Number(probe.toString("utf8").trim()) || 0;
    } catch {
      duration = 0;
    }
    const seeks = [1];
    if (duration > 4) seeks.push(Math.floor(duration / 2));
    const frames: Buffer[] = [];
    for (const seek of seeks) {
      try {
        const frame = await runTool(
          "ffmpeg",
          [
            "-v", "error",
            "-ss", String(seek),
            "-i", tmpFile,
            "-frames:v", "1",
            "-f", "image2pipe",
            "-vcodec", "png",
            "pipe:1",
          ],
          FFMPEG_TIMEOUT_MS,
        );
        frames.push(frame);
      } catch {
        // One frame may fail on a short clip; try the next seek.
      }
    }
    return frames;
  } finally {
    await rm(tmpFile, { force: true }).catch(() => {});
  }
}

/**
 * Check the daily code digits appear in the proof. Advisory only:
 * any error, timeout, undecodable file or missing ffmpeg returns
 * "unsure" and the upload still goes through.
 */
export async function checkCodeInProof(
  bytes: Uint8Array,
  kind: string,
  challengeId: string,
  period: number,
): Promise<{ status: CodeStatus; confidence?: number }> {
  const code = dailyCode(challengeId, period);
  if (!code) return { status: "unsure" };
  const expectedDigits = code.slice("FORFEIT-".length);
  try {
    return await withTimeout(
      (async () => {
        if (isVideoKind(kind)) {
          const frames = await videoFrames(bytes, kind);
          if (!frames.length) return { status: "unsure" as CodeStatus };
          let best: { status: CodeStatus; confidence?: number } = {
            status: "unsure",
          };
          for (const frame of frames) {
            const result = await ocrImage(await preprocessForOcr(frame), expectedDigits);
            if (result.status === "found") return result;
            if (result.status === "not_found") best = result;
            else if (best.status === "unsure") best = result;
          }
          return best;
        }
        return ocrImage(await preprocessForOcr(bytes), expectedDigits);
      })(),
      OCR_TIMEOUT_MS,
    );
  } catch {
    return { status: "unsure" };
  }
}
