import { use } from "react";
import LiveChallenge from "../../../components/LiveChallenge";

export default function LiveChallengePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return <LiveChallenge idText={id} />;
}
