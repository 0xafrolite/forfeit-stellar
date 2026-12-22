// Input validation helpers. No dependencies, safe to import anywhere.
//
// Security notes:
// - Stellar addresses are checked with the real StrKey checksum
//   (base32 + version byte + CRC16-XModem), not just a regex, so a
//   mistyped or invented address is rejected instead of trusted.
// - Proof files are sniffed by magic bytes. Extensions and the
//   browser-reported MIME type are attacker controlled, so they are
//   never trusted on their own. SVG is rejected outright: it is XML
//   that can carry script, and proof only needs raster photos.

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(input: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of input) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/**
 * True only for a real Stellar account address (G... StrKey with a
 * valid checksum). Contract ids (C...) and secret keys (S...) fail.
 */
export function isValidStellarAddress(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!/^G[A-Z2-7]{55}$/.test(trimmed)) return false;
  const decoded = base32Decode(trimmed);
  // 1 version byte + 32 key bytes + 2 checksum bytes.
  if (!decoded || decoded.length !== 35) return false;
  if (decoded[0] !== 0x30) return false; // version byte for account id (G)
  const payload = decoded.slice(0, 33);
  const expected = crc16Xmodem(payload);
  const actual = decoded[33] | (decoded[34] << 8); // little-endian
  return expected === actual;
}

/** Trim, collapse control characters, and cap length for display text. */
export function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  // Strip C0/C1 control chars (keep none: titles and names are one line)
  // and bidi override characters that can spoof displayed text.
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, maxLength);
}

export const MAX_PROOF_BYTES = 20 * 1024 * 1024; // 20MB

export type ProofImageKind = "jpeg" | "png" | "gif" | "webp" | "heic" | "avif";

const KIND_LABEL: Record<ProofImageKind, string> = {
  jpeg: "JPEG",
  png: "PNG",
  gif: "GIF",
  webp: "WebP",
  heic: "HEIC",
  avif: "AVIF",
};

export function proofKindLabel(kind: ProofImageKind): string {
  return KIND_LABEL[kind];
}

function sniffKind(head: Uint8Array): ProofImageKind | null {
  const starts = (bytes: number[], offset = 0) =>
    bytes.every((b, i) => head[offset + i] === b);
  const ascii = (text: string, offset = 0) =>
    [...text].every((ch, i) => head[offset + i] === ch.charCodeAt(0));

  if (starts([0xff, 0xd8, 0xff])) return "jpeg";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (ascii("GIF87a") || ascii("GIF89a")) return "gif";
  if (ascii("RIFF") && ascii("WEBP", 8)) return "webp";
  // ISO-BMFF family: bytes 4-7 are "ftyp", brand follows.
  if (ascii("ftyp", 4)) {
    const brand = String.fromCharCode(...head.slice(8, 12));
    if (["heic", "heix", "hevc", "heim", "heis", "mif1", "mif2", "msf1"].includes(brand)) {
      return "heic";
    }
    if (brand === "avif" || brand === "avis") return "avif";
  }
  return null;
}

export interface ProofFileCheck {
  ok: boolean;
  kind?: ProofImageKind;
  error?: string;
}

/**
 * Validate a proof photo by size and magic bytes. SVG, HTML, scripts
 * renamed to .jpg, and anything unrecognised are rejected.
 */
export async function checkProofFile(file: File): Promise<ProofFileCheck> {
  if (file.size === 0) return { ok: false, error: "That file is empty. Pick a photo." };
  if (file.size > MAX_PROOF_BYTES) {
    return { ok: false, error: "That file is over 20MB. Pick a smaller one." };
  }
  if (/\.svg$/i.test(file.name) || file.type === "image/svg+xml") {
    return {
      ok: false,
      error: "SVG files are not accepted as proof. Use a JPG, PNG, WebP, GIF, HEIC or AVIF photo.",
    };
  }
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  } catch {
    return { ok: false, error: "That file could not be read. Pick another photo." };
  }
  const kind = sniffKind(head);
  if (!kind) {
    return {
      ok: false,
      error: "That does not look like a photo. Use a JPG, PNG, WebP, GIF, HEIC or AVIF image.",
    };
  }
  return { ok: true, kind };
}

/** Safe display name for an uploaded file: no paths, no controls, capped. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "photo";
  return cleanText(base, 80) || "photo";
}
