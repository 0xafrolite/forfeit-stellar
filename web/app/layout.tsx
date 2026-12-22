import type { Metadata, Viewport } from "next";
import Link from "next/link";
import WalletButton from "../components/WalletButton";
import { REPO_URL } from "../lib/onchain";
import "./globals.css";

const SITE_URL = "https://web-production-7b601819.up.railway.app";
const DESCRIPTION =
  "Forfeit - beat yourself to a challenge. Win your challenge, get your money back. Lose, and it goes to the other participants or the charity pool.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Forfeit - Beat yourself to a challenge",
    template: "%s · Forfeit",
  },
  description: DESCRIPTION,
  keywords: [
    "Stellar",
    "accountability",
    "staking",
    "habit challenge",
    "XLM",
  ],
  openGraph: {
    type: "website",
    siteName: "Forfeit",
    title: "Forfeit - Beat yourself to a challenge",
    description: DESCRIPTION,
    url: SITE_URL,
    images: [{ url: "/og.svg", width: 1200, height: 630, alt: "Forfeit - beat yourself to a challenge" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Forfeit - Beat yourself to a challenge",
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
        <header className="site-header"><div className="site-header-inner">
          <Link href="/" className="logo" aria-label="Forfeit home">
            FORFEIT<span className="logo-dot">.</span>
          </Link>
          <nav className="site-nav" aria-label="Main">
            <Link href="/challenge/demo-6am-club?tour=1">Try the demo</Link>
            <Link href="/create">Create</Link>
            <Link href="/profile">Reputation</Link>
            <Link href="/#proof">On-chain proof</Link>
          </nav>
          <WalletButton />
        </div></header>
        <main id="main">{children}</main>
        <footer className="site-footer">
          <p>
            <strong>Forfeit</strong> - beat yourself to a challenge. Win your
            challenge, get your money back. Lose, and it goes to the other
            participants or the charity pool.
          </p>
          <nav className="footer-links" aria-label="Footer">
            <Link href="/create">Create a challenge</Link>
            <Link href="/profile">Reputation</Link>
            <Link href="/#proof">On-chain proof</Link>
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
          </nav>
        </footer>
      </body>
    </html>
  );
}
