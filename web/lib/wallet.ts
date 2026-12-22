"use client";

// Wallet connection for Forfeit, Stellar testnet only.
//
// Architecture (22 Dec founder escalation, see README):
// - One clean wallet list modal owned by this app (WalletButton).
//   No Reown AppKit modal: the kit WalletConnect module delegates
//   its picker to AppKit, whose wallet-list API returns 403 for
//   origins missing from the Reown project domain allowlist, so the
//   picker never rendered and the failure surfaced as a fake
//   "cancelled". AppKit is also configured for EVM mainnet inside
//   the kit module, which is wrong for a Stellar-only product.
// - Browser and extension wallets (Freighter, Albedo, xBull, Hana,
//   LOBSTR signer) connect through the official Stellar Wallets
//   Kit modules directly: setWallet(id) then getAddress(). The kit
//   auth modal is not used.
// - Wallet apps (Freighter, LOBSTR, Scopuly) connect through
//   WalletConnect only when the app itself is set to Testnet.
//   Founder phone test 22 Dec 19:21 GMT: LOBSTR in mainnet mode
//   rejected our stellar:testnet proposal with "This service did
//   not request a Stellar WalletConnect connection." Freighter
//   mobile docs list stellar:pubnet and stellar:testnet, and
//   Stellar dev docs say Varial Mobile only connects on the
//   network it is set to. So the modal shows a testnet preflight
//   before any app deep link fires, instead of a dead tap.
//   WalletConnect SignClient directly (@walletconnect/sign-client,
//   official protocol client). Tapping a wallet row creates a
//   pairing URI and deep links into that app
//   (freighterwallet://wc?uri=..., lobstr://wc?uri=...,
//   scopuly://wc?uri=..., schemes from the WalletConnect explorer
//   registry). Desktop shows the same URI as a QR code.
// - Hana has no WalletConnect registry entry, so there is no app
//   deep link to offer. Inside the Hana in-app browser the
//   injected provider is detected and Hana appears as a normal row.
//   Outside it, one footer line offers copy-link for Hana browser.
// - Signing: kit modules for browser wallets, SignClient request
//   stellar_signXDR on chain stellar:testnet for wallet apps.
//   The app never sees a secret key, and an address only appears
//   here after a wallet approved it.

import { useEffect, useState } from "react";
import { isValidStellarAddress } from "./validate";

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const STORAGE_KEY = "forfeit:wallet:v2";
const LEGACY_KEY = "forfeit:wallet";
const EVENT_NAME = "forfeit:wallet-changed";
export const OPEN_MODAL_EVENT = "forfeit:open-wallet-modal";

export interface ConnectedWallet {
  address: string;
  /** Module id ("varial", "albedo", ...) or "wc:freighter" style. */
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
  scopuly: "Scopuly",
  wallet_connect: "WalletConnect",
  "wc:freighter": "Freighter",
  "wc:lobstr": "LOBSTR",
  "wc:scopuly": "Scopuly",
  "wc:qr": "WalletConnect",
};

const WALLETCONNECT_PROJECT_ID =
  process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() ?? "";

export function walletConnectConfigured(): boolean {
  return /^[a-zA-Z0-9-]{16,64}$/.test(WALLETCONNECT_PROJECT_ID);
}

export function isMobileBrowser(): boolean {
  if (typeof window === "undefined") return false;
  return (
    /Android|iPhone|iPad|iPod/i.test(window.navigator.userAgent) ||
    (window.matchMedia?.("(pointer: coarse)").matches &&
      window.innerWidth < 900)
  );
}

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
      typeof parsed.walletId === "string" &&
      /^[a-z0-9_:-]{1,32}$/.test(parsed.walletId)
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
// Wallet rows for the modal
// ---------------------------------------------------------------------------

export type WalletRowKind = "app" | "browser" | "extension" | "qr";

export interface WalletRow {
  id: string;
  name: string;
  sub: string;
  icon: string;
  kind: WalletRowKind;
  /** Kit module id for browser/extension rows. */
  moduleId?: string;
  /** Deep link builder for app rows, given the pairing URI. */
  deepLink?: (uri: string) => string;
  /** Store page, only shown if the app did not open. */
  storeUrl?: string;
}

const ICON = "https://stellar.creit.tech/wallet-icons";
const enc = encodeURIComponent;

export function walletRows(): WalletRow[] {
  const mobile = isMobileBrowser();
  const albedo: WalletRow = {
    id: "albedo", name: "Albedo", sub: "Approve in a secure window",
    icon: `${ICON}/albedo.png`, kind: "browser", moduleId: "albedo",
  };
  const xbull: WalletRow = {
    id: "xbull", name: "xBull", sub: "Approve in a secure window",
    icon: `${ICON}/xbull.png`, kind: "browser", moduleId: "xbull",
  };
  if (mobile) {
    const rows: WalletRow[] = [];
    if (hanaInjected()) {
      rows.push({
        id: "hana", name: "Hana", sub: "Connected through this browser",
        icon: `${ICON}/hana.png`, kind: "browser", moduleId: "hana",
      });
    }
    if (walletConnectConfigured()) {
      rows.push(
        {
          id: "wc:freighter", name: "Freighter", sub: "Wallet app, set it to Testnet first",
          icon: `${ICON}/varial.png`, kind: "app",
          deepLink: (uri) => `freighterwallet://wc?uri=${enc(uri)}`,
          storeUrl:
            "https://play.google.com/store/apps/details?id=org.stellar.freighterwallet",
        },
        {
          id: "wc:lobstr", name: "LOBSTR", sub: "Wallet app, set it to Testnet first",
          icon: `${ICON}/lobstr.png`, kind: "app",
          deepLink: (uri) => `lobstr://wc?uri=${enc(uri)}`,
          storeUrl:
            "https://play.google.com/store/apps/details?id=com.lobstr.client",
        },
        {
          id: "wc:scopuly", name: "Scopuly", sub: "Wallet app, set it to Testnet first",
          icon: `${ICON}/walletconnect.png`, kind: "app",
          deepLink: (uri) => `scopuly://wc?uri=${enc(uri)}`,
          storeUrl:
            "https://play.google.com/store/apps/details?id=com.scopuly",
        },
      );
    }
    rows.push(albedo, xbull);
    return rows;
  }
  const rows: WalletRow[] = [
    {
      id: "varial", name: "Freighter", sub: "Browser extension",
      icon: `${ICON}/varial.png`, kind: "extension", moduleId: "varial",
    },
    albedo,
    xbull,
    {
      id: "hana", name: "Hana", sub: "Browser extension",
      icon: `${ICON}/hana.png`, kind: "extension", moduleId: "hana",
    },
    {
      id: "lobstr", name: "LOBSTR", sub: "Signer extension",
      icon: `${ICON}/lobstr.png`, kind: "extension", moduleId: "lobstr",
    },
  ];
  if (walletConnectConfigured()) {
    rows.push({
      id: "wc:qr", name: "WalletConnect", sub: "Scan with a wallet app",
      icon: `${ICON}/walletconnect.png`, kind: "qr",
    });
  }
  return rows;
}

/**
 * Availability for extension rows, so the modal can mark
 * "Not installed" instead of failing after a tap. Browser wallets
 * (Albedo, xBull) and app rows are always available.
 */
export async function detectAvailability(
  rows: WalletRow[],
): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  const targets = rows.filter((r) => r.kind === "extension" && r.moduleId);
  if (targets.length === 0) return out;
  try {
    const { modules } = await loadKit();
    await Promise.all(
      targets.map(async (r) => {
        try {
          out[r.id] = await modules[r.moduleId!].isAvailable();
        } catch {
          out[r.id] = false;
        }
      }),
    );
  } catch {
    // Detection failed: leave rows tappable, errors stay specific.
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stellar Wallets Kit modules (browser / extension wallets)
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

function mapModuleError(err: unknown, row: WalletRow): WalletError {
  const detail = err instanceof Error ? err.message : String(err);
  console.error(`Wallet connect failed (${row.id})`, err);
  if (/not installed|not connected|not available|no provider/i.test(detail)) {
    return new WalletError(
      `${row.name} is not installed in this browser. Install it, or pick another wallet.`,
      "not_installed",
    );
  }
  if (/reject|denied|cancel|closed|declined/i.test(detail)) {
    return new WalletError(
      `You declined the connection in ${row.name}. Nothing was connected.`,
      "rejected",
    );
  }
  return new WalletError(
    `${row.name} could not connect: ${detail.slice(0, 160)}`,
    "module_error",
  );
}

async function connectModule(row: WalletRow): Promise<ConnectedWallet> {
  const { kit } = await loadKit();
  let address: string;
  try {
    kit.setWallet(row.moduleId!);
    ({ address } = await kit.getAddress());
  } catch (err) {
    throw mapModuleError(err, row);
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
        `Your ${row.name} wallet is not on Stellar testnet. Switch it to testnet, then connect again.`,
        "wrong_network",
      );
    }
  } catch (err) {
    if (err instanceof WalletError) throw err;
    // No network reported: signing passes the testnet passphrase.
  }
  const wallet: ConnectedWallet = {
    address,
    walletId: row.moduleId!,
    walletName: row.name,
  };
  store(wallet);
  return wallet;
}

// ---------------------------------------------------------------------------
// WalletConnect SignClient direct (wallet apps + desktop QR)
// ---------------------------------------------------------------------------

type SignClient = Awaited<
  ReturnType<typeof import("@walletconnect/sign-client").default.init>
>;
let signClientPromise: Promise<SignClient> | null = null;

async function loadSignClient(): Promise<SignClient> {
  if (!signClientPromise) {
    signClientPromise = (async () => {
      const { default: SignClientCtor } = await import(
        "@walletconnect/sign-client"
      );
      return SignClientCtor.init({
        projectId: WALLETCONNECT_PROJECT_ID,
        metadata: {
          name: "Forfeit",
          description:
            "Beat yourself to a challenge. Win your challenge, get your money back.",
          url: window.location.origin,
          icons: [`${window.location.origin}/icon.svg`],
        },
      });
    })().catch((err) => {
      signClientPromise = null;
      throw err;
    });
  }
  return signClientPromise;
}

interface WcSession {
  topic: string;
  address: string;
  peerName: string;
}

function sessionFor(client: SignClient, address?: string): WcSession | null {
  for (const s of client.session.values) {
    const accounts = s.namespaces?.stellar?.accounts ?? [];
    for (const acct of accounts) {
      const addr = acct.split(":")[2];
      if (addr && (!address || addr === address)) {
        return {
          topic: s.topic,
          address: addr,
          peerName: s.peer?.metadata?.name ?? "WalletConnect",
        };
      }
    }
  }
  return null;
}

/**
 * True when Reown refuses this origin (project domain allowlist).
 * The AppKit picker died on this silently; we surface it by name.
 * SignClient pairing does not call this API, so we still attempt
 * the connection and only use this to explain a failure.
 */
async function originAllowlistBlocked(): Promise<boolean> {
  try {
    const res = await fetch(
      `https://api.web3modal.org/projects/v1/origins?projectId=${WALLETCONNECT_PROJECT_ID}`,
    );
    return res.status === 403;
  } catch {
    return false;
  }
}

export interface ConnectHooks {
  /** Pairing URI ready: render QR (desktop) or deep link (mobile). */
  onUri?: (uri: string) => void;
  signal?: AbortSignal;
}

async function connectWalletApp(
  row: WalletRow,
  hooks: ConnectHooks,
): Promise<ConnectedWallet> {
  if (!walletConnectConfigured()) {
    throw new WalletError(
      "Wallet app connection is not switched on yet. Pick Albedo or xBull, or open this page inside your wallet app browser.",
      "wc_not_configured",
    );
  }
  let client: SignClient;
  try {
    client = await loadSignClient();
  } catch (err) {
    console.error("SignClient init failed", err);
    throw new WalletError(
      "The wallet relay could not start. Check your connection and try again.",
      "relay_init",
    );
  }
  // Reuse a live session for this wallet if one already exists.
  const existing = sessionFor(client);
  if (existing && row.kind === "qr") {
    const wallet: ConnectedWallet = {
      address: existing.address,
      walletId: "wc:qr",
      walletName: existing.peerName,
    };
    store(wallet);
    return wallet;
  }

  let uri: string | undefined;
  let approval: () => Promise<{
    topic: string;
    namespaces: Record<string, { accounts: string[] }>;
    peer?: { metadata?: { name?: string } };
  }>;
  try {
    const res = await client.connect({
      requiredNamespaces: {
        stellar: {
          methods: ["stellar_signXDR"],
          chains: ["stellar:testnet"],
          events: [],
        },
      },
      optionalNamespaces: {
        stellar: {
          methods: [
            "stellar_signAndSubmitXDR",
            "stellar_signMessage",
            "stellar_signAuthEntry",
          ],
          chains: ["stellar:testnet"],
          events: [],
        },
      },
    });
    uri = res.uri;
    approval = res.approval as typeof approval;
  } catch (err) {
    console.error("WalletConnect pairing failed", err);
    const blocked = await originAllowlistBlocked();
    if (blocked) {
      throw new WalletError(
        "Reown refused this site domain (403). Add this domain to the Reown project allowlist: dashboard.reown.com, project, Configure Domains. Then try again.",
        "origin_not_allowed",
      );
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new WalletError(
      `Wallet pairing could not start: ${detail.slice(0, 160)}`,
      "pairing_failed",
    );
  }
  if (!uri) {
    throw new WalletError("Wallet pairing returned no URI. Try again.", "no_uri");
  }
  hooks.onUri?.(uri);
  if (row.kind === "app" && row.deepLink) {
    // Open the wallet app. The modal stays in waiting state behind
    // it; approval resolves when the user approves in the app.
    window.location.href = row.deepLink(uri);
  }

  const session = await new Promise<Awaited<ReturnType<typeof approval>>>(
    (resolve, reject) => {
      const timer = window.setTimeout(
        () =>
          reject(
            new WalletError(
              `No approval from ${row.name} within 3 minutes. The pairing expired, tap ${row.name} to try again.`,
              "approval_timeout",
            ),
          ),
        180_000,
      );
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(new WalletError("Connection cancelled.", "aborted"));
      };
      if (hooks.signal?.aborted) return onAbort();
      hooks.signal?.addEventListener("abort", onAbort, { once: true });
      approval().then(
        (s) => {
          window.clearTimeout(timer);
          resolve(s);
        },
        (err: unknown) => {
          window.clearTimeout(timer);
          const detail = err instanceof Error ? err.message : String(err);
          const code = (err as { code?: number })?.code;
          console.error("WalletConnect approval failed", err);
          if (code === 5000 || /reject|denied|declined/i.test(detail)) {
            reject(
              new WalletError(
                `You declined the connection in ${row.name}. Nothing was connected.`,
                "rejected",
              ),
            );
          } else if (/expired|timeout/i.test(detail)) {
            reject(
              new WalletError(
                "The pairing expired before approval. Tap the wallet to try again.",
                "approval_timeout",
              ),
            );
          } else {
            reject(
              new WalletError(
                `${row.name} did not approve: ${detail.slice(0, 160)}`,
                "approval_failed",
              ),
            );
          }
        },
      );
    },
  );

  const accounts = session.namespaces?.stellar?.accounts ?? [];
  const address = accounts[0]?.split(":")[2] ?? "";
  if (!isValidStellarAddress(address)) {
    throw new WalletError(
      `${row.name} approved but returned no Stellar testnet account. Switch the wallet to testnet and try again.`,
      "bad_address",
    );
  }
  const wallet: ConnectedWallet = {
    address,
    walletId: row.id,
    walletName: session.peer?.metadata?.name ?? row.name,
  };
  store(wallet);
  return wallet;
}

/** Connect the wallet the user tapped in the modal. */
export async function connectRow(
  row: WalletRow,
  hooks: ConnectHooks = {},
): Promise<ConnectedWallet> {
  if (row.kind === "app" || row.kind === "qr") {
    return connectWalletApp(row, hooks);
  }
  return connectModule(row);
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
  const stored = readStored();
  try {
    if (stored?.walletId.startsWith("wc:") || stored?.walletId === "wallet_connect") {
      const client = await loadSignClient();
      const session = sessionFor(client, stored.address);
      if (session) {
        await client.disconnect({
          topic: session.topic,
          reason: { code: 6000, message: "User disconnected" },
        });
      }
    } else {
      const { kit } = await loadKit();
      await kit.disconnect();
    }
  } catch {
    // Even if the wallet cannot be reached, clear our own record.
  }
  store(null);
}

/**
 * On reload, confirm a stored WalletConnect session still exists.
 * If the wallet ended it, clear the stored connection instead of
 * showing a connected address that cannot sign.
 */
export async function validateStoredSession(): Promise<void> {
  const stored = readStored();
  if (!stored) return;
  if (!stored.walletId.startsWith("wc:") && stored.walletId !== "wallet_connect") {
    return;
  }
  if (!walletConnectConfigured()) return;
  try {
    const client = await loadSignClient();
    if (!sessionFor(client, stored.address)) store(null);
  } catch {
    // Relay unreachable: keep the record, signing will fail plainly.
  }
}

export async function signWithWallet(
  xdr: string,
  address: string,
): Promise<string> {
  const stored = readStored();
  if (
    stored &&
    stored.address === address &&
    (stored.walletId.startsWith("wc:") || stored.walletId === "wallet_connect")
  ) {
    const client = await loadSignClient();
    const session = sessionFor(client, address);
    if (!session) {
      store(null);
      throw new WalletError(
        "Your wallet app session ended. Connect your wallet again, then retry.",
        "session_ended",
      );
    }
    try {
      const result = (await client.request({
        topic: session.topic,
        chainId: "stellar:testnet",
        request: { method: "stellar_signXDR", params: { xdr } },
      })) as { signedXDR?: string };
      if (!result?.signedXDR) throw new Error("empty signature");
      return result.signedXDR;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error("WalletConnect signing failed", err);
      if (/reject|denied|declined/i.test(detail)) {
        throw new WalletError(
          "You declined signing in your wallet app. Nothing was sent.",
          "rejected",
        );
      }
      throw new WalletError(
        `Your wallet app did not sign: ${detail.slice(0, 160)}`,
        "sign_failed",
      );
    }
  }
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
    const detail = err instanceof Error ? err.message : String(err);
    console.error("Wallet signing failed", err);
    if (/reject|denied|cancel|declined/i.test(detail)) {
      throw new WalletError(
        "You declined signing in your wallet. Nothing was sent.",
        "rejected",
      );
    }
    throw new WalletError(
      `Your wallet did not sign: ${detail.slice(0, 160)}`,
      "sign_failed",
    );
  }
}

export function shortAddress(address: string): string {
  return address.length > 12
    ? `${address.slice(0, 4)}...${address.slice(-4)}`
    : address;
}
