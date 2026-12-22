import { NextRequest, NextResponse } from "next/server";
import {
  canViewProof,
  chainChallenge,
  rateLimited,
  readProofSettings,
  saveProofSettings,
  verifyToken,
  type ProofTypeSetting,
} from "../../../../lib/proofServer";

export const runtime = "nodejs";

// Proof type setting per challenge: photo, video or either. Proof
// is always public to the whole group. Only the on-chain creator
// can change it; the group and referee can read it.

function requesterOf(req: NextRequest): string | null {
  return verifyToken(
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
  );
}

export async function GET(req: NextRequest) {
  const requester = requesterOf(req);
  if (!requester) {
    return NextResponse.json({ error: "Prove your wallet first." }, { status: 401 });
  }
  const challengeIdRaw = req.nextUrl.searchParams.get("challengeId") ?? "";
  if (!/^\d{1,19}$/.test(challengeIdRaw)) {
    return NextResponse.json({ error: "Bad challenge." }, { status: 400 });
  }
  const allowed = await canViewProof(BigInt(challengeIdRaw), requester);
  if (!allowed) {
    return NextResponse.json(
      { error: "Only the referee and challenge group can see proof settings." },
      { status: 403 },
    );
  }
  const settings = await readProofSettings(challengeIdRaw);
  return NextResponse.json({ settings });
}

export async function POST(req: NextRequest) {
  const requester = requesterOf(req);
  if (!requester) {
    return NextResponse.json({ error: "Prove your wallet first." }, { status: 401 });
  }
  if (rateLimited(`settings:${requester}`, 20, 60_000)) {
    return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  }
  const body = (await req.json().catch(() => null)) as
    | { challengeId?: string; proofType?: string }
    | null;
  const challengeIdRaw = String(body?.challengeId ?? "");
  const proofType = body?.proofType;
  if (!/^\d{1,19}$/.test(challengeIdRaw)) {
    return NextResponse.json({ error: "Bad challenge." }, { status: 400 });
  }
  if (proofType !== "photo" && proofType !== "video" && proofType !== "either") {
    return NextResponse.json(
      { error: "Pick photo, video or either for proof." },
      { status: 400 },
    );
  }
  const challenge = await chainChallenge(BigInt(challengeIdRaw));
  if (!challenge) {
    return NextResponse.json({ error: "Challenge not found on testnet." }, { status: 404 });
  }
  if (requester !== challenge.creator) {
    return NextResponse.json(
      { error: "Only the challenge creator can change proof settings." },
      { status: 403 },
    );
  }
  const settings = {
    challengeId: challengeIdRaw,
    proofType: proofType as ProofTypeSetting,
    publicToGroup: true as const,
    creator: requester,
    updatedAt: Math.floor(Date.now() / 1000),
  };
  await saveProofSettings(settings);
  return NextResponse.json({ ok: true, settings });
}
