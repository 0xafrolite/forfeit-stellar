// Real on-chain proof, recorded from scripts/deployment.json.
// Live on Stellar testnet (test money only). Nothing here is fabricated
// and no mainnet contract exists.

// Single source of truth for the deployed contract. When the
// contract is redeployed, update this one ID (and refresh the proof
// transactions below, which belong to the deployment they were made
// on). All live reads and writes derive from here.
export const TESTNET_CONTRACT =
  "CCW3XPV33HXSCXDM2YW4FHNT6K5JQKXCPPUEZWX6YMIESGFTPRPMALXQ";

/**
 * The previous testnet contract, kept read-only so old invite links
 * (for example a challenge created before the 22 Dec 2026 dispute
 * upgrade) open as an archived challenge instead of a dead page.
 * Nothing new is created here and the app never writes to it.
 */
export const PREVIOUS_TESTNET_CONTRACT =
  "CDFLS7Z3XI5UUSOINUTGKPW4QZC62Q2FYG7VWFYX5R5EVXQNTT5IOOOX";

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
      "5734c0ced7b38db837a1c6a3be87b3edc2fd325d2eb1a83dd21618b0d685281d",
    ),
    tx(
      "Charity pool wallet set by owner",
      "Only the owner can set it. Creators, players and referees cannot",
      "c2625a3a589d5848a7f8b26b196c1a50ce226ec8cae928a08d89d7eaf678d264",
    ),
    tx(
      "60 players, no cap",
      "Sixty players joined one challenge, forty finished and claimed their payout",
      "e9f2214941656f8f2b7cd4d1ab4d297373285f54c2af58ec4c1b4b52c605515b",
    ),
    tx(
      "Charity mode paid out",
      "Finishers got their stake back, the failed stake went to the charity pool",
      "83e81848366f61935b22a8baadc1d1869ac7626efd40d103136801dc338a5520",
    ),
    tx(
      "Nobody finished",
      "The whole pot went to the charity pool",
      "00102df593c6444cb07fc75631cde6e47a227e79ee80bf11536fda515cb703f7",
    ),
    tx(
      "Refunds before start",
      "A cancelled challenge let every player claim a full refund",
      "1a03c359be3b82e493aa7aedc6d55d973b40be9e7a2155d0613833fea03e3f4c",
    ),
    tx(
      "Attack blocked",
      "Someone who is not the owner tried to change the charity wallet. It failed",
      "6cee18d201f4830c209fcb95c433005feeaa30d2f88d2263fe0403cc2416add5",
    ),
  ] as ProofTx[],
};

export const REPO_URL = "https://github.com/Okiki3/forfeit-stellar";
