import { NextRequest, NextResponse } from "next/server";
import { rateLimited, verifyAuthSignature } from "../../../../lib/proofServer";
import { isValidStellarAddress } from "../../../../lib/validate";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") ?? "local";
  if (rateLimited(`auth:${ip}`, 30, 60_000)) {
    return NextResponse.json({ error: "Too many tries. Wait a minute." }, { status: 429 });
  }
  const body = (await req.json().catch(() => null)) as
    | { address?: string; signedXdr?: string }
    | null;
  if (!body || !isValidStellarAddress(body.address) || typeof body.signedXdr !== "string") {
    return NextResponse.json({ error: "Wallet signature missing." }, { status: 400 });
  }
  const token = verifyAuthSignature(body.address, body.signedXdr);
  if (!token) {
    return NextResponse.json(
      { error: "That signature did not prove this wallet. Try again." },
      { status: 401 },
    );
  }
  return NextResponse.json({ token });
}
