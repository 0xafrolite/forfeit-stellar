// Real on-chain proof, recorded from scripts/deployment.json.
// Live on Stellar testnet (test money only). Nothing here is fabricated
// and no mainnet contract exists.

// Single source of truth for the deployed contract. When the
// contract is redeployed, update this one ID (and refresh the proof
// transactions below, which belong to the deployment they were made
// on). All live reads and writes derive from here.
export const TESTNET_CONTRACT =
  "CBGAN36LXZUSTXZ5S652RVZ4YCP7BBEBHEUFLVYXA7IFQKVZQFFNMAWQ";

const explorer = (kind: "contract" | "tx" | "account", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;

/**
 * The Forfeit charity pool: the project's own public wallet, set only by
 * the owner in the contract. Creators, participants and referees cannot
 * choose it. Shown in the footer so anyone can track the money.
 */
export const CHARITY_WALLET =
  "GDUQYFVXVBA5XYILPRHORFGH3HYSSYLTIGZ26N4DPQ3GXFYYXWH5M22M";
export const CHARITY_WALLET_HREF = explorer("account", CHARITY_WALLET);

export interface ProofTx {
  label: string;
  detail: string;
  hash: string;
  href: string;
}

const tx = (label: string, detail: string, hash: string): ProofTx => ({
  label,
  detail,
  hash,
  href: explorer("tx", hash),
});

export const ONCHAIN_PROOF = {
  networkLabel: "Stellar testnet (test money only)",
  contractId: TESTNET_CONTRACT,
  contractHref: explorer("contract", TESTNET_CONTRACT),
  summary:
    "This already worked with real transactions on the Stellar test network. We ran full test challenges end to end: winners split the pot, charity mode paid the charity pool, a challenge where nobody finished sent the whole pot to charity, and refunds worked. Every payment matched to the smallest unit. You can check them below.",
  testnetStatus:
    "Live on Stellar testnet with test money only. No real money is used anywhere yet. Create a live challenge from the Create page, or try the same flow free in the demo.",
  txs: [
    tx(
      "Contract published",
      "The payment contract went live on testnet, asset fixed by the owner",
      "3eaa4ba49a2ef66c8a7103a097a4115509078ae9e33e7bd26a8919f6e32b850e",
    ),
    tx(
      "Charity pool wallet set by owner",
      "Only the owner can set it. Creators, players and referees cannot",
      "c5c85bee788f37f40219128ef9fac1cbb31f1ac621e8bcd166e3d86452a09c51",
    ),
    tx(
      "Winners split the pot",
      "Four paid in, three finished, one failed, winners paid automatically",
      "7848ac9f7cb713b2cd8f67a3800791d1d244af55a8205ddd7eb7245134e2105b",
    ),
    tx(
      "Charity mode paid out",
      "Finishers got their stake back, the failed stake went to the charity pool",
      "9019c0a3c7639e0e806b4845b323f7da70f066e4c442b8960e6c2956f46e7c9e",
    ),
    tx(
      "Nobody finished",
      "The whole pot went to the charity pool",
      "964d863310f6632f092946c16be050232067ca616568a2ad576ce6a67ce1d3b7",
    ),
    tx(
      "Refunds before start",
      "A cancelled challenge refunded every player in full",
      "a087883f73e093fef740ac647f850c946039307dda7db259e48c49af0b84e716",
    ),
    tx(
      "Attack blocked",
      "Someone who is not the owner tried to change the charity wallet. It failed",
      "ebd1aa230d4725dd39f137b710bd233758a8229dfaab58c07b8511bfc8e6cf8c",
    ),
  ] as ProofTx[],
};

export const REPO_URL = "https://github.com/Okiki3/forfeit-stellar";
