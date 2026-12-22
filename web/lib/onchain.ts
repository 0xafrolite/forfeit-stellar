// Real on-chain proof, recorded from scripts/deployment.json.
// Live on Stellar testnet (test money only). Nothing here is fabricated
// and no mainnet contract exists.

export const TESTNET_CONTRACT =
  "CB4WS4TDM23GQQHXRWM3N4IMARU3H3H2SYL2WSZJ3SEI4T5IRMYZ442J";

const explorer = (kind: "contract" | "tx", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;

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
      "cb0dc0437eedfc96904e7a2ecdff849e45607520e3faec11d35b86f8508e3115",
    ),
    tx(
      "Challenge created",
      "Wake up at 6am, 20 XLM each, winners split the pot",
      "503149e801f25566710d3268e1955fecbb821fee5b332b4be9ea87ae8f35d3bf",
    ),
    tx(
      "Four friends paid in",
      "The pot reached 80 XLM. First payment shown",
      "8d793c4b17fa492a2999ee1646d05549e21f77f90c856ab6a3518e4b3d446818",
    ),
    tx(
      "Daily check-ins approved",
      "10 check-ins, each approved by the referee. First one shown",
      "dff6f31a97a780d69d0b332c82bb9d5b1c74fb76efc4e9a4cab78224a75f58f7",
    ),
    tx(
      "One person marked as failed",
      "They missed too many days to finish",
      "a175af80f08627bd541a7f26778306dd925d3381231ba96c03aa8b7772554e35",
    ),
    tx(
      "Winners paid",
      "Three winners shared the 80 XLM pot automatically",
      "fdf2348f0a3c66c0d6fa592e56df70d27840ab3c4df8a8aa92fc3e8097f2d443",
    ),
  ] as ProofTx[],
};

export const REPO_URL = "https://github.com/Okiki3/forfeit-stellar";
