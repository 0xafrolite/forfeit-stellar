import { ONCHAIN_PROOF, REPO_URL } from "../lib/onchain";

const shortHash = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

/**
 * Real on-chain proof section. Every hash links to Stellar Expert.
 * Futurenet is labelled honestly; testnet blocker stated, not hidden.
 */
export default function OnchainProof() {
  return (
    <section className="section" id="proof" aria-labelledby="proof-heading">
      <p className="eyebrow">Don&apos;t trust us, verify</p>
      <h2 id="proof-heading">Proven on-chain, not just in the demo</h2>
      <p className="section-lede">{ONCHAIN_PROOF.summary}</p>

      <div className="card proof-card">
        <div className="proof-head">
          <div>
            <div className="stat-label">Escrow contract · {ONCHAIN_PROOF.networkLabel}</div>
            <a
              className="hash proof-contract"
              href={ONCHAIN_PROOF.contractHref}
              target="_blank"
              rel="noreferrer"
            >
              {ONCHAIN_PROOF.contractId}
            </a>
          </div>
          <span className="pill pill-live">Live contract</span>
        </div>

        <ol className="proof-txs">
          {ONCHAIN_PROOF.txs.map((t) => (
            <li key={t.hash}>
              <div className="proof-tx-main">
                <strong>{t.label}</strong>
                <span className="proof-tx-detail">{t.detail}</span>
              </div>
              <a
                className="hash proof-tx-link"
                href={t.href}
                target="_blank"
                rel="noreferrer"
                aria-label={`${t.label} transaction on Stellar Expert`}
              >
                {shortHash(t.hash)} ↗
              </a>
            </li>
          ))}
        </ol>

        <p className="notice proof-testnet-note" role="note">
          <strong>Testnet status, honestly:</strong> {ONCHAIN_PROOF.testnetStatus}
        </p>
        <p className="proof-repo">
          Full source, tests (16/16) and deployment record:{" "}
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            github.com/Okiki3/forfeit-stellar ↗
          </a>
        </p>
      </div>
    </section>
  );
}
