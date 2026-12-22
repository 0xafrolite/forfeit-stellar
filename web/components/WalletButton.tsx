"use client";

// Connect wallet button and modal.
//
// One clean wallet list, like top Web3 products: tap a wallet row,
// approve in that wallet, come back connected. Rows only include
// wallets that truly work on this device (see walletRows in
// lib/wallet.ts): wallet apps on mobile through WalletConnect deep
// links, Albedo/xBull in browser, extensions on desktop, QR scan
// on desktop. No explanation paragraphs, no dead ends.
//
// The modal is portalled to document.body. It must never render
// inside the sticky header: the header uses backdrop-filter, which
// makes it the containing block for fixed descendants, so a fixed
// sheet inside it is sized to the 64px header instead of the
// screen and only its bottom strip shows.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  cancelPendingConnect,
  connectRow,
  detectAvailability,
  disconnectWallet,
  hanaInjected,
  isMobileBrowser,
  OPEN_MODAL_EVENT,
  shortAddress,
  useWallet,
  validateStoredSession,
  walletRows,
  WalletError,
  type WalletRow,
} from "../lib/wallet";

const EXPLORER = "https://stellar.expert/explorer/testnet/account/";

type View =
  | { kind: "list" }
  | { kind: "preflight"; row: WalletRow }
  | { kind: "waiting"; row: WalletRow; uri: string }
  | { kind: "qr"; row: WalletRow; uri: string; qr: string };

export default function WalletButton() {
  const wallet = useWallet();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>({ kind: "list" });
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [availability, setAvailability] = useState<Record<string, boolean>>({});
  const [rows, setRows] = useState<WalletRow[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    void validateStoredSession();
  }, []);

  const openModal = useCallback(() => {
    setRows(walletRows());
    setView({ kind: "list" });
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

  // Mark extension rows that are not installed.
  useEffect(() => {
    if (!open || rows.length === 0) return;
    let live = true;
    void detectAvailability(rows).then((map) => {
      if (live) setAvailability(map);
    });
    return () => {
      live = false;
    };
  }, [open, rows]);

  const closeModal = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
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
    // Wallet apps only accept a stellar:testnet pairing when the
    // app itself is set to Testnet. In mainnet mode LOBSTR shows
    // "did not request a Stellar WalletConnect connection" and
    // Freighter ignores it, so warn before the deep link fires.
    if (row.kind === "app") {
      setError("");
      setView({ kind: "preflight", row });
      return;
    }
    await startConnect(row);
  }

  async function startConnect(row: WalletRow) {
    if (busyId) return;
    setBusyId(row.id);
    setError("");
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      await connectRow(row, {
        signal: abort.signal,
        onUri: (uri) => {
          if (row.kind === "qr") {
            void import("qrcode")
              .then((QR) =>
                QR.toDataURL(uri, { width: 264, margin: 1 }),
              )
              .then((qr) => setView({ kind: "qr", row, uri, qr }))
              .catch(() => setView({ kind: "waiting", row, uri }));
          } else if (row.kind === "app") {
            setView({ kind: "waiting", row, uri });
          }
        },
      });
      setOpen(false);
      setView({ kind: "list" });
    } catch (err) {
      if (err instanceof WalletError && err.code === "aborted") {
        setView({ kind: "list" });
        return;
      }
      setView({ kind: "list" });
      setError(
        err instanceof WalletError
          ? err.message
          : "That wallet could not connect. Try again or pick another wallet.",
      );
    } finally {
      setBusyId("");
      abortRef.current = null;
    }
  }

  async function copyText(text: string, done: () => void) {
    try {
      await navigator.clipboard.writeText(text);
      done();
      window.setTimeout(() => {
        setCopied(false);
        setLinkCopied(false);
      }, 2500);
    } catch {
      // Clipboard blocked: the link stays visible to copy manually.
    }
  }

  const showHanaFooter =
    isMobileBrowser() && !hanaInjected();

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
              <button
                type="button"
                role="menuitem"
                onClick={() => copyText(wallet.address, () => setCopied(true))}
              >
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

              {view.kind === "list" && (
                <>
                  <ul className="wallet-list">
                    {rows.map((row) => {
                      const notInstalled =
                        row.kind === "extension" &&
                        availability[row.id] === false;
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
                                ? "Opening..."
                                : notInstalled
                                  ? "Not installed"
                                  : ""}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {error && (
                    <div className="wallet-modal-error" role="alert">
                      <p>{error}</p>
                    </div>
                  )}
                  {showHanaFooter && (
                    <p className="wallet-modal-foot">
                      Using Hana?{" "}
                      <button
                        type="button"
                        className="wallet-foot-link"
                        onClick={() =>
                          copyText(window.location.href, () =>
                            setLinkCopied(true),
                          )
                        }
                      >
                        {linkCopied
                          ? "Link copied, paste it in the Hana browser"
                          : "Copy link and open it in the Hana browser"}
                      </button>
                    </p>
                  )}
                </>
              )}

              {view.kind === "preflight" && (
                <div className="wallet-waiting">
                  <p className="wallet-waiting-title">
                    Set {view.row.name} to Testnet first
                  </p>
                  <p className="wallet-modal-note">
                    Forfeit runs on Stellar testnet. Wallet apps
                    only accept this connection when the app itself
                    is set to Testnet. In mainnet mode the app will
                    say this service did not request a Stellar
                    WalletConnect connection.
                  </p>
                  <p className="wallet-modal-note">
                    Open {view.row.name}, go to Settings, then
                    Network, choose Testnet, come back here and tap
                    Continue. Or skip the app and use Albedo or
                    xBull in this browser, they work on testnet
                    with no setup.
                  </p>
                  <div className="wallet-waiting-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void startConnect(view.row)}
                    >
                      {view.row.name} is on Testnet, continue
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setView({ kind: "list" })}
                    >
                      Back to wallets
                    </button>
                  </div>
                </div>
              )}

              {view.kind === "waiting" && (
                <div className="wallet-waiting">
                  <span className="wallet-spinner" aria-hidden="true" />
                  <p className="wallet-waiting-title">
                    Approve in {view.row.name}
                  </p>
                  <p className="wallet-modal-note">
                    Your wallet app should be open. Approve the
                    connection there, then come back here. If the
                    app says this service did not request a Stellar
                    WalletConnect connection, the app is still on
                    mainnet: switch it to Testnet in Settings, then
                    tap Cancel and try again.
                  </p>
                  <div className="wallet-waiting-actions">
                    {view.row.deepLink && (
                      <a
                        className="btn btn-primary"
                        href={view.row.deepLink(view.uri)}
                      >
                        Open {view.row.name} again
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        abortRef.current?.abort();
                        setView({ kind: "list" });
                        setBusyId("");
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                  {view.row.storeUrl && (
                    <p className="wallet-modal-foot">
                      App did not open?{" "}
                      <a
                        href={view.row.storeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Get {view.row.name}
                      </a>
                    </p>
                  )}
                </div>
              )}

              {view.kind === "qr" && (
                <div className="wallet-waiting">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    className="wallet-qr"
                    src={view.qr}
                    alt="WalletConnect pairing QR code"
                    width={264}
                    height={264}
                  />
                  <p className="wallet-waiting-title">
                    Scan with your wallet app
                  </p>
                  <p className="wallet-modal-note">
                    Set the app to Testnet first, then scan.
                    Approve in the app and this page connects.
                  </p>
                  <div className="wallet-waiting-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() =>
                        copyText(view.uri, () => setLinkCopied(true))
                      }
                    >
                      {linkCopied ? "Pairing link copied" : "Copy pairing link"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        abortRef.current?.abort();
                        setView({ kind: "list" });
                        setBusyId("");
                      }}
                    >
                      Back
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
