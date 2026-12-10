import { and, eq, ne } from "drizzle-orm";
import { auth } from "@/auth";
import { getDb } from "@/db";
import { auditEvents, mailings, subscriptions } from "@/db/schema";

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.email) return Response.json({ error: "Sign in again to save the address." }, { status: 401 });

  const form = await request.formData();
  const read = (field: string) => String(form.get(field) ?? "").trim();
  const subscriptionId = read("subscriptionId");
  const address = {
    addressLine1: read("addressLine1"),
    addressLine2: read("addressLine2") || null,
    city: read("city"),
    state: read("state"),
    zip: read("zip"),
  };
  if (!subscriptionId || !address.addressLine1 || !address.city || !address.state || !address.zip ||
      Object.values(address).some((value) => value && value.length > 200)) {
    return Response.json({ error: "Enter a complete mailing address." }, { status: 400 });
  }

  try {
    const updated = await getDb().transaction(async (tx) => {
      const [subscription] = await tx.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId)).for("update");
      if (!subscription) return false;
      await tx.update(subscriptions).set(address).where(eq(subscriptions.id, subscriptionId));
      await tx.update(mailings).set(address).where(and(
        eq(mailings.subscriptionId, subscriptionId),
        eq(mailings.active, true),
        ne(mailings.status, "Mailed"),
      ));
      await tx.insert(auditEvents).values({
        actorEmail: session.user?.email,
        kind: "mailingAddress",
        itemKey: subscriptionId,
        previousValue: "Previous mailing address",
        newValue: "Mailing address updated",
      });
      return true;
    });
    return updated ? Response.json({ ok: true }) : Response.json({ error: "Subscription not found." }, { status: 404 });
  } catch {
    return Response.json({ error: "Could not save the mailing address." }, { status: 500 });
  }
}
