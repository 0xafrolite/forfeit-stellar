import { NextRequest, NextResponse } from "next/server";
import {
  chainChallenge,
  chainCheckinHash,
  checkCodeInProof,
  cleanupExpired,
  dailyCodeHash,
  findDuplicate,
  isDisputed,
  isOnTime,
  isVideoKind,
  listProofMeta,
  MAX_PHOTO_BYTES,
  MAX_VIDEO_BYTES,
  proofImageDecodable,
  rateLimited,
  readProofSettings,
  saveProof,
  sha256Hex,
  sniffKind,
  verifyToken,
  type ProofChecks,
} from "../../../../lib/proofServer";
import { cleanText, isValidStellarAddress } from "../../../../lib/validate";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const participant = verifyToken(
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
  );
  if (!participant) {
    return NextResponse.json({ error: "Prove your wallet first." }, { status: 401 });
  }
  if (rateLimited(`upload:${participant}`, 20, 60_000)) {
    return NextResponse.json({ error: "Too many uploads. Wait a minute." }, { status: 429 });
  }
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const challengeIdRaw = String(form?.get("challengeId") ?? "");
  const period = Number(form?.get("period"));
  const description = cleanText(String(form?.get("description") ?? ""), 500);
  if (!(file instanceof File) || !/^\d{1,19}$/.test(challengeIdRaw)) {
    return NextResponse.json({ error: "Proof file missing." }, { status: 400 });
  }
  if (!Number.isInteger(period) || period < 0 || period > 10000) {
    return NextResponse.json({ error: "Bad period." }, { status: 400 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "That file is empty." }, { status: 400 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffKind(bytes.slice(0, 16));
  if (!kind) {
    return NextResponse.json(
      { error: "That is not a photo or video we can accept." },
      { status: 400 },
    );
  }
  if (isVideoKind(kind) && file.size > MAX_VIDEO_BYTES) {
    return NextResponse.json(
      { error: "That video is over 20MB. Pick a smaller one." },
      { status: 400 },
    );
  }
  if (!isVideoKind(kind) && file.size > MAX_PHOTO_BYTES) {
    return NextResponse.json(
      { error: "That photo is over 5MB. Pick a smaller one." },
      { status: 400 },
    );
  }
  if (!(await proofImageDecodable(bytes, kind))) {
    return NextResponse.json(
      { error: "That photo could not be read. Use a JPG or PNG photo." },
      { status: 400 },
    );
  }
  const hash = sha256Hex(bytes);
  const challengeId = BigInt(challengeIdRaw);
  // The photo is accepted only when its fingerprint matches the
  // check-in this wallet already submitted on-chain. Nobody can
  // store proof under another wallet or swap the photo later.
  const [challenge, onChainHash] = await Promise.all([
    chainChallenge(challengeId),
    chainCheckinHash(challengeId, participant, period),
  ]);
  if (!challenge) {
    return NextResponse.json({ error: "Challenge not found on testnet." }, { status: 404 });
  }
  if (!onChainHash || onChainHash !== hash) {
    return NextResponse.json(
      { error: "This photo does not match the proof fingerprint on-chain for that check-in." },
      { status: 409 },
    );
  }
  // The creator may have set photo only or video only proof.
  const settings = await readProofSettings(challengeIdRaw);
  if (settings.proofType === "photo" && isVideoKind(kind)) {
    return NextResponse.json(
      { error: "This challenge takes photo proof only. Upload a photo." },
      { status: 400 },
    );
  }
  if (settings.proofType === "video" && !isVideoKind(kind)) {
    return NextResponse.json(
      { error: "This challenge takes video proof only. Upload a video." },
      { status: 400 },
    );
  }
  await cleanupExpired();
  // Advisory legitimacy checks. None of them reject the upload:
  // duplicate file in this challenge, uploaded inside its period
  // window, and the daily code readable in the proof by OCR.
  const nowSecs = Math.floor(Date.now() / 1000);
  const existing = await listProofMeta(challengeIdRaw);
  const duplicateOf = findDuplicate(existing, { hash, participant, period });
  const codeCheck = await checkCodeInProof(bytes, kind, challengeIdRaw, period);
  const checks: ProofChecks = {
    codeStatus: codeCheck.status,
    codeHash: dailyCodeHash(challengeIdRaw, period),
    onTime: isOnTime(challenge, period, nowSecs),
    duplicate: Boolean(duplicateOf),
    ...(duplicateOf ? { duplicateOf } : {}),
    ...(codeCheck.confidence !== undefined
      ? { ocrConfidence: codeCheck.confidence }
      : {}),
  };
  // A re-upload of the same check-in keeps its flags.
  const prior = existing.find(
    (meta) => meta.participant === participant && meta.period === period,
  );
  const flags = prior?.flags ?? [];
  await saveProof(
    {
      challengeId: challengeIdRaw,
      participant,
      period,
      hash,
      kind,
      size: bytes.length,
      description,
      submittedAt: nowSecs,
      challengeEndTime: challenge.endTime,
      checks,
      flags,
      flagCount: flags.length,
      disputed: isDisputed(flags.length, challenge.participantCount),
    },
    bytes,
  );
  return NextResponse.json({ ok: true, hash, checks });
}
