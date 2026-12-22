import { ONCHAIN_PROOF, REPO_URL } from "../lib/onchain";

const shortHash = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

/**
 * Real on-chain proof section. Every hash links to Stellar Expert.
 * Live on Stellar testnet with test money only.
 */
export default function OnchainProof() {
  return (
    <section className="section" id="proof" aria-labelledby="proof-heading">
      <p className="eyebrow">Real payments, checked by anyone</p>
      <h2 id="proof-heading">On-chain proof</h2>
      <p className="section-lede">{ONCHAIN_PROOF.summary}</p>

      <div className="card proof-card">
        <div className="proof-head">
          <div>
            <div className="stat-label">Payment contract · {ONCHAIN_PROOF.networkLabel}</div>
            <a
              className="hash proof-contract"
              href={ONCHAIN_PROOF.contractHref}
              target="_blank"
              rel="noreferrer"
            >
              {ONCHAIN_PROOF.contractId}
            </a>
          </div>
          <span className="pill pill-live">Live</span>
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
          <strong>Network:</strong> {ONCHAIN_PROOF.testnetStatus}
        </p>
        <p className="proof-repo">
          See the full code and records on GitHub:{" "}
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            github.com/Okiki3/forfeit-stellar ↗
          </a>
        </p>
      </div>
    </section>
  );
}
