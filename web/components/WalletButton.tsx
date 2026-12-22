"use client";

// Connect wallet button. The connect modal itself is the official
// Stellar Wallets Kit modal (see lib/wallet.ts): it renders its own
// overlay, wallet list and approval flows for Freighter, Albedo,
// xBull, LOBSTR and Hana on testnet.
//
// On a phone there are no browser extensions, so extension wallets
// are unavailable and their kit entries used to redirect to wallet
// websites. That is fixed two ways: the kit hides unsupported
// wallets on mobile, and this component first shows a plain sheet
// that separates wallet apps (Hana, LOBSTR, Freighter, through
// WalletConnect or the wallet in-app browser) from wallets that
// connect in this browser (Albedo, xBull). No tap here sends the
// user to a marketing website.
//
// No address is ever typed in or pasted here. The address shown is
// the one the wallet approved, so nobody can pose as someone else.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  connectWallet,
  connectWalletConnect,
  disconnectWallet,
  injectedWalletPresent,
  isMobileBrowser,
  shortAddress,
  useWallet,
  walletConnectConfigured,
  WalletError,
} from "../lib/wallet";

const EXPLORER = "https://stellar.expert/explorer/testnet/account/";

export default function WalletButton() {
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // The sheet is portalled to document.body. It must never render
  // inside the sticky header: the header uses backdrop-filter,
  // which makes it the containing block for fixed descendants, so
  // a fixed sheet inside it is sized to the 64px header instead of
  // the screen and only its bottom strip shows. That was the
  // strip-only bug on phones.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // While the sheet is open: lock body scroll, close on Escape.
  useEffect(() => {
    if (!sheetOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape") setSheetOpen(false);
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [sheetOpen]);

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

  async function runConnect(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    // Close our sheet before the kit or Reown modal opens, so the
    // wallet picker is never hidden behind this backdrop.
    setSheetOpen(false);
    try {
      await fn();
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

  function onConnect() {
    // Phone browser and no injected wallet provider: explain the
    // two real paths first. Desktop, and wallet in-app browsers,
    // go straight to the official kit modal.
    if (isMobileBrowser() && !injectedWalletPresent()) {
      setError("");
      setSheetOpen(true);
      return;
    }
    void runConnect(connectWallet);
  }

  async function copySiteLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2500);
    } catch {
      setLinkCopied(false);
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
      {sheetOpen &&
        mounted &&
        createPortal(
          <div
            className="wallet-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Connect wallet"
          onClick={() => !busy && setSheetOpen(false)}
        >
          <div className="wallet-modal" onClick={(ev) => ev.stopPropagation()}>
            <div className="wallet-modal-head">
              <h2>Connect wallet</h2>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => setSheetOpen(false)}
                aria-label="Close"
              >
                Close
              </button>
            </div>
            <p className="wallet-modal-note">
              Forfeit runs on Stellar testnet, so the money has no real
              value. Pick how you want to connect.
            </p>
            <ul className="wallet-list">
              {walletConnectConfigured() ? (
                <li>
                  <button
                    type="button"
                    className="wallet-option"
                    disabled={busy}
                    onClick={() => void runConnect(connectWalletConnect)}
                  >
                    <span className="wallet-option-icon" aria-hidden="true">W</span>
                    <span className="wallet-option-text">
                      <strong>Open wallet app</strong>
                      <span>
                        Freighter, LOBSTR and other Stellar wallet apps.
                        Your wallet app opens, you approve, then you come
                        back here connected.
                      </span>
                    </span>
                  </button>
                  <p className="wallet-modal-note">
                    Using Hana and it does not appear in the wallet list?
                    Copy the link, open Hana, paste it in the Hana
                    browser, then tap Connect wallet there.
                  </p>
                  <button
                    type="button"
                    className="btn btn-secondary wallet-copy-link"
                    onClick={copySiteLink}
                  >
                    {linkCopied ? "Link copied" : "Copy link for Hana app"}
                  </button>
                </li>
              ) : (
                <li>
                  <div className="wallet-option wallet-option-static">
                    <span className="wallet-option-icon" aria-hidden="true">H</span>
                    <span className="wallet-option-text">
                      <strong>Hana, LOBSTR or Freighter app</strong>
                      <span>
                        Open this page inside your wallet app browser,
                        then tap Connect wallet. In Hana: copy the link
                        below, open Hana, paste it in the Hana browser.
                        Direct app opening is being switched on.
                      </span>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary wallet-copy-link"
                    onClick={copySiteLink}
                  >
                    {linkCopied ? "Link copied" : "Copy link for wallet app"}
                  </button>
                </li>
              )}
              <li>
                <button
                  type="button"
                  className="wallet-option"
                  disabled={busy}
                  onClick={() =>
                    void runConnect(() =>
                      connectWallet({ forceKitModal: true }),
                    )
                  }
                >
                  <span className="wallet-option-icon" aria-hidden="true">A</span>
                  <span className="wallet-option-text">
                    <strong>Connect in this browser</strong>
                    <span>
                      Albedo or xBull. You approve in a secure wallet
                      window, no app needed.
                    </span>
                  </span>
                </button>
              </li>
            </ul>
            <p className="wallet-modal-foot">
              Browser extension wallets only work on a computer. Nothing
              here sends you to a wallet website.
            </p>
            </div>
          </div>,
          document.body,
        )}
      {error && (
        <p className="wallet-connect-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
