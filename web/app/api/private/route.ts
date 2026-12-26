import { NextRequest, NextResponse } from "next/server";
import {
  chainChallenge,
  rateLimited,
  verifyToken,
} from "../../../lib/proofServer";
import {
  isPrivateChallenge,
  isValidJoinPassword,
  registerPrivateChallenge,
  verifyJoinPassword,
} from "../../../lib/privateServer";

export const runtime = "nodejs";

// Private challenge passwords.
// GET ?challengeId=12 -> { private: boolean }
// POST { action: "register", challengeId, password } with a wallet
//   proof token. Only the on-chain creator can register, once.
// POST { action: "verify", challengeId, password } -> { ok }
//   Rate limited so passwords cannot be guessed at speed.

const badId = (raw: string) => !/^\d{1,19}$/.test(raw);

export async function GET(req: NextRequest) {
  const challengeId = req.nextUrl.searchParams.get("challengeId") ?? "";
  if (badId(challengeId)) {
    return NextResponse.json({ error: "Bad challenge." }, { status: 400 });
  }
  return NextResponse.json({
    private: await isPrivateChallenge(challengeId),
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    action?: string;
    challengeId?: string;
    password?: string;
  } | null;
  const challengeId = String(body?.challengeId ?? "");
  if (badId(challengeId)) {
    return NextResponse.json({ error: "Bad challenge." }, { status: 400 });
  }
  if (!isValidJoinPassword(body?.password)) {
    return NextResponse.json(
      { error: "Password must be 4 to 64 characters." },
      { status: 400 },
    );
  }
  const password = body.password;

  if (body?.action === "verify") {
    if (rateLimited(`private-verify:${challengeId}`, 15, 60_000)) {
      return NextResponse.json(
        { error: "Too many tries. Wait a minute and try again." },
        { status: 429 },
      );
    }
    const ok = await verifyJoinPassword(challengeId, password);
    return NextResponse.json({ ok }, { status: ok ? 200 : 403 });
  }

  if (body?.action === "register") {
    const requester = verifyToken(
      req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
    );
    if (!requester) {
      return NextResponse.json(
        { error: "Prove your wallet first." },
        { status: 401 },
      );
    }
    if (rateLimited(`private-register:${requester}`, 10, 60_000)) {
      return NextResponse.json(
        { error: "Too many tries. Wait a minute." },
        { status: 429 },
      );
    }
    if (await isPrivateChallenge(challengeId)) {
      return NextResponse.json(
        { error: "This challenge is already private." },
        { status: 409 },
      );
    }
    const challenge = await chainChallenge(BigInt(challengeId));
    if (!challenge) {
      return NextResponse.json(
        { error: "Challenge not found on testnet." },
        { status: 404 },
      );
    }
    if (requester !== challenge.creator) {
      return NextResponse.json(
        { error: "Only the challenge creator can make it private." },
        { status: 403 },
      );
    }
    await registerPrivateChallenge(challengeId, requester, password);
    return NextResponse.json({ ok: true, private: true });
  }

  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}
