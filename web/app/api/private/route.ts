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

// One canonical spelling per challenge. Without this, "012" and
// "12" are different records: a challenge registered under a
// leading-zero id would stay in the public list, because
// discovery filters on the canonical id from the contract.
const canonicalId = (raw: string) => BigInt(raw).toString();

export async function GET(req: NextRequest) {
  const rawId = req.nextUrl.searchParams.get("challengeId") ?? "";
  if (badId(rawId)) {
    return NextResponse.json({ error: "Bad challenge." }, { status: 400 });
  }
  return NextResponse.json({
    private: await isPrivateChallenge(canonicalId(rawId)),
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    action?: string;
    challengeId?: string;
    password?: string;
  } | null;
  const rawId = String(body?.challengeId ?? "");
  if (badId(rawId)) {
    return NextResponse.json({ error: "Bad challenge." }, { status: 400 });
  }
  if (!isValidJoinPassword(body?.password)) {
    return NextResponse.json(
      { error: "Password must be 4 to 64 characters." },
      { status: 400 },
    );
  }
  const password = body.password;
  const challengeId = canonicalId(rawId);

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
    if (password.length < 6) {
      return NextResponse.json(
        { error: "Use a join password of at least 6 characters." },
        { status: 400 },
      );
    }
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
    const registered = await registerPrivateChallenge(
      challengeId,
      requester,
      password,
    );
    if (!registered) {
      return NextResponse.json(
        { error: "This challenge is already private." },
        { status: 409 },
      );
    }
    return NextResponse.json({ ok: true, private: true });
  }

  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}
