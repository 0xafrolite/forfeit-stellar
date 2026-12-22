import type { NextConfig } from "next";

// Security headers for every route.
//
// CSP notes, so this does not break the wallet flow:
// - Next.js hydration uses inline scripts and the Stellar Wallets Kit
//   modal injects its own styles, so script-src and style-src need
//   'unsafe-inline'. There is no user HTML anywhere in the app (no
//   dangerouslySetInnerHTML), which is what keeps that acceptable.
// - Wallet icons in the kit modal load from stellar.creit.tech.
// - connect-src allows the testnet RPC, testnet Horizon and
//   Friendbot. Nothing here can reach mainnet endpoints. Web
//   wallets only since 22 Dec 19:30 GMT, so no WalletConnect
//   relay hosts are listed.
// - Albedo and xBull approve in a popup window on their own origin,
//   so Cross-Origin-Opener-Policy must be same-origin-allow-popups:
//   plain same-origin would sever window.opener and the signed
//   transaction would never come back. frame-src lists those two
//   wallet origins in case a wallet embeds instead of popping up.
// - Proof photos are local object URLs, hence blob: in img-src.
// - frame-ancestors 'none' plus X-Frame-Options stop clickjacking:
//   nobody can frame the connect or sign buttons inside another site.
const isDev = process.env.NODE_ENV === "development";

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://stellar.creit.tech",
  "font-src 'self' data: https://fonts.gstatic.com",
  [
    "connect-src 'self'",
    "https://soroban-testnet.stellar.org",
    "https://horizon-testnet.stellar.org",
    "https://friendbot.stellar.org",
    ...(isDev ? ["ws://localhost:*", "http://localhost:*"] : []),
  ].join(" "),
  "frame-src 'self' https://albedo.link https://wallet.xbull.app",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Permissions-Policy",
    // Camera stays available to this site only, for proof photos.
    value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  ...(isDev
    ? []
    : [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains",
        },
      ]),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        // Page HTML must never be cached across deploys. We ship many
        // times a day; a cached page points at code chunks from an
        // old build that no longer exist, and the browser shows
        // "This page could not load" (seen on a phone, 22 Dec 2026).
        // Hashed static assets under /_next/static stay immutable,
        // which is safe because their names change every build.
        source: "/((?!_next/static|_next/image|favicon.ico|icon.svg).*)",
        headers: [
          {
            key: "Cache-Control",
            value: "private, no-cache, no-store, max-age=0, must-revalidate",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
