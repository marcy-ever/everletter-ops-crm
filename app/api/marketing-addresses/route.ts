import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { orders, subscribers, subscriptions } from "@/db/schema";

function address(parts: Array<string | null>): string {
  return parts.filter(Boolean).join(" · ");
}

export async function GET() {
  const rows = await getDb().select({
    orderId: orders.id,
    subscriberId: subscribers.id,
    buyerName: subscribers.name,
    email: subscribers.email,
    orderNumber: orders.externalOrderNumber,
    orderedAt: orders.orderedAt,
    billingAddressLine1: orders.billingAddressLine1,
    billingAddressLine2: orders.billingAddressLine2,
    billingCity: orders.billingCity,
    billingState: orders.billingState,
    billingZip: orders.billingZip,
    billingCountry: orders.billingCountry,
    recipientName: subscriptions.recipientName,
    mailingAddressLine1: subscriptions.addressLine1,
    mailingAddressLine2: subscriptions.addressLine2,
    mailingCity: subscriptions.city,
    mailingState: subscriptions.state,
    mailingZip: subscriptions.zip,
    character: subscriptions.character,
    plan: subscriptions.termType,
    endedAt: subscriptions.endedAt,
  }).from(orders)
    .innerJoin(subscriptions, eq(orders.subscriptionId, subscriptions.id))
    .innerJoin(subscribers, eq(subscriptions.subscriberId, subscribers.id))
    .orderBy(asc(subscribers.name), asc(orders.orderedAt));

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const sixtyDaysFromToday = new Date(today);
  sixtyDaysFromToday.setUTCDate(sixtyDaysFromToday.getUTCDate() + 60);

  return Response.json({ rows: rows.map((row) => ({
    subscriberId: row.subscriberId,
    orderId: row.orderId,
    buyerName: row.buyerName,
    email: row.email,
    orderNumber: row.orderNumber,
    orderedAt: row.orderedAt?.toISOString() ?? "",
    billingAddress: row.billingAddressLine1?.trim() ? address([row.billingAddressLine1, row.billingAddressLine2, [row.billingCity, row.billingState, row.billingZip].filter(Boolean).join(", "), row.billingCountry]) : "",
    recipientName: row.recipientName,
    mailingAddress: address([row.mailingAddressLine1, row.mailingAddressLine2, [row.mailingCity, row.mailingState, row.mailingZip].filter(Boolean).join(", ")]),
    character: row.character,
    plan: row.plan,
    endDate: row.endedAt?.toISOString().slice(0, 10) ?? "",
    endingSoon: !!row.endedAt && row.endedAt >= today && row.endedAt <= sixtyDaysFromToday,
  })) });
}
