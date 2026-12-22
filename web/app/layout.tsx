import type { Metadata, Viewport } from "next";
import Link from "next/link";
import WalletButton from "../components/WalletButton";
import { FUTURENET_CONTRACT, REPO_URL } from "../lib/onchain";
import "./globals.css";

const SITE_URL = "https://web-production-7b601819.up.railway.app";
const DESCRIPTION =
  "Stake XLM on a goal with friends. Check in daily, a referee confirms your proof, finishers split the pot. Flake, and you fund the pot.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Forfeit: Put money where your mouth is",
    template: "%s · Forfeit",
  },
  description: DESCRIPTION,
  keywords: [
    "Stellar",
    "Soroban",
    "accountability",
    "staking",
    "habit challenge",
    "escrow",
    "XLM",
  ],
  openGraph: {
    type: "website",
    siteName: "Forfeit",
    title: "Forfeit: Put money where your mouth is",
    description: DESCRIPTION,
    url: SITE_URL,
    images: [{ url: "/og.svg", width: 1200, height: 630, alt: "Forfeit: put money where your mouth is" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Forfeit: Put money where your mouth is",
    description: DESCRIPTION,
    images: ["/og.svg"],
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f7f6f3",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <div className="demo-banner" role="note">
          Demo mode: simulated locally, no real funds. Contract proven live
          on Stellar futurenet; testnet deploy pending rent pricing.
        </div>
        <header className="site-header">
          <Link href="/" className="logo" aria-label="Forfeit home">
            FORFEIT<span className="logo-dot">.</span>
          </Link>
          <nav className="site-nav" aria-label="Main">
            <Link href="/challenge/demo-6am-club?tour=1">Judge tour</Link>
            <Link href="/create">Create</Link>
            <Link href="/profile">Reputation</Link>
            <Link href="/#proof">On-chain proof</Link>
          </nav>
          <WalletButton />
        </header>
        <main id="main">{children}</main>
        <footer className="site-footer">
          <p>
            <strong>Forfeit</strong>, put money where your mouth is. Stakes sit
            in a Soroban escrow contract on Stellar; nobody holds the pot, and
            settlement follows the rules agreed at creation.
          </p>
          <p className="footer-small">
            Hackathon MVP for Stellar Hacks: Full Orbit. This web build is
            demo-mode-first: state is simulated in your browser. The contract
            itself ran the full loop live on futurenet (
            <a
              href={`https://stellar.expert/explorer/futurenet/contract/${FUTURENET_CONTRACT}`}
              target="_blank"
              rel="noreferrer"
            >
              view contract ↗
            </a>
            ); testnet deployment is blocked by state-rent pricing and retried
            as rates resample. Source:{" "}
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              github.com/Okiki3/forfeit-stellar ↗
            </a>
            .
          </p>
        </footer>
      </body>
    </html>
  );
}
