"use client";

import { useState } from "react";

type WalletState = "idle" | "checking" | "not-found" | "detected";

/**
 * Freighter detection only, this MVP never fakes a connected wallet.
 * Live staking arrives with the Stellar testnet contract deploy; until
 * then everything runs in clearly-labelled local demo mode.
 */
export default function WalletButton() {
  const [state, setState] = useState<WalletState>("idle");

  function checkFreighter() {
    setState("checking");
    const w = window as unknown as Record<string, unknown>;
    // Freighter injects `window.freighter` in some versions; the supported
    // integration is @stellar/freighter-api, wired up with the live deploy.
    const detected =
      typeof w.freighter !== "undefined" || typeof w.freighterApi !== "undefined";
    window.setTimeout(() => setState(detected ? "detected" : "not-found"), 350);
  }

  return (
    <div className="wallet">
      <button type="button" className="btn btn-ghost" onClick={checkFreighter}>
        {state === "checking"
          ? "Checking for Freighter…"
          : "Connect wallet"}
      </button>
      {state === "not-found" && (
        <p className="wallet-note" role="status">
          No Freighter wallet detected in this browser. No problem: demo mode
          needs no wallet and no real funds. The contract is proven live on
          Stellar futurenet; live staking switches on when the testnet deploy
          lands.
        </p>
      )}
      {state === "detected" && (
        <p className="wallet-note" role="status">
          Freighter detected. Live connect and staking switch on when the
          testnet deploy lands. Until then this build stays in demo mode, so
          nothing here can move real funds.
        </p>
      )}
    </div>
  );
}
