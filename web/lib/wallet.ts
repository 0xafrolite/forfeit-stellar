"use client";

// Wallet connection through the official Stellar Wallets Kit
// (@creit.tech/stellar-wallets-kit, pinned in package.json).
//
// The kit owns the connect modal, the wallet approval flows and
// transaction signing for Freighter (now Varial), Albedo, xBull,
// LOBSTR and Hana. This module only:
// - lazy loads the kit in the browser when the user acts (it is never
//   imported during server rendering),
// - pins it to Stellar testnet,
// - keeps a small validated copy of the connected address so the
//   header and live pages agree, and broadcasts changes.
//
// There is no paste-an-address path any more. An address only appears
// here after a wallet approved it, so nobody can type in someone
// else's address and look connected as them. Signing always happens
// inside the wallet; this app never sees a secret key.

import { useEffect, useState } from "react";
import { isValidStellarAddress } from "./validate";

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const STORAGE_KEY = "forfeit:wallet:v2";
const LEGACY_KEY = "forfeit:wallet";
const EVENT_NAME = "forfeit:wallet-changed";

export interface ConnectedWallet {
  address: string;
  /** Kit module id, for example "varial", "albedo", "xbull". */
  walletId: string;
  /** Display name reported by the kit module. */
  walletName: string;
}

const WALLET_NAMES: Record<string, string> = {
  varial: "Freighter",
  freighter: "Freighter",
  albedo: "Albedo",
  xbull: "xBull",
  lobstr: "LOBSTR",
  hana: "Hana",
};

export function walletDisplayName(id: string): string {
  return WALLET_NAMES[id] ?? id;
}

function readStored(): ConnectedWallet | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ConnectedWallet>;
    if (!isValidStellarAddress(parsed.address)) return null;
    const walletId =
      typeof parsed.walletId === "string" && /^[a-z0-9-]{1,32}$/.test(parsed.walletId)
        ? parsed.walletId
        : "";
    if (!walletId) return null;
    return {
      address: parsed.address,
      walletId,
      walletName: walletDisplayName(walletId),
    };
  } catch {
    return null;
  }
}

function store(wallet: ConnectedWallet | null) {
  try {
    if (wallet) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
    else window.localStorage.removeItem(STORAGE_KEY);
    // Drop the old paste-an-address record so it can never resurrect
    // an unverified connection.
    window.localStorage.removeItem(LEGACY_KEY);
  } catch {
    // Storage blocked: connection still works for this session.
  }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: wallet }));
}

/** Current connected wallet, kept in sync across components and tabs. */
export function useWallet(): ConnectedWallet | null {
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);

  useEffect(() => {
    setWallet(readStored());
    function onChange(ev: Event) {
      const detail = (ev as CustomEvent<ConnectedWallet | null>).detail;
      setWallet(detail && isValidStellarAddress(detail.address) ? detail : null);
    }
    function onStorage(ev: StorageEvent) {
      if (ev.key === STORAGE_KEY) setWallet(readStored());
    }
    window.addEventListener(EVENT_NAME, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT_NAME, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return wallet;
}

// The kit is a singleton with its own modal DOM. Load it once, on
// first use, in the browser only.
type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;
let kitPromise: Promise<Kit> | null = null;

async function loadKit(): Promise<Kit> {
  if (!kitPromise) {
    kitPromise = (async () => {
      const [
        { StellarWalletsKit },
        { Networks },
        { FreighterModule },
        { AlbedoModule },
        { xBullModule },
        { LobstrModule },
        { HanaModule },
      ] = await Promise.all([
        import("@creit.tech/stellar-wallets-kit/sdk"),
        import("@creit.tech/stellar-wallets-kit/types"),
        import("@creit.tech/stellar-wallets-kit/modules/freighter"),
        import("@creit.tech/stellar-wallets-kit/modules/albedo"),
        import("@creit.tech/stellar-wallets-kit/modules/xbull"),
        import("@creit.tech/stellar-wallets-kit/modules/lobstr"),
        import("@creit.tech/stellar-wallets-kit/modules/hana"),
      ]);
      StellarWalletsKit.init({
        modules: [
          new FreighterModule(),
          new AlbedoModule(),
          new xBullModule(),
          new LobstrModule(),
          new HanaModule(),
        ],
        network: Networks.TESTNET,
        authModal: { showInstallLabel: true, hideUnsupportedWallets: false },
        theme: {
          background: "#ffffff",
          "background-secondary": "#f1efe9",
          "foreground-strong": "#171713",
          foreground: "#171713",
          "foreground-secondary": "#5c5c55",
          primary: "#0d6e3f",
          "primary-foreground": "#ffffff",
          transparent: "transparent",
          lighter: "#f7f6f3",
          light: "#f1efe9",
          "light-gray": "#e3e0d8",
          gray: "#5c5c55",
          danger: "#b3261e",
          border: "#e3e0d8",
          shadow: "rgba(23, 23, 19, 0.16)",
          "border-radius": "16px",
          "font-family":
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        },
      });
      return StellarWalletsKit;
    })().catch((err) => {
      kitPromise = null;
      throw err;
    });
  }
  return kitPromise;
}

export class WalletError extends Error {}

/**
 * Open the official kit modal and connect. Resolves with the wallet
 * the user approved in their own wallet app or extension.
 */
export async function connectWallet(): Promise<ConnectedWallet> {
  const kit = await loadKit();
  let address: string;
  try {
    ({ address } = await kit.authModal());
  } catch {
    throw new WalletError(
      "Connection was cancelled or the wallet did not approve. Nothing was connected.",
    );
  }
  if (!isValidStellarAddress(address)) {
    throw new WalletError("That wallet returned an address we could not verify. Try again.");
  }
  let walletId = "";
  try {
    walletId = kit.selectedModule.productId;
  } catch {
    walletId = "";
  }
  if (!walletId) {
    throw new WalletError("We could not tell which wallet connected. Try again.");
  }

  // Network check: wallets that report a network must be on testnet.
  // Some wallets always sign for the passphrase we pass in, and report
  // testnet because the kit is pinned to it. If a wallet reports a
  // different network, stop instead of pretending.
  try {
    const net = await kit.getNetwork();
    if (net.networkPassphrase && net.networkPassphrase !== TESTNET_PASSPHRASE) {
      await kit.disconnect().catch(() => undefined);
      throw new WalletError(
        "Your wallet is not on Stellar testnet. Switch it to testnet, then connect again. Forfeit only uses testnet, so no real money is ever at risk.",
      );
    }
  } catch (err) {
    if (err instanceof WalletError) throw err;
    // Wallet does not report a network. Signing still passes the
    // testnet passphrase explicitly, and the wallet shows the user
    // exactly what they approve.
  }

  const wallet: ConnectedWallet = {
    address,
    walletId,
    walletName: walletDisplayName(walletId),
  };
  store(wallet);
  return wallet;
}

export async function disconnectWallet(): Promise<void> {
  try {
    const kit = await loadKit();
    await kit.disconnect();
  } catch {
    // Even if the kit cannot be reached, clear our own record.
  }
  store(null);
}

/**
 * Ask the connected wallet to sign a transaction XDR for testnet.
 * The wallet shows the user what they are signing. Returns the
 * signed XDR. Throws WalletError with plain copy on refusal.
 */
export async function signWithWallet(
  xdr: string,
  address: string,
): Promise<string> {
  const kit = await loadKit();
  // Make sure the kit signs with the wallet the user connected here,
  // even after a page reload.
  const stored = readStored();
  if (stored && stored.address === address) {
    try {
      kit.setWallet(stored.walletId);
    } catch {
      // Unknown module id: fall through, signing will fail plainly.
    }
  }
  try {
    const { signedTxXdr, signerAddress } = await kit.signTransaction(xdr, {
      networkPassphrase: TESTNET_PASSPHRASE,
      address,
    });
    if (!signedTxXdr) throw new Error("empty signature");
    if (signerAddress && signerAddress !== address) {
      throw new WalletError(
        "A different account signed than the one connected. Nothing was sent. Switch accounts in your wallet and try again.",
      );
    }
    return signedTxXdr;
  } catch (err) {
    if (err instanceof WalletError) throw err;
    throw new WalletError(
      "Your wallet did not sign. Nothing was sent. Check your wallet is on testnet and approve the request to continue.",
    );
  }
}

export function shortAddress(address: string): string {
  return address.length > 12
    ? `${address.slice(0, 4)}...${address.slice(-4)}`
    : address;
}
