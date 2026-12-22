import { NextRequest, NextResponse } from "next/server";
import {
  canViewProof,
  cleanupExpired,
  displayProof,
  KIND_MIME,
  readProof,
  verifyToken,
} from "../../../../lib/proofServer";
import { isValidStellarAddress } from "../../../../lib/validate";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const requester = verifyToken(
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
  );
  if (!requester) {
    return NextResponse.json({ error: "Prove your wallet first." }, { status: 401 });
  }
  const challengeIdRaw = req.nextUrl.searchParams.get("challengeId") ?? "";
  const participant = req.nextUrl.searchParams.get("participant") ?? "";
  const period = Number(req.nextUrl.searchParams.get("period"));
  if (
    !/^\d{1,19}$/.test(challengeIdRaw) ||
    !isValidStellarAddress(participant) ||
    !Number.isInteger(period) ||
    period < 0 ||
    period > 10000
  ) {
    return NextResponse.json({ error: "Bad proof request." }, { status: 400 });
  }
  await cleanupExpired();
  const allowed = await canViewProof(BigInt(challengeIdRaw), requester);
  if (!allowed) {
    return NextResponse.json(
      { error: "Only the referee and challenge group can see proof." },
      { status: 403 },
    );
  }
  const proof = await readProof(challengeIdRaw, participant, period);
  if (!proof) {
    return NextResponse.json({ error: "No proof file stored for that check-in." }, { status: 404 });
  }
  const wantDisplay = req.nextUrl.searchParams.get("display") === "1";
  const display = wantDisplay
    ? await displayProof(proof.bytes, proof.meta.kind)
    : null;
  if (wantDisplay && !display) {
    return NextResponse.json(
      {
        error:
          "That proof photo format cannot be previewed in this browser. Ask the player to resubmit a JPG or PNG photo.",
      },
      { status: 415 },
    );
  }
  const bytes = display?.bytes ?? proof.bytes;
  const total = bytes.length;
  const headers: Record<string, string> = {
    "Content-Type": display?.mime ?? KIND_MIME[proof.meta.kind] ?? "application/octet-stream",
    "Content-Disposition": `inline; filename="proof.${display?.ext ?? (proof.meta.kind === "jpeg" ? "jpg" : proof.meta.kind)}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
  };
  const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
    if (start > end || start >= total) {
      return new NextResponse(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${total}` },
      });
    }
    return new NextResponse(new Uint8Array(bytes.subarray(start, end + 1)), {
      status: 206,
      headers: {
        ...headers,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Content-Length": String(end - start + 1),
      },
    });
  }
  return new NextResponse(new Uint8Array(bytes), {
    headers: { ...headers, "Content-Length": String(total) },
  });
}
