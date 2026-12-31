import { auth } from "@/auth";
import { matchesCrmOrigin } from "@/lib/server/crm-origin";
import { getRoleForEmail } from "@/lib/allowlist";
import { runSmartsheetPilot } from "@/lib/server/smartsheet-schedule-worker";

export async function POST(request: Request) {
  const session = await Promise.resolve().then(() => auth()).catch(() => null);
  if (getRoleForEmail(session?.user?.email) !== "owner") {
    return Response.json({ error: "Only a CRM owner can sync an order." }, { status: 403 });
  }
  if (!matchesCrmOrigin(request.headers.get("origin"))) {
    return Response.json({ error: "Open this action from the CRM." }, { status: 403 });
  }
  const input = await request.json().catch(() => null);
  if (typeof input?.orderNumber !== "string" || !/^\d{1,12}$/.test(input.orderNumber) ||
      typeof input.firstDate !== "string" || !/^\d{4}-\d{2}-(01|15)$/.test(input.firstDate) ||
      !["preview", "sync"].includes(input.action) ||
      (input.action === "sync" && !/^[a-f0-9]{64}$/.test(input.confirmation ?? ""))) {
    return Response.json({ error: "Enter one order number and its approved first mailing date." }, { status: 400 });
  }
  if (input.firstDate === "2027-01-01") {
    return Response.json({ error: "The January 1 printer packet is frozen." }, { status: 409 });
  }
  try {
    return Response.json(await runSmartsheetPilot(input.orderNumber, input.firstDate, input.action === "sync", {
      confirmation: input.confirmation,
    }));
  } catch {
    return Response.json({ error: "Sync blocked. Verify the saved order, approved dates, and Smartsheet matches before retrying." }, { status: 409 });
  }
}
