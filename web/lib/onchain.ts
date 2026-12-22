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
      "aa55dcf40ea23256ecb5110299d9ce68a020d38ce1201b49a1935df27155abe3",
    ),
    tx(
      "Charity pool wallet set by owner",
      "Only the owner can set it. Creators, players and referees cannot",
      "5eb3e5880055fb624600f74084466b875d618a645ce403808cdfa0488f7bb765",
    ),
    tx(
      "60 players, no cap",
      "Sixty players joined one challenge, forty finished and claimed their payout",
      "27105af307c84f320af6f7fb86bdbf542f096505a6366d9c4ab5878b5c9ac1ce",
    ),
    tx(
      "Charity mode paid out",
      "Finishers got their stake back, the failed stake went to the charity pool",
      "b657c88c3ffd7d6ef0c287fbb444dd0fc8c3bd8b2c2adaf861ef2d59e5b0bfb4",
    ),
    tx(
      "Nobody finished",
      "The whole pot went to the charity pool",
      "43da1dc1244ba6ccc83c54822898962141a20dbde576ff4f3bd6b54d9a4d4298",
    ),
    tx(
      "Refunds before start",
      "A cancelled challenge let every player claim a full refund",
      "c702f0cb0d026c8594a1adaa374e85d2821b18e8df6b0626acbee13728e1614e",
    ),
    tx(
      "Attack blocked",
      "Someone who is not the owner tried to change the charity wallet. It failed",
      "4cbb3c4efd36e7655d5f7a015096f3622f15729d28a0db89177c27e1bc43264b",
    ),
  ] as ProofTx[],
};

export const REPO_URL = "https://github.com/Okiki3/forfeit-stellar";
