// Real on-chain proof, recorded from scripts/deployment.json.
// Live on Stellar testnet (test money only). Nothing here is fabricated
// and no mainnet contract exists.

export const TESTNET_CONTRACT =
  "CDDYDBFPL2FCP5NSL3CA54VCACBA3WFMC3UNIOPCGT2IXX7PERRQLUD5";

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
    "This already worked with real transactions on the Stellar test network. Four friends each paid in 20 XLM, checked in every day, a referee approved their proof, one person failed, and the three winners were paid automatically. You can check every payment below.",
  testnetStatus:
    "Live on Stellar testnet with test money only. No real money is used anywhere yet. The demo above lets you try the same flow for free.",
  txs: [
    tx(
      "Contract published",
      "The payment contract went live on testnet",
      "d6e0180201f96360b0112764151ab5fc87ea4945e4a206f3f8b5736d8b6266bf",
    ),
    tx(
      "Charity pool wallet set by owner",
      "Only the owner can set it. Creators, players and referees cannot",
      "1bbff2635a446ba0050e4227778fb9fec432e80d27e05f9bdeed4594d9b83619",
    ),
    tx(
      "Challenge created",
      "Wake up at 6am, 20 XLM each, winners split the pot",
      "abd3519afd7ea873d6a3a9b32472f003e57ac832af2712af41a755038985ddd4",
    ),
    tx(
      "Four friends paid in",
      "The pot reached 80 XLM. First payment shown",
      "86829ac22384f17a487751095799ab49836e5cb7ad0258662e0b7585774bb99d",
    ),
    tx(
      "Daily check-ins approved",
      "10 check-ins, each approved by the referee. First one shown",
      "c6dd334c67ff44e634924bc91d2df86bb9ef385ceca9c4bf864fcbf69b6d2e10",
    ),
    tx(
      "One person marked as failed",
      "They missed too many days to finish",
      "1a5c228b875f64bb13e6abe2354f380d346081b338246cd2f9406e811f7fd552",
    ),
    tx(
      "Winners paid",
      "Three winners shared the 80 XLM pot automatically",
      "c02b47a1576e24cb9259ade9d7cefc3100505b19749824f5c884bc08360e1b5b",
    ),
  ] as ProofTx[],
};

export const REPO_URL = "https://github.com/Okiki3/forfeit-stellar";
