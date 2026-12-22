"use client";

import { useState } from "react";
import { CHARITY_WALLET, CHARITY_WALLET_HREF } from "../lib/onchain";

export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-6)}`;

/**
 * The Forfeit charity pool: one public project wallet, set only by the
 * owner. Shown in the footer so anyone can track where charity money
 * goes. Shortened address, copy button, link to the public record.
 */
export default function CharityPool() {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(CHARITY_WALLET);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="charity-pool">
      <p className="charity-pool-title">Forfeit charity pool</p>
      <p>
        Money that goes to charity goes to one public wallet owned by
        Forfeit. Nobody running or joining a challenge can change it.
        Anyone can track every payment in and out.
      </p>
      <p className="charity-pool-row">
        <a
          className="hash charity-pool-address"
          href={CHARITY_WALLET_HREF}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Forfeit charity pool wallet on Stellar Expert"
        >
          {shortAddress(CHARITY_WALLET)} ↗
        </a>
        <button
          type="button"
          className="btn btn-ghost btn-small"
          onClick={copy}
          aria-live="polite"
        >
          {copied ? "Copied" : "Copy address"}
        </button>
      </p>
    </div>
  );
}
