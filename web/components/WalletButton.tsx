"use client";

// Connect wallet button and modal.
//
// Web wallets only (founder decision 22 Dec 19:30 GMT). One clean
// wallet list, same on phone, tablet and desktop: Albedo and xBull
// approve in a secure wallet window with no app install, Freighter
// is a browser extension row marked Not installed when absent,
// Hana appears inside its in-app browser, LOBSTR signer appears
// only when its extension is present. No app deep links, no store
// redirects, no QR, no explanation paragraphs. The app never asks
// for a seed phrase; approval happens in the wallet own window.
//
// The modal is portalled to document.body. It must never render
// inside the sticky header: the header uses backdrop-filter, which
// makes it the containing block for fixed descendants, so a fixed
// sheet inside it is sized to the 64px header instead of the
// screen and only its bottom strip shows.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  cachedWalletAvailability,
  cancelPendingConnect,
  connectRow,
  disconnectWallet,
  OPEN_MODAL_EVENT,
  preloadWalletAvailability,
  preloadWalletKit,
  shortAddress,
  useWallet,
  walletRows,
  WalletError,
  type WalletRow,
} from "../lib/wallet";

const EXPLORER = "https://stellar.expert/explorer/testnet/account/";

export default function WalletButton() {
  const wallet = useWallet();
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  // Null means detection is still running: the modal shows
  // skeleton rows, never an optimistic list that edits itself
  // about 2 seconds later when extension checks time out.
  const [availability, setAvailability] = useState<Record<
    string,
    boolean
  > | null>(null);
  const [rows, setRows] = useState<WalletRow[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Detect wallet availability on page load, cached for the
  // session, so Connect opens with the final stable list.
  useEffect(() => {
    let live = true;
    void preloadWalletAvailability().then((map) => {
      if (live) setAvailability(map);
    });
    return () => {
      live = false;
    };
  }, []);

  const openModal = useCallback(() => {
    // Warm the kit chunk now so the wallet tap can open its
    // approval popup inside the tap gesture on mobile browsers.
    preloadWalletKit();
    setRows(walletRows());
    // Final list immediately when detection already finished on
    // page load. Otherwise keep null and show skeleton rows
    // until the cached detection lands, then fill once.
    setAvailability(cachedWalletAvailability());
    void preloadWalletAvailability().then((map) => setAvailability(map));
    setError("");
    setBusyId("");
    setOpen(true);
  }, []);

  // Create and live pages call connectWallet(), which asks this
  // component to open the modal and resolves on connect.
  useEffect(() => {
    function onOpen() {
      if (!wallet) openModal();
    }
    window.addEventListener(OPEN_MODAL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_MODAL_EVENT, onOpen);
  }, [openModal, wallet]);

  const closeModal = useCallback(() => {
    setOpen(false);
    setBusyId("");
    cancelPendingConnect();
  }, []);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape") closeModal();
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [open, closeModal]);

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

  async function onRow(row: WalletRow) {
    if (busyId) return;
    setBusyId(row.id);
    setError("");
    try {
      await connectRow(row);
      setOpen(false);
    } catch (err) {
      setError(
        err instanceof WalletError
          ? err.message
          : "That wallet could not connect. Try again or pick another wallet.",
      );
    } finally {
      setBusyId("");
    }
  }

  async function copyAddress() {
    if (!wallet) return;
    try {
      await navigator.clipboard.writeText(wallet.address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard blocked: the address stays visible to copy manually.
    }
  }

  const detecting = availability === null;
  const visibleRows = detecting
    ? []
    : rows.filter(
        (row) => !(row.injectedOnly && availability[row.id] === false),
      );
  // Skeleton count matches the always-listed rows (Albedo, xBull,
  // Freighter, plus Hana when injected, which is known
  // synchronously), so sheet height does not jump when the real
  // list fills in. LOBSTR only ever appears when present; it
  // never flashes in and vanishes.
  const skeletonCount = rows.filter((row) => !row.injectedOnly || row.id === "hana").length;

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
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void disconnectWallet();
                }}
              >
                Disconnect
              </button>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-primary wallet-connect-btn"
          onPointerDown={() => {
            preloadWalletKit();
            void preloadWalletAvailability();
          }}
          onClick={openModal}
        >
          Connect wallet
        </button>
      )}
      {open &&
        mounted &&
        createPortal(
          <div
            className="wallet-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Connect wallet"
            onClick={closeModal}
          >
            <div
              className="wallet-modal"
              onClick={(ev) => ev.stopPropagation()}
            >
              <div className="wallet-modal-head">
                <h2>Connect wallet</h2>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={closeModal}
                  aria-label="Close"
                >
                  Close
                </button>
              </div>
              <p className="wallet-modal-note">
                Stellar testnet. Test money, no real value.
              </p>
              <ul
                className="wallet-list"
                aria-busy={detecting}
                aria-label={detecting ? "Checking wallets" : undefined}
              >
                {detecting &&
                  Array.from({ length: skeletonCount }, (_, i) => (
                    <li key={`skeleton-${i}`} aria-hidden="true">
                      <div className="wallet-option wallet-option-skeleton">
                        <span className="wallet-skeleton-icon" />
                        <span className="wallet-option-text">
                          <span className="wallet-skeleton-line wallet-skeleton-line-name" />
                          <span className="wallet-skeleton-line wallet-skeleton-line-sub" />
                        </span>
                      </div>
                    </li>
                  ))}
                {visibleRows.map((row) => {
                  const notInstalled =
                    row.extension && availability?.[row.id] === false;
                  return (
                    <li key={row.id}>
                      <button
                        type="button"
                        className="wallet-option"
                        disabled={Boolean(busyId) || notInstalled}
                        onClick={() => void onRow(row)}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          className="wallet-option-img"
                          src={row.icon}
                          alt=""
                          width={40}
                          height={40}
                          loading="lazy"
                          onError={(ev) => {
                            ev.currentTarget.style.display = "none";
                          }}
                        />
                        <span className="wallet-option-text">
                          <strong>{row.name}</strong>
                          <span>{row.sub}</span>
                        </span>
                        <span className="wallet-option-state">
                          {busyId === row.id
                            ? "Connecting..."
                            : notInstalled
                              ? "Not installed"
                              : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {busyId && (
                <p className="wallet-modal-note" role="status">
                  Approve in the wallet window. If no window appeared,
                  allow popups for this site, then tap the wallet again.
                </p>
              )}
              {error && (
                <div className="wallet-modal-error" role="alert">
                  <p>{error}</p>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
