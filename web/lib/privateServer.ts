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
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
  await writeFile(filePath(), JSON.stringify(all));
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

export async function registerPrivateChallenge(
  challengeId: string,
  creator: string,
  password: string,
): Promise<void> {
  const salt = randomBytes(16);
  const hash = await hashPassword(password, salt);
  const all = await readAll();
  all[challengeId] = {
    challengeId,
    creator,
    salt: salt.toString("hex"),
    hash: hash.toString("hex"),
    createdAt: Math.floor(Date.now() / 1000),
  };
  await writeAll(all);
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
