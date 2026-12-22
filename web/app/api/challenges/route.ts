// Live challenge discovery API.
//
// GET /api/challenges?sort=latest|trending|ending
//   &group=all|active|upcoming|ended&page=1&pageSize=10&q=text
//   &refresh=1
//
// Reads the testnet contract server side (see lib/discovery.ts),
// cached for 30 seconds, bounded scan of the newest challenges.
// Public read only: nothing here can move money.

import { NextResponse } from "next/server";
import { listLiveChallenges } from "../../../lib/discovery";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  try {
    const result = await listLiveChallenges({
      sort: params.get("sort") ?? undefined,
      group: params.get("group") ?? undefined,
      page: Number(params.get("page") ?? 1),
      pageSize: Number(params.get("pageSize") ?? 10),
      q: params.get("q") ?? undefined,
      refresh: params.get("refresh") === "1",
    });
    return NextResponse.json(result, {
      headers: { "Cache-Control": "public, max-age=15" },
    });
  } catch {
    return NextResponse.json(
      {
        error:
          "Live challenges could not be loaded from Stellar testnet right now. Try Refresh in a minute.",
      },
      { status: 502 },
    );
  }
}
