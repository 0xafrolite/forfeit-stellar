"use client";

// Wallet connection for Forfeit, Stellar testnet only.
//
// Founder decision 22 Dec 19:30 GMT: web wallets only. The mobile
// app deep link flow (WalletConnect app rows, QR, testnet
// preflight, store redirects) is removed entirely. It behaved
// differently per device, sent people to app stores when the app
// was missing, and wallets in mainnet mode rejected testnet
// pairing. One clean web wallet modal now serves phone, tablet
// and desktop the same way.
//
// Rows: Albedo and xBull approve in a secure wallet window on any
// device, no app install needed. Freighter is a browser extension
// row, marked Not installed when absent, never a store redirect.
// Hana appears only when its provider is injected (inside the Hana
// in-app browser). LOBSTR signer appears only when its extension
// provider is detected. All connect through the official Stellar
// Wallets Kit modules directly: setWallet(id) then getAddress().
// The kit auth modal is not used.
//
// The app never asks for a seed phrase or private key. Approval
// and signing happen in the wallet own window or extension. An
// address only appears here after a wallet approved it, signing
// is pinned to the testnet passphrase, and a wallet reporting a
// different network is disconnected with a plain error.

import { useEffect, useState } from "react";
import { isValidStellarAddress } from "./validate";

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const STORAGE_KEY = "forfeit:wallet:v2";
const LEGACY_KEY = "forfeit:wallet";
const EVENT_NAME = "forfeit:wallet-changed";
export const OPEN_MODAL_EVENT = "forfeit:open-wallet-modal";

export interface ConnectedWallet {
  address: string;
  /** Kit module id, for example "albedo" or "varial". */
  walletId: string;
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

function injected(): Record<string, unknown> {
  return window as unknown as Record<string, unknown>;
}

export function hanaInjected(): boolean {
  if (typeof window === "undefined") return false;
  const hana = injected().hanaWallet as { stellar?: unknown } | undefined;
  return Boolean(hana?.stellar);
}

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
      typeof parsed.walletId === "string" && parsed.walletId in WALLET_NAMES
        ? parsed.walletId
        : "";
    if (!walletId) return null;
    return {
      address: parsed.address,
      walletId,
      walletName:
        typeof parsed.walletName === "string" && parsed.walletName
          ? parsed.walletName
          : walletDisplayName(walletId),
    };
  } catch {
    return null;
  }
}

function store(wallet: ConnectedWallet | null) {
  try {
    if (wallet) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
    else window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_KEY);
  } catch {
    // Storage blocked: connection still works for this session.
  }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: wallet }));
  if (wallet && pendingConnect) {
    pendingConnect.resolve(wallet);
    pendingConnect = null;
  }
}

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

export class WalletError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Wallet rows for the modal. Same list on phone, tablet, desktop.
// ---------------------------------------------------------------------------

export interface WalletRow {
  id: string;
  name: string;
  sub: string;
  icon: string;
  moduleId: string;
  /** Extension rows get an availability check and a Not installed mark. */
  extension?: boolean;
  /** Only listed when the provider is actually present. */
  injectedOnly?: boolean;
}

const ICON = "https://stellar.creit.tech/wallet-icons";

export function walletRows(): WalletRow[] {
  const rows: WalletRow[] = [
    {
      id: "albedo", name: "Albedo", sub: "Approve in a secure window",
      icon: `${ICON}/albedo.png`, moduleId: "albedo",
    },
    {
      id: "xbull", name: "xBull", sub: "Approve in a secure window",
      icon: `${ICON}/xbull.png`, moduleId: "xbull",
    },
    {
      id: "varial", name: "Freighter", sub: "Browser extension",
      icon: `${ICON}/varial.png`, moduleId: "varial", extension: true,
    },
  ];
  if (hanaInjected()) {
    rows.push({
      id: "hana", name: "Hana", sub: "Connected through this browser",
      icon: `${ICON}/hana.png`, moduleId: "hana", injectedOnly: true,
    });
  }
  rows.push({
    id: "lobstr", name: "LOBSTR", sub: "Signer extension",
    icon: `${ICON}/lobstr.png`, moduleId: "lobstr",
    extension: true, injectedOnly: true,
  });
  return rows;
}

/**
 * Availability for extension rows. Freighter stays listed and gets
 * marked Not installed when absent. Injected-only rows (LOBSTR
 * signer) are hidden by the modal when unavailable, so nobody
 * taps a wallet that cannot answer on this device.
 */
export async function detectAvailability(
  rows: WalletRow[],
): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  const targets = rows.filter((r) => r.extension);
  if (targets.length === 0) return out;
  try {
    const { modules } = await loadKit();
    await Promise.all(
      targets.map(async (r) => {
        try {
          out[r.id] = await modules[r.moduleId].isAvailable();
        } catch {
          out[r.id] = false;
        }
      }),
    );
  } catch {
    // Detection failed: mark extension rows unavailable so the
    // modal list is still final and stable, never optimistic.
    for (const r of targets) out[r.id] = false;
  }
  return out;
}

// Availability detection is slow by design: when an extension is
// absent, Freighter isAvailable waits out a 2 second postMessage
// timeout before answering false. Running it after the modal
// opened made the founder see LOBSTR vanish and Freighter grey
// out about 2 seconds in, with the sheet shrinking. So detection
// runs once, early (page load and Connect pointer-down), and the
// result is cached for the session. The modal opens with the
// final list, or with skeleton rows if detection is still
// running. It never renders an optimistic list that later edits
// itself.
let availabilityCache: Record<string, boolean> | null = null;
let availabilityPromise: Promise<Record<string, boolean>> | null = null;

export function cachedWalletAvailability(): Record<string, boolean> | null {
  return availabilityCache;
}

export function preloadWalletAvailability(): Promise<
  Record<string, boolean>
> {
  if (availabilityCache) return Promise.resolve(availabilityCache);
  if (!availabilityPromise) {
    availabilityPromise = detectAvailability(walletRows())
      .then((map) => {
        availabilityCache = map;
        return map;
      })
      .catch(() => {
        availabilityPromise = null;
        const map: Record<string, boolean> = {};
        availabilityCache = map;
        return map;
      });
  }
  return availabilityPromise;
}

// ---------------------------------------------------------------------------
// Stellar Wallets Kit modules (web wallets only)
// ---------------------------------------------------------------------------

type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;
interface KitModule {
  productId: string;
  isAvailable(): Promise<boolean>;
  getAddress(): Promise<{ address: string }>;
}
let kitPromise: Promise<{ kit: Kit; modules: Record<string, KitModule> }> | null =
  null;

async function loadKit() {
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
      const list = [
        new FreighterModule(),
        new AlbedoModule(),
        new xBullModule(),
        new LobstrModule(),
        new HanaModule(),
      ] as unknown as KitModule[];
      StellarWalletsKit.init({
        modules: list as never,
        network: Networks.TESTNET,
      });
      const modules: Record<string, KitModule> = {};
      for (const m of list) modules[m.productId] = m;
      return { kit: StellarWalletsKit, modules };
    })().catch((err) => {
      kitPromise = null;
      throw err;
    });
  }
  return kitPromise;
}

/**
 * Wallets Kit modules throw plain objects, not Error instances:
 * parseError in the kit returns { code, message, ext }, and Albedo
 * rejects with { message, code } (code -4 means the user closed or
 * rejected the dialog). String(err) on those prints
 * "[object Object]", which is the bug the founder saw on
 * 22 Dec 20:05 GMT. Always extract fields, never stringify raw.
 */
export function describeWalletError(err: unknown): {
  message: string;
  code?: string;
} {
  if (typeof err === "string" && err.trim()) return { message: err.trim() };
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    const nested =
      e.error && typeof e.error === "object"
        ? (e.error as Record<string, unknown>)
        : null;
    const rawCode = e.code ?? nested?.code;
    const code =
      typeof rawCode === "number" || typeof rawCode === "string"
        ? String(rawCode)
        : undefined;
    const rawMessage = e.message ?? nested?.message ?? e.ext ?? nested?.ext;
    if (typeof rawMessage === "string" && rawMessage.trim()) {
      return { message: rawMessage.trim(), code };
    }
    if (err instanceof Error && err.message) {
      return { message: err.message, code };
    }
    if (typeof e.name === "string" && e.name) {
      return { message: e.name, code };
    }
    try {
      const json = JSON.stringify(err);
      if (json && json !== "{}") return { message: json.slice(0, 200), code };
    } catch {
      // Circular object: fall through to the plain fallback.
    }
    return {
      message: code
        ? `the wallet reported error code ${code} with no message`
        : "the wallet gave no error details",
      code,
    };
  }
  return { message: "the wallet gave no error details" };
}

function mapModuleError(err: unknown, row: WalletRow): WalletError {
  const { message: detail, code } = describeWalletError(err);
  console.error(`Wallet connect failed (${row.id})`, err);
  if (/not installed|not connected|not available|no provider/i.test(detail)) {
    return new WalletError(
      `${row.name} is not installed in this browser. Pick Albedo or xBull, they work here with no install.`,
      "not_installed",
    );
  }
  // Albedo code -4: dialog closed or rejected by the user. That is
  // a cancel, not a technical failure, and copy must say so.
  if (code === "-4" || /reject|denied|cancel|closed|declined/i.test(detail)) {
    return new WalletError(
      `Connection closed in ${row.name} before approval. Nothing was connected. Tap ${row.name} again and approve in the wallet window to connect.`,
      "rejected",
    );
  }
  return new WalletError(
    `${row.name} could not connect: ${detail.slice(0, 160)}${code ? ` (code ${code})` : ""}. Tap ${row.name} to try again, or pick another wallet.`,
    "module_error",
  );
}

/**
 * Warm the kit chunk as soon as the modal opens. Albedo and xBull
 * call window.open for their approval window; mobile browsers
 * block popups that are not tied to the tap, and a first-tap
 * dynamic import spends that gesture on the network. Preloading
 * keeps the tap to approval window path synchronous enough.
 */
export function preloadWalletKit(): void {
  void loadKit().catch(() => undefined);
}

const CONNECT_TIMEOUT_MS = 90_000;

/** Connect the web wallet the user tapped in the modal. */
export async function connectRow(row: WalletRow): Promise<ConnectedWallet> {
  const { kit } = await loadKit();
  let address: string;
  let timedOut = false;
  try {
    kit.setWallet(row.moduleId);
    // fetchAddress, not getAddress: in kit 2.8.0 getAddress only
    // returns the kit cached activeAddress and throws
    // { code: -1, message: "No wallet has been connected." } when
    // nobody has connected yet. Calling it here made EVERY row
    // fail instantly with that plain object, which String(err)
    // then printed as [object Object]. fetchAddress is the call
    // that asks the selected module for the address, which is
    // what opens the Albedo/xBull approval window or the
    // extension prompt. Verified in kit sdk/kit.js source.
    // If the approval popup is blocked, Albedo and xBull promises
    // can hang forever with no rejection. Bound the wait and say
    // what to do instead of spinning or printing a raw object.
    ({ address } = await Promise.race([
      kit.fetchAddress(),
      new Promise<never>((_, reject) => {
        window.setTimeout(() => {
          timedOut = true;
          reject(
            new WalletError(
              `No answer from ${row.name}. If no wallet window appeared, your browser blocked the popup: allow popups for this site, then tap ${row.name} again. If the window is open, approve there to finish.`,
              "popup_blocked_or_timeout",
            ),
          );
        }, CONNECT_TIMEOUT_MS);
      }),
    ]));
  } catch (err) {
    if (err instanceof WalletError) throw err;
    throw mapModuleError(err, row);
  }
  if (timedOut) {
    throw new WalletError(
      `${row.name} answered too late, so nothing was connected. Tap ${row.name} again.`,
      "popup_blocked_or_timeout",
    );
  }
  if (!isValidStellarAddress(address)) {
    throw new WalletError(
      `${row.name} returned an address we could not verify. Try again.`,
      "bad_address",
    );
  }
  // Wallets that report a network must be on testnet.
  try {
    const net = await kit.getNetwork();
    if (net.networkPassphrase && net.networkPassphrase !== TESTNET_PASSPHRASE) {
      await kit.disconnect().catch(() => undefined);
      throw new WalletError(
        `Your ${row.name} wallet is not on Stellar testnet. Switch it to testnet in the wallet, then connect again.`,
        "wrong_network",
      );
    }
  } catch (err) {
    if (err instanceof WalletError) throw err;
    // No network reported: signing passes the testnet passphrase.
  }
  const wallet: ConnectedWallet = {
    address,
    walletId: row.moduleId,
    walletName: row.name,
  };
  store(wallet);
  return wallet;
}

// ---------------------------------------------------------------------------
// Modal request plumbing: create/live pages call connectWallet(),
// WalletButton owns the modal and resolves through store().
// ---------------------------------------------------------------------------

let pendingConnect: {
  resolve: (w: ConnectedWallet) => void;
  reject: (e: Error) => void;
} | null = null;

export function connectWallet(): Promise<ConnectedWallet> {
  const existing = readStored();
  if (existing) return Promise.resolve(existing);
  return new Promise<ConnectedWallet>((resolve, reject) => {
    pendingConnect = { resolve, reject };
    window.dispatchEvent(new CustomEvent(OPEN_MODAL_EVENT));
  });
}

/** Called by the modal when the user closes it without connecting. */
export function cancelPendingConnect() {
  if (pendingConnect) {
    pendingConnect.reject(
      new WalletError("Connection cancelled.", "aborted"),
    );
    pendingConnect = null;
  }
}

export async function disconnectWallet(): Promise<void> {
  try {
    const { kit } = await loadKit();
    await kit.disconnect();
  } catch {
    // Even if the wallet cannot be reached, clear our own record.
  }
  store(null);
}

export async function signWithWallet(
  xdr: string,
  address: string,
): Promise<string> {
  const stored = readStored();
  const { kit } = await loadKit();
  if (stored && stored.address === address) {
    try {
      kit.setWallet(stored.walletId);
    } catch {
      // Unknown module id: signing will fail plainly below.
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
        "wrong_signer",
      );
    }
    return signedTxXdr;
  } catch (err) {
    if (err instanceof WalletError) throw err;
    const { message: detail, code } = describeWalletError(err);
    console.error("Wallet signing failed", err);
    if (code === "-4" || /reject|denied|cancel|declined/i.test(detail)) {
      throw new WalletError(
        "Signing closed in your wallet before approval. Nothing was sent.",
        "rejected",
      );
    }
    throw new WalletError(
      `Your wallet did not sign: ${detail.slice(0, 160)}${code ? ` (code ${code})` : ""}. Nothing was sent.`,
      "sign_failed",
    );
  }
}

export function shortAddress(address: string): string {
  return address.length > 12
    ? `${address.slice(0, 4)}...${address.slice(-4)}`
    : address;
}
