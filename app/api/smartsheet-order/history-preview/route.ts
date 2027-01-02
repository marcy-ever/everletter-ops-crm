import { auth } from "@/auth";
import { getRoleForEmail } from "@/lib/allowlist";
import { matchesCrmOrigin } from "@/lib/server/crm-origin";
import { parseRenewalAddress, reconcileLegacyRingo } from "@/lib/server/legacy-ringo-renewal";

export async function POST(request: Request) {
  const session = await Promise.resolve().then(() => auth()).catch(() => null);
  const email = session?.user?.email;
  if (!email || getRoleForEmail(email) !== "owner" || !matchesCrmOrigin(request.headers.get("origin"))) {
    return Response.json({ error: "Open this action as a CRM owner." }, { status: 403 });
  }
  const input = await request.json().catch(() => null);
  if (typeof input?.orderNumber !== "string" || !/^\d{1,12}$/.test(input.orderNumber) ||
      typeof input.firstDate !== "string" || !/^\d{4}-\d{2}-(01|15)$/.test(input.firstDate) ||
      (input.addressCorrection !== undefined && !parseRenewalAddress(input.addressCorrection)) ||
      (input.confirmation !== undefined && (typeof input.confirmation !== "string" || !/^[a-f0-9]{64}$/.test(input.confirmation))) ||
      (input.frozenPacketVerified !== undefined && typeof input.frozenPacketVerified !== "boolean")) {
    return Response.json({ error: "Enter one order and its approved first date." }, { status: 400 });
  }
  try {
    return Response.json(await reconcileLegacyRingo(input, email));
  } catch {
    return Response.json({ error: "Could not verify the matching history or safely apply this renewal. Refresh the preview before retrying." }, { status: 409 });
  }
}
