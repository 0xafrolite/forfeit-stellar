// Real on-chain proof, recorded from scripts/deployment-futurenet.json.
// Futurenet is Stellar's preview network, valueless, like testnet.
// Testnet deployment is blocked by state-rent pricing (see DEPLOYMENT.md);
// nothing here is fabricated and no mainnet contract exists.

export const FUTURENET_CONTRACT =
  "CDZXXNBLL7JN7VBIBYTRFXQNTO7Q44XIEVYNCZXFGC6X4U5HCNSSUSQK";

const explorer = (kind: "contract" | "tx", id: string) =>
  `https://stellar.expert/explorer/futurenet/${kind}/${id}`;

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
  networkLabel: "Stellar futurenet (preview network, valueless XLM)",
  contractId: FUTURENET_CONTRACT,
  contractHref: explorer("contract", FUTURENET_CONTRACT),
  summary:
    "The exact contract in this repo ran the full loop live on 22 Dec 2026: 4 friends staked 20 XLM each into escrow, checked in, the referee confirmed, one flaked and was marked failed, and settlement paid the 3 finishers. Contract balance ended at 0; 2 stroops of dust went to charity.",
  testnetStatus:
    "Testnet deploy is currently blocked by Stellar testnet state-rent pricing: uploading the contract WASM quotes ~3,823 XLM in resource fees (re-simulated 22 Dec 2026, 14:53 UTC), above the ~429.5 XLM transaction fee cap. The same upload costs ~1.4 XLM on futurenet. We retry testnet as the rent rate resamples, no mainnet, no real funds.",
  txs: [
    tx(
      "Deploy escrow contract",
      "Soroban contract instance created",
      "1245df9a4953c82e51f2c2766247aefea89283a17d99503e729f58f98da302f3",
    ),
    tx(
      "Create challenge",
      "6am Club demo, 20 XLM stake, split mode, creator-chosen referee",
      "31eded894cb6aa0c6b6cadc97785f10c2f48b9ca0f8355f8456c51cf3162224e",
    ),
    tx(
      "Stake locked (×4)",
      "Four joins verified the 80 XLM pot in escrow, first join shown",
      "da980fb6d83e38eb74875819890a0e84ba7bbfbc48f7b25eff41a1234d56eb96",
    ),
    tx(
      "Check-in + referee confirm (×10 each)",
      "Proof hashes on-chain, referee confirms, first confirm shown",
      "6a34f2849d9075e374d2c2521917d07981df22aa21866ec54438f88971be81af",
    ),
    tx(
      "Mark flaker failed",
      "Permissionless, anyone can call it once the maths says they can't finish",
      "f309f9438902c54b366dcef7c17ac1b396f63f44fef7c21fa379544bca6aa812",
    ),
    tx(
      "Settle, finishers paid",
      "3 finishers split 80 XLM, dust to charity, contract emptied",
      "b192c7a9578bf0fa82cc22ecd98b79dd6f9118fbc0dcbcd42e18d369cc63224a",
    ),
  ] as ProofTx[],
};

export const REPO_URL = "https://github.com/Okiki3/forfeit-stellar";
