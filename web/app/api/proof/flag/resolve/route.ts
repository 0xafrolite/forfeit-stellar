import { NextRequest, NextResponse } from "next/server";
import {
  chainChallenge,
  rateLimited,
  readProofMetaOnly,
  verifyToken,
  writeProofMeta,
} from "../../../../../lib/proofServer";
import { isValidStellarAddress } from "../../../../../lib/validate";

export const runtime = "nodejs";

// Referee upholds a flagged proof: flags and the disputed mark
// clear here. Any on-chain dispute of a confirmed check-in is
// settled on-chain by the referee through the contract; this only
// clears the off-chain flag record.
export async function POST(req: NextRequest) {
  const requester = verifyToken(
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
  );
  if (!requester) {
    return NextResponse.json({ error: "Prove your wallet first." }, { status: 401 });
  }
  if (rateLimited(`flag-resolve:${requester}`, 30, 60_000)) {
    return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  }
  const body = (await req.json().catch(() => null)) as
    | { challengeId?: string; participant?: string; period?: number }
    | null;
  const challengeIdRaw = String(body?.challengeId ?? "");
  const participant = String(body?.participant ?? "");
  const period = Number(body?.period);
  if (!/^\d{1,19}$/.test(challengeIdRaw) || !isValidStellarAddress(participant)) {
    return NextResponse.json({ error: "Bad proof request." }, { status: 400 });
  }
  if (!Number.isInteger(period) || period < 0 || period > 10000) {
    return NextResponse.json({ error: "Bad period." }, { status: 400 });
  }
  const challenge = await chainChallenge(BigInt(challengeIdRaw));
  if (!challenge) {
    return NextResponse.json({ error: "Challenge not found on testnet." }, { status: 404 });
  }
  if (requester !== challenge.referee) {
    return NextResponse.json(
      { error: "Only the referee can clear flags." },
      { status: 403 },
    );
  }
  const meta = await readProofMetaOnly(challengeIdRaw, participant, period);
  if (!meta) {
    return NextResponse.json(
      { error: "No proof file stored for that check-in." },
      { status: 404 },
    );
  }
  meta.flags = [];
  meta.flagCount = 0;
  meta.disputed = false;
  await writeProofMeta(meta);
  return NextResponse.json({ ok: true, flagCount: 0, disputed: false });
}
