import { NextRequest, NextResponse } from "next/server";
import {
  canViewProof,
  dailyCode,
  rateLimited,
  verifyToken,
} from "../../../../lib/proofServer";

export const runtime = "nodejs";

// The daily code for one period. Only the referee, creator and
// challenge group can read it, proven by the wallet token. Codes
// for future periods stay secret until a group member asks, and
// nobody outside the group can guess them without the server
// secret.
export async function GET(req: NextRequest) {
  const requester = verifyToken(
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
  );
  if (!requester) {
    return NextResponse.json({ error: "Prove your wallet first." }, { status: 401 });
  }
  if (rateLimited(`code:${requester}`, 60, 60_000)) {
    return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  }
  const challengeIdRaw = req.nextUrl.searchParams.get("challengeId") ?? "";
  const period = Number(req.nextUrl.searchParams.get("period"));
  if (!/^\d{1,19}$/.test(challengeIdRaw)) {
    return NextResponse.json({ error: "Bad challenge." }, { status: 400 });
  }
  if (!Number.isInteger(period) || period < 0 || period > 10000) {
    return NextResponse.json({ error: "Bad period." }, { status: 400 });
  }
  const allowed = await canViewProof(BigInt(challengeIdRaw), requester);
  if (!allowed) {
    return NextResponse.json(
      { error: "Only the referee and challenge group can see the daily code." },
      { status: 403 },
    );
  }
  // Future codes stay hidden even from the group, so proof cannot
  // be recorded ahead of its period.
  if (allowed.startTime && allowed.periodSecs) {
    const windowStart = allowed.startTime + period * allowed.periodSecs;
    if (Math.floor(Date.now() / 1000) < windowStart) {
      return NextResponse.json(
        { error: "That code is not out yet. It opens when the period starts." },
        { status: 403 },
      );
    }
  }
  const code = dailyCode(challengeIdRaw, period);
  if (!code) {
    return NextResponse.json(
      { error: "The daily code is not ready on this server." },
      { status: 503 },
    );
  }
  return NextResponse.json({ code, challengeId: challengeIdRaw, period });
}
