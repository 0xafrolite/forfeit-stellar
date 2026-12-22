import { NextRequest, NextResponse } from "next/server";
import {
  canViewProof,
  cleanupExpired,
  disputeThreshold,
  listProofMeta,
  publicProofMeta,
  readProofSettings,
  verifyToken,
} from "../../../../lib/proofServer";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const requester = verifyToken(
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
  );
  if (!requester) {
    return NextResponse.json({ error: "Prove your wallet first." }, { status: 401 });
  }
  const challengeIdRaw = req.nextUrl.searchParams.get("challengeId") ?? "";
  if (!/^\d{1,19}$/.test(challengeIdRaw)) {
    return NextResponse.json({ error: "Bad challenge." }, { status: 400 });
  }
  await cleanupExpired();
  const allowed = await canViewProof(BigInt(challengeIdRaw), requester);
  if (!allowed) {
    return NextResponse.json(
      { error: "Only the referee and challenge group can see proof." },
      { status: 403 },
    );
  }
  const [proofs, settings] = await Promise.all([
    listProofMeta(challengeIdRaw),
    readProofSettings(challengeIdRaw),
  ]);
  return NextResponse.json({
    proofs: proofs.map((meta) => publicProofMeta(meta, allowed.participantCount)),
    settings,
    participantCount: allowed.participantCount,
    disputeThreshold: disputeThreshold(allowed.participantCount),
  });
}
