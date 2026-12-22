import type { Metadata } from "next";
import Link from "next/link";
import WalletButton from "../components/WalletButton";
import "./globals.css";

export const metadata: Metadata = {
  title: "Forfeit — Put money where your mouth is",
  description:
    "Stake XLM on a goal with friends. Check in daily, a referee confirms your proof, finishers split the pot. Flake, and you fund the pot.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="demo-banner" role="note">
          Demo mode — simulated locally, no real funds. Live contract runs on
          Stellar testnet.
        </div>
        <header className="site-header">
          <Link href="/" className="logo" aria-label="Forfeit home">
            FORFEIT<span className="logo-dot">.</span>
          </Link>
          <nav className="site-nav" aria-label="Main">
            <Link href="/challenge/demo-6am-club">Demo challenge</Link>
            <Link href="/create">Create challenge</Link>
          </nav>
          <WalletButton />
        </header>
        <main>{children}</main>
        <footer className="site-footer">
          <p>
            <strong>Forfeit</strong> — put money where your mouth is. Stakes sit
            in a Soroban escrow contract on Stellar; nobody holds the pot, and
            settlement follows the rules agreed at creation.
          </p>
          <p className="footer-small">
            Hackathon MVP for Stellar Hacks: Full Orbit. This web build is
            demo-mode-first: state is simulated in your browser, and no
            transaction hashes or contract IDs are shown until the live
            testnet deploy provides real ones.
          </p>
        </footer>
      </body>
    </html>
  );
}
