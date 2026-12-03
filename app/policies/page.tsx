import { getUser } from "@/lib/auth";
import PoliciesClient from "./PoliciesClient";

export const dynamic = "force-dynamic";

export default async function PoliciesPage() {
  const user = await getUser();
  return <PoliciesClient canEdit={user?.role === "director"} />;
}
