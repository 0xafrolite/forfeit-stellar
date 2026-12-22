import { NextRequest, NextResponse } from "next/server";
import {
  chainChallenge,
  chainIsParticipant,
  disputeThreshold,
  FLAG_REASONS,
  isDisputed,
  rateLimited,
  readProofMetaOnly,
  verifyToken,
  writeProofMeta,
  type FlagReason,
} from "../../../../lib/proofServer";
import { isValidStellarAddress } from "../../../../lib/validate";

export const runtime = "nodejs";

// Off-chain flag record. A participant flags another player's
// proof once, with a reason. Enough flags mark the proof disputed
// in the group feed. This never moves money: a confirmed check-in
// is disputed on-chain through the contract from the UI, and the
// referee settles it there. The referee clears flags here through
// the resolve route when they uphold the proof.
export async function POST(req: NextRequest) {
  const requester = verifyToken(
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
  );
  if (!requester) {
    return NextResponse.json({ error: "Prove your wallet first." }, { status: 401 });
  }
  if (rateLimited(`flag:${requester}`, 30, 60_000)) {
    return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  }
  const body = (await req.json().catch(() => null)) as
    | { challengeId?: string; participant?: string; period?: number; reason?: string }
    | null;
  const challengeIdRaw = String(body?.challengeId ?? "");
  const participant = String(body?.participant ?? "");
  const period = Number(body?.period);
  const reason = body?.reason as FlagReason;
  if (!/^\d{1,19}$/.test(challengeIdRaw) || !isValidStellarAddress(participant)) {
    return NextResponse.json({ error: "Bad proof request." }, { status: 400 });
  }
  if (!Number.isInteger(period) || period < 0 || period > 10000) {
    return NextResponse.json({ error: "Bad period." }, { status: 400 });
  }
  if (!FLAG_REASONS.includes(reason)) {
    return NextResponse.json(
      { error: "Pick a reason: fake, reused, wrong or code missing." },
      { status: 400 },
    );
  }
  if (requester === participant) {
    return NextResponse.json(
      { error: "You cannot flag your own proof." },
      { status: 400 },
    );
  }
  const challengeId = BigInt(challengeIdRaw);
  const [challenge, isParticipant] = await Promise.all([
    chainChallenge(challengeId),
    chainIsParticipant(challengeId, requester),
  ]);
  if (!challenge) {
    return NextResponse.json({ error: "Challenge not found on testnet." }, { status: 404 });
  }
  if (!isParticipant) {
    return NextResponse.json(
      { error: "Only players in this challenge can flag proof." },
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
  const flags = meta.flags ?? [];
  if (flags.some((flag) => flag.wallet === requester)) {
    return NextResponse.json(
      { error: "You already flagged this proof." },
      { status: 409 },
    );
  }
  flags.push({ wallet: requester, reason, at: Math.floor(Date.now() / 1000) });
  meta.flags = flags;
  meta.flagCount = flags.length;
  meta.disputed = isDisputed(flags.length, challenge.participantCount);
  await writeProofMeta(meta);
  return NextResponse.json({
    ok: true,
    flagCount: flags.length,
    disputed: meta.disputed,
    threshold: disputeThreshold(challenge.participantCount),
  });
}
