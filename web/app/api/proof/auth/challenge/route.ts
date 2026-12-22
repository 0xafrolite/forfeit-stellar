import { NextRequest, NextResponse } from "next/server";
import { buildAuthChallenge, rateLimited } from "../../../../../lib/proofServer";
import { isValidStellarAddress } from "../../../../../lib/validate";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") ?? "local";
  if (rateLimited(`auth-challenge:${ip}`, 30, 60_000)) {
    return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  }
  const body = (await req.json().catch(() => null)) as { address?: string } | null;
  if (!body || !isValidStellarAddress(body.address)) {
    return NextResponse.json({ error: "Connect a Stellar wallet first." }, { status: 400 });
  }
  const challenge = buildAuthChallenge(body.address);
  if (!challenge) {
    return NextResponse.json({ error: "Proof storage is not configured yet." }, { status: 503 });
  }
  return NextResponse.json(challenge);
}
