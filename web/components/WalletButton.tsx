"use client";

// Connect wallet button. The connect modal itself is the official
// Stellar Wallets Kit modal (see lib/wallet.ts): it renders its own
// overlay, wallet list and approval flows for Freighter, Albedo,
// xBull, LOBSTR and Hana on testnet. This component only shows the
// button, the connected address, and disconnect.
//
// No address is ever typed in or pasted here. The address shown is
// the one the wallet approved, so nobody can pose as someone else.

import { useEffect, useRef, useState } from "react";
import {
  connectWallet,
  disconnectWallet,
  shortAddress,
  useWallet,
  WalletError,
} from "../lib/wallet";

const EXPLORER = "https://stellar.expert/explorer/testnet/account/";

export default function WalletButton() {
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Close the account menu on outside tap or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    function onPointer(ev: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  async function onConnect() {
    setBusy(true);
    setError("");
    try {
      await connectWallet();
    } catch (err) {
      setError(
        err instanceof WalletError
          ? err.message
          : "The wallet picker could not open. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function onDisconnect() {
    setMenuOpen(false);
    await disconnectWallet();
  }

  async function copyAddress() {
    if (!wallet) return;
    try {
      await navigator.clipboard.writeText(wallet.address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="wallet" ref={rootRef}>
      {wallet ? (
        <div className="wallet-connected">
          <button
            type="button"
            className="btn btn-secondary wallet-address"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
            title={`${wallet.walletName} on Stellar testnet`}
          >
            <span className="wallet-dot" aria-hidden="true" />
            {shortAddress(wallet.address)}
          </button>
          {menuOpen && (
            <div className="wallet-menu" role="menu">
              <p className="wallet-menu-head">
                {wallet.walletName} · Stellar testnet (test money only)
              </p>
              <p className="wallet-menu-address">{wallet.address}</p>
              <button type="button" role="menuitem" onClick={copyAddress}>
                {copied ? "Copied" : "Copy address"}
              </button>
              <a
                role="menuitem"
                href={`${EXPLORER}${wallet.address}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                View on explorer
              </a>
              <button type="button" role="menuitem" onClick={onDisconnect}>
                Disconnect
              </button>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-primary wallet-connect-btn"
          disabled={busy}
          onClick={onConnect}
        >
          {busy ? "Opening wallet picker..." : "Connect wallet"}
        </button>
      )}
      {error && (
        <p className="wallet-connect-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
