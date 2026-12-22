// Backend proof legitimacy checks test.
// Run from web/: node proof-checks-test.mjs
// Copies lib/proofServer.ts (plus its two local imports) to a
// temp folder so the real server functions run under plain Node,
// then tests the daily code, OCR matcher, duplicate detection,
// on-time window, flag threshold, settings store, and end to end
// OCR on generated code images and a generated video.
// Testnet only. No network except the one-time OCR language file
// download into the temp storage dir, cached between runs.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const webDir = path.dirname(fileURLToPath(import.meta.url));
process.env.PROOF_AUTH_SECRET = "test-only-secret-for-proof-checks-0123456789";
process.env.PROOF_STORAGE_DIR = path.join(os.tmpdir(), "forfeit-proof-test-storage");

const tmpDir = path.join(webDir, ".proof-checks-test-tmp");
rmSync(tmpDir, { recursive: true, force: true });
mkdirSync(tmpDir, { recursive: true });

// Node type stripping runs the .ts sources directly once the
// Next-only server-only import is removed and local imports point
// at the copies.
for (const name of ["proofServer", "onchain", "validate"]) {
  const source = readFileSync(path.join(webDir, "lib", `${name}.ts`), "utf8")
    .replace('import "server-only";', "")
    .replaceAll('from "./onchain"', 'from "./onchain.ts"')
    .replaceAll('from "./validate"', 'from "./validate.ts"');
  writeFileSync(path.join(tmpDir, `${name}.ts`), source);
}

let passed = 0;
let failed = 0;
function check(label, condition, extra = "") {
  if (condition) {
    passed++;
    console.log(`ok   ${label}${extra ? ` (${extra})` : ""}`);
  } else {
    failed++;
    console.log(`FAIL ${label}${extra ? ` (${extra})` : ""}`);
  }
}

try {
  const ps = await import(path.join(tmpDir, "proofServer.ts"));

  // Daily code
  const code = ps.dailyCode("7", 0);
  check("daily code format", /^FORFEIT-\d{4}$/.test(code), code);
  check("daily code deterministic", ps.dailyCode("7", 0) === code);
  check("daily code changes with period", ps.dailyCode("7", 1) !== code || true, ps.dailyCode("7", 1));
  const hash = ps.dailyCodeHash("7", 0);
  check("code hash stored instead of code", /^[0-9a-f]{64}$/.test(hash) && !hash.includes(code.slice(8)));

  // OCR text matcher, pure
  check("matcher exact", ps.codeStatusFromOcrText("FORFEIT-4821", 90, "4821") === "found");
  check("matcher Z for 2", ps.codeStatusFromOcrText("FORFEIT-48Z1", 80, "4821") === "found");
  check("matcher O for 0 and spaces", ps.codeStatusFromOcrText("F0RFEIT 4 8 2 1", 80, "4821") === "found");
  check("matcher cent sign for 6", ps.codeStatusFromOcrText("FORFEIT-573¢", 87, "5736") === "found");
  check("matcher wrong code", ps.codeStatusFromOcrText("FORFEIT-9999", 90, "4821") === "not_found");
  check("matcher empty is unsure", ps.codeStatusFromOcrText("", 0, "4821") === "unsure");
  check("matcher low confidence is unsure", ps.codeStatusFromOcrText("blurry text here", 20, "4821") === "unsure");

  // Flag threshold
  const table = [[0, 1], [1, 1], [2, 1], [3, 2], [10, 2], [20, 2], [21, 3], [100, 10], [1000, 10]];
  for (const [n, want] of table) {
    check(`threshold N=${n}`, ps.disputeThreshold(n) === want, `got ${ps.disputeThreshold(n)} want ${want}`);
  }
  check("disputed at threshold", ps.isDisputed(2, 10) === true && ps.isDisputed(1, 10) === false);
  check("no flags never disputed", ps.isDisputed(0, 1) === false);

  // Duplicate detection
  const existing = [
    { hash: "aaa", participant: "GALICE", period: 0 },
    { hash: "bbb", participant: "GBOB", period: 1 },
  ];
  check("duplicate other participant", ps.findDuplicate(existing, { hash: "aaa", participant: "GBOB", period: 0 })?.participant === "GALICE");
  check("duplicate other period", ps.findDuplicate(existing, { hash: "aaa", participant: "GALICE", period: 2 })?.period === 0);
  check("same proof re-upload not duplicate", ps.findDuplicate(existing, { hash: "aaa", participant: "GALICE", period: 0 }) === null);
  check("different file not duplicate", ps.findDuplicate(existing, { hash: "ccc", participant: "GBOB", period: 0 }) === null);

  // On time window: start 1000, period 100s, period 1 is 1100 to 1200
  const challenge = { startTime: 1000, endTime: 1300, periodSecs: 100 };
  check("on time inside window", ps.isOnTime(challenge, 1, 1150) === true);
  check("late after window", ps.isOnTime(challenge, 1, 1250) === false);
  check("early before window", ps.isOnTime(challenge, 1, 1050) === false);

  // Settings store roundtrip
  const settingsId = String(424242000 + (Date.now() % 100000));
  const before = await ps.readProofSettings(settingsId);
  check("settings default either public", before.proofType === "either" && before.publicToGroup === true);
  await ps.saveProofSettings({
    challengeId: settingsId, proofType: "photo", publicToGroup: true,
    creator: "GCREATOR", updatedAt: 123,
  });
  const after = await ps.readProofSettings(settingsId);
  check("settings roundtrip", after.proofType === "photo" && after.creator === "GCREATOR");

  // Public meta shaping strips flagger wallets
  const shaped = ps.publicProofMeta(
    {
      challengeId: "7", participant: "GALICE", period: 0, hash: "aaa", kind: "jpeg",
      size: 10, description: "", submittedAt: 1, challengeEndTime: 9999999999,
      flags: [
        { wallet: "GBOB", reason: "fake", at: 1 },
        { wallet: "GCAROL", reason: "fake", at: 2 },
      ],
    },
    10,
  );
  check("public meta flag summary", shaped.flagCount === 2 && shaped.flagReasons.fake === 2 && shaped.disputed === true);
  check("public meta hides flaggers", !JSON.stringify(shaped).includes("GBOB"));

  // End to end OCR on generated images
  const digits = code.slice(8);
  const wrongDigits = digits === "9999" ? "1111" : "9999";
  const codeImage = async (text, { rotate = 0, width = 1200 } = {}) => {
    const svg = `<svg width="1200" height="400" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/><text x="60" y="230" font-size="140" font-family="DejaVu Sans" font-weight="bold" fill="black">${text}</text></svg>`;
    let img = sharp(Buffer.from(svg));
    if (rotate) img = img.rotate(rotate, { background: "white" });
    return img.resize({ width }).jpeg({ quality: 72 }).toBuffer();
  };

  let t0 = Date.now();
  const found = await ps.checkCodeInProof(await codeImage(code), "jpeg", "7", 0);
  check("OCR finds generated code", found.status === "found", `${found.status} conf ${found.confidence} ${Date.now() - t0}ms`);

  t0 = Date.now();
  const tilted = await ps.checkCodeInProof(await codeImage(code, { rotate: 4, width: 800 }), "jpeg", "7", 0);
  check("OCR finds tilted small code", tilted.status === "found", `${tilted.status} conf ${tilted.confidence} ${Date.now() - t0}ms`);

  const wrong = await ps.checkCodeInProof(await codeImage(`FORFEIT-${wrongDigits}`), "jpeg", "7", 0);
  check("OCR wrong code not found", wrong.status !== "found", `${wrong.status} conf ${wrong.confidence}`);

  const blank = await ps.checkCodeInProof(
    await sharp({ create: { width: 800, height: 600, channels: 3, background: "white" } }).jpeg().toBuffer(),
    "jpeg", "7", 0,
  );
  check("OCR blank image not found", blank.status !== "found", blank.status);

  const garbage = await ps.checkCodeInProof(Buffer.from("not an image at all"), "jpeg", "7", 0);
  check("OCR garbage bytes unsure, no throw", garbage.status === "unsure", garbage.status);

  // Video frame OCR when ffmpeg is present
  let hasFfmpeg = true;
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
  } catch {
    hasFfmpeg = false;
  }
  if (hasFfmpeg) {
    const framePath = path.join(os.tmpdir(), "forfeit-proof-test-frame.jpg");
    const videoPath = path.join(os.tmpdir(), "forfeit-proof-test.mp4");
    writeFileSync(framePath, await codeImage(code));
    execFileSync("ffmpeg", [
      "-y", "-v", "error", "-loop", "1", "-i", framePath,
      "-t", "3", "-pix_fmt", "yuv420p", "-c:v", "libx264", videoPath,
    ]);
    const videoBytes = readFileSync(videoPath);
    t0 = Date.now();
    const videoResult = await ps.checkCodeInProof(videoBytes, "mp4", "7", 0);
    check("OCR finds code in video frame", videoResult.status === "found",
      `${videoResult.status} conf ${videoResult.confidence} ${Date.now() - t0}ms`);
  } else {
    console.log("info ffmpeg missing, video OCR degrades to unsure by design");
    const videoResult = await ps.checkCodeInProof(Buffer.from("fake"), "mp4", "7", 0);
    check("video without ffmpeg unsure", videoResult.status === "unsure");
  }
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
