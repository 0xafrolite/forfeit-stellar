"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const STORAGE_KEY = "forfeit:wallet";
const EXPLORER = "https://stellar.expert/explorer/testnet/account/";

interface SavedWallet {
  address: string;
  walletName: string;
  network: "testnet";
}

interface WalletOption {
  id: string;
  name: string;
  note: string;
  kind: "extension" | "web" | "app";
  installUrl: string;
  deepLink?: string;
}

const WALLETS: WalletOption[] = [
  {
    id: "freighter",
    name: "Freighter",
    note: "Browser extension by Stellar",
    kind: "extension",
    installUrl: "https://www.freighter.app/",
  },
  {
    id: "albedo",
    name: "Albedo",
    note: "Web wallet, approve in a popup",
    kind: "web",
    installUrl: "https://albedo.link/",
  },
  {
    id: "xbull",
    name: "xBull",
    note: "Extension and mobile app",
    kind: "app",
    installUrl: "https://xbull.app/",
    deepLink: "https://xbull.app/",
  },
  {
    id: "lobstr",
    name: "LOBSTR",
    note: "Mobile app wallet",
    kind: "app",
    installUrl: "https://lobstr.co/",
    deepLink: "https://lobstr.co/",
  },
  {
    id: "hana",
    name: "Hana",
    note: "Browser extension wallet",
    kind: "extension",
    installUrl: "https://www.hanawallet.io/",
  },
];

function shortAddress(address: string): string {
  return address.length > 12
    ? `${address.slice(0, 4)}...${address.slice(-4)}`
    : address;
}

function isStellarAddress(value: unknown): value is string {
  return typeof value === "string" && /^G[A-Z2-7]{55}$/.test(value);
}

/**
 * Stellar wallet connection on testnet.
 * Freighter and Albedo return an address through their approval flows.
 * App wallets open their app or install page. Nothing is faked: the
 * header only shows an address a wallet actually returned, or one the
 * user pasted after approving in their wallet app.
 */
export default function WalletButton() {
  const [saved, setSaved] = useState<SavedWallet | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState<string>("");
  const [error, setError] = useState("");
  const [pasteFor, setPasteFor] = useState<WalletOption | null>(null);
  const [pasteAddress, setPasteAddress] = useState("");
  const [copied, setCopied] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SavedWallet;
        if (isStellarAddress(parsed.address)) setSaved(parsed);
      }
    } catch {
      // Ignore broken storage, user can reconnect.
    }
  }, []);

  useEffect(() => {
    if (!modalOpen) return;
    closeRef.current?.focus();
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape") setModalOpen(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modalOpen]);

  const connect = useCallback((address: string, walletName: string) => {
    const next: SavedWallet = { address, walletName, network: "testnet" };
    setSaved(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Session-only connection still works.
    }
    setModalOpen(false);
    setPasteFor(null);
    setPasteAddress("");
    setError("");
    setBusy("");
  }, []);

  async function connectFreighter() {
    const w = window as unknown as Record<string, any>;
    const api = w.freighterApi ?? w.freighter;
    if (!api) {
      window.open("https://www.freighter.app/", "_blank", "noopener");
      setError(
        "Freighter was not found in this browser. Install it, switch it to testnet, then try again. On mobile, pick a wallet app below.",
      );
      return;
    }
    setBusy("freighter");
    setError("");
    try {
      let address: unknown;
      if (typeof api.requestAccess === "function") {
        const res = await api.requestAccess();
        address = res?.address ?? res?.publicKey;
      }
      if (!isStellarAddress(address) && typeof api.getPublicKey === "function") {
        address = await api.getPublicKey();
      }
      if (!isStellarAddress(address) && typeof api.getAddress === "function") {
        const res = await api.getAddress();
        address = res?.address;
      }
      if (!isStellarAddress(address)) {
        throw new Error("no address returned");
      }
      if (typeof api.getNetwork === "function") {
        const net = await api.getNetwork();
        const label = String(net?.network ?? net ?? "").toUpperCase();
        if (label && !label.includes("TEST")) {
          setError(
            "Your Freighter is not on testnet. Switch Freighter to testnet, then connect again. Forfeit runs on Stellar testnet.",
          );
          setBusy("");
          return;
        }
      }
      connect(address, "Freighter");
    } catch {
      setError("Freighter did not approve the connection. Try again, or pick another wallet.");
      setBusy("");
    }
  }

  function connectAlbedo() {
    setBusy("albedo");
    setError("");
    const popup = window.open(
      "https://albedo.link/intent?intent=public_key&app_name=Forfeit",
      "albedo-connect",
      "width=480,height=640",
    );
    if (!popup) {
      setBusy("");
      setError("Your browser blocked the Albedo popup. Allow popups for this site, then try again.");
      return;
    }
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      setBusy("");
      setError("Albedo did not answer. Approve the connection in the Albedo window, or pick another wallet.");
    }, 120000);
    function onMessage(ev: MessageEvent) {
      if (ev.origin !== "https://albedo.link") return;
      const data = ev.data as Record<string, unknown> | null;
      const address = data?.pubkey ?? data?.public_key ?? data?.address;
      if (isStellarAddress(address)) {
        window.clearTimeout(timeout);
        window.removeEventListener("message", onMessage);
        connect(address, "Albedo");
      }
    }
    window.addEventListener("message", onMessage);
  }

  function chooseWallet(wallet: WalletOption) {
    setError("");
    if (wallet.id === "freighter") return void connectFreighter();
    if (wallet.id === "albedo") return connectAlbedo();
    // App and extension wallets without a direct web approval flow here:
    // open the wallet so the user approves there, then confirm address.
    window.open(wallet.deepLink ?? wallet.installUrl, "_blank", "noopener");
    setPasteFor(wallet);
  }

  function submitPasted() {
    if (!pasteFor) return;
    const address = pasteAddress.trim();
    if (!isStellarAddress(address)) {
      setError("That does not look like a Stellar address. It starts with G and has 56 characters.");
      return;
    }
    connect(address, pasteFor.name);
  }

  function disconnect() {
    setSaved(null);
    setMenuOpen(false);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Nothing else to clean up.
    }
  }

  async function copyAddress() {
    if (!saved) return;
    try {
      await navigator.clipboard.writeText(saved.address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="wallet">
      {saved ? (
        <div className="wallet-connected">
          <button
            type="button"
            className="btn btn-secondary wallet-address"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
            title={`${saved.walletName} on Stellar testnet`}
          >
            <span className="wallet-dot" aria-hidden="true" />
            {shortAddress(saved.address)}
          </button>
          {menuOpen && (
            <div className="wallet-menu" role="menu">
              <p className="wallet-menu-head">
                {saved.walletName} · Stellar testnet
              </p>
              <p className="wallet-menu-address">{saved.address}</p>
              <button type="button" role="menuitem" onClick={copyAddress}>
                {copied ? "Copied" : "Copy address"}
              </button>
              <a
                role="menuitem"
                href={`${EXPLORER}${saved.address}`}
                target="_blank"
                rel="noreferrer"
              >
                View on explorer
              </a>
              <button type="button" role="menuitem" onClick={disconnect}>
                Disconnect
              </button>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-primary wallet-connect-btn"
          onClick={() => {
            setError("");
            setPasteFor(null);
            setModalOpen(true);
          }}
        >
          Connect wallet
        </button>
      )}

      {modalOpen && (
        <div
          className="wallet-modal-backdrop"
          role="presentation"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setModalOpen(false);
          }}
        >
          <div
            className="wallet-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="wallet-modal-title"
          >
            <div className="wallet-modal-head">
              <h2 id="wallet-modal-title">Connect a wallet</h2>
              <button
                ref={closeRef}
                type="button"
                className="tour-close"
                aria-label="Close wallet connection"
                onClick={() => setModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <p className="wallet-modal-note">
              Forfeit runs on Stellar testnet. Pick a Stellar wallet. You
              will approve the connection in your wallet.
            </p>

            <ul className="wallet-list">
              {WALLETS.map((wallet) => (
                <li key={wallet.id}>
                  <button
                    type="button"
                    className="wallet-option"
                    disabled={busy !== ""}
                    onClick={() => chooseWallet(wallet)}
                  >
                    <span className="wallet-option-icon" aria-hidden="true">
                      {wallet.name.slice(0, 1)}
                    </span>
                    <span className="wallet-option-text">
                      <strong>{wallet.name}</strong>
                      <span>{wallet.note}</span>
                    </span>
                    <span className="wallet-option-state">
                      {busy === wallet.id ? "Waiting for approval..." : "Connect"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            {pasteFor && (
              <div className="wallet-paste">
                <p>
                  We opened {pasteFor.name} for you. Approve there, then
                  paste your Stellar address to finish connecting.
                </p>
                <label htmlFor="wallet-paste-address">
                  Your {pasteFor.name} address
                </label>
                <input
                  id="wallet-paste-address"
                  value={pasteAddress}
                  onChange={(e) => setPasteAddress(e.target.value)}
                  placeholder="G... (56 characters)"
                  autoComplete="off"
                />
                <button type="button" className="btn btn-primary" onClick={submitPasted}>
                  Finish connecting
                </button>
                <p className="hint">
                  No {pasteFor.name} yet?{" "}
                  <a href={pasteFor.installUrl} target="_blank" rel="noreferrer">
                    Get {pasteFor.name}
                  </a>
                  , switch it to testnet, then come back.
                </p>
              </div>
            )}

            {error && (
              <p className="field-error wallet-error" role="alert">
                {error}
              </p>
            )}
            <p className="hint wallet-modal-foot">
              New to Stellar wallets? Freighter is free and takes a minute.
              Testnet money has no real value.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
