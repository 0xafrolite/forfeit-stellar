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
//   Friendbot. Nothing here can reach mainnet endpoints. The
//   WalletConnect relay hosts are listed so the kit WalletConnect
//   module can reach mobile wallet apps when a project ID is set;
//   without one that module never loads and nothing calls them.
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
  "img-src 'self' data: blob: https://stellar.creit.tech https://api.web3modal.org https://api.web3modal.com https://walletconnect.org https://walletconnect.com https://secure.walletconnect.org https://secure.walletconnect.com",
  "font-src 'self' data: https://fonts.reown.com https://fonts.gstatic.com",
  [
    "connect-src 'self'",
    "https://soroban-testnet.stellar.org",
    "https://horizon-testnet.stellar.org",
    "https://friendbot.stellar.org",
    // Reown AppKit and WalletConnect relay. The SignClient default
    // relay is relay.walletconnect.org, so listing only the .com
    // host silently blocks pairing. Both are required, plus the
    // AppKit API and analytics hosts the modal calls.
    "https://relay.walletconnect.com",
    "wss://relay.walletconnect.com",
    "https://relay.walletconnect.org",
    "wss://relay.walletconnect.org",
    "https://api.web3modal.org",
    "https://api.web3modal.com",
    "https://api.reown.com",
    "https://rpc.walletconnect.org",
    "https://rpc.walletconnect.com",
    "https://pulse.walletconnect.org",
    "https://pulse.walletconnect.com",
    ...(isDev ? ["ws://localhost:*", "http://localhost:*"] : []),
  ].join(" "),
  "frame-src 'self' https://albedo.link https://wallet.xbull.app https://verify.walletconnect.com https://verify.walletconnect.org https://secure.walletconnect.com https://secure.walletconnect.org https://secure.reown.com",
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
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
