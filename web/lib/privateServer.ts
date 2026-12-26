import "server-only";

// Private challenge passwords, server side only.
//
// A creator can make a live challenge private: it is hidden from
// the public Challenges list, and joining through the app needs
// the password, even with the direct link. The password itself is
// never stored. Only a scrypt hash with a random salt is kept, on
// the same server volume as proof media, and it never goes
// on-chain.
//
// Honest limit: enforcement lives in this app and its API, not in
// the Soroban contract. The contract is public, so a determined
// person who calls the contract directly, outside the app, could
// still join. Their stake and the payout rules are unchanged
// either way. This is documented in SECURITY.md.

import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { storageDir } from "./proofServer";

interface PrivateRecord {
  challengeId: string;
  creator: string;
  salt: string;
  hash: string;
  createdAt: number;
}

const filePath = () => path.join(storageDir(), "private-challenges.json");

async function readAll(): Promise<Record<string, PrivateRecord>> {
  try {
    const raw = JSON.parse(await readFile(filePath(), "utf8")) as Record<
      string,
      PrivateRecord
    >;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

async function writeAll(all: Record<string, PrivateRecord>): Promise<void> {
  await mkdir(storageDir(), { recursive: true });
  // Write to a temp file, then rename over the real one. A crash
  // mid-write can never leave a truncated file behind, which
  // readAll would treat as "no private challenges" and quietly
  // make every private challenge public.
  const tmp = `${filePath()}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(all));
  await rename(tmp, filePath());
}

// Registrations are read-modify-write on one shared file, so they
// must run one at a time inside this process. Without the queue,
// two creators registering in the same moment overwrite each
// other and one private challenge silently becomes public again
// (audit 26 Dec 2026: 16 of 20 parallel registrations were lost).
let writeQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(work, work);
  writeQueue = run.catch(() => undefined);
  return run;
}

function hashPassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export const isValidJoinPassword = (password: unknown): password is string =>
  typeof password === "string" &&
  password.length >= 4 &&
  password.length <= 64;

/**
 * Register once. Returns false when the challenge is already
 * private, checked inside the write queue so two registrations
 * for the same challenge cannot both win.
 */
export async function registerPrivateChallenge(
  challengeId: string,
  creator: string,
  password: string,
): Promise<boolean> {
  const salt = randomBytes(16);
  const hash = await hashPassword(password, salt);
  return serialized(async () => {
    const all = await readAll();
    if (all[challengeId]) return false;
    all[challengeId] = {
      challengeId,
      creator,
      salt: salt.toString("hex"),
      hash: hash.toString("hex"),
      createdAt: Math.floor(Date.now() / 1000),
    };
    await writeAll(all);
    return true;
  });
}

export async function isPrivateChallenge(
  challengeId: string,
): Promise<boolean> {
  const all = await readAll();
  return Boolean(all[challengeId]);
}

export async function privateChallengeIds(): Promise<Set<string>> {
  return new Set(Object.keys(await readAll()));
}

export async function verifyJoinPassword(
  challengeId: string,
  password: string,
): Promise<boolean> {
  const record = (await readAll())[challengeId];
  if (!record) return false;
  const derived = await hashPassword(
    password,
    Buffer.from(record.salt, "hex"),
  );
  const want = Buffer.from(record.hash, "hex");
  return derived.length === want.length && timingSafeEqual(derived, want);
}
