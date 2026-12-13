import { desc, eq, inArray } from "drizzle-orm";
import { auth } from "@/auth";
import { getDb } from "@/db";
import { auditEvents, mailings, orders, squarespaceOrderReviews, subscribers, subscriptions } from "@/db/schema";
import { normalizeNorthPolePreviewOrder, withPostcardSchedule, type SquarespacePreviewOrder } from "@/lib/domain/squarespace-preview";
import { batchDatesForOrder } from "@/lib/domain/batch-dates";
import { everletterTodayIso } from "@/lib/domain/mailing-rules";
import { normalizeCharacter, renewalCharacterKeys } from "@/lib/domain/characters";

export async function GET() {
  const db = getDb();
  const rows = await db.select({ id: squarespaceOrderReviews.id, order: squarespaceOrderReviews.snapshot, createdAt: squarespaceOrderReviews.createdAt })
    .from(squarespaceOrderReviews).where(eq(squarespaceOrderReviews.status, "Pending")).orderBy(desc(squarespaceOrderReviews.createdAt)).limit(100);
  const customerRows = await db.select({ id: subscribers.id, email: subscribers.email }).from(subscribers);
  const byEmail = new Map<string, string | null>();
  for (const customer of customerRows) {
    const email = customer.email.trim().toLowerCase();
    if (!email) continue;
    byEmail.set(email, byEmail.has(email) ? null : customer.id);
  }
  const subscriberIds = [...byEmail.values()].filter((id): id is string => id !== null);
  const history = subscriberIds.length ? await db.select({
    subscriberId: subscriptions.subscriberId, subscriptionId: subscriptions.id,
    recipient: subscriptions.recipientName, character: subscriptions.character,
    letter: mailings.letterNumber, status: mailings.status, scheduledDate: mailings.scheduledDate,
  }).from(subscriptions).leftJoin(mailings, eq(mailings.subscriptionId, subscriptions.id))
    .where(inArray(subscriptions.subscriberId, subscriberIds)) : [];
  const historyBySubscriber = Map.groupBy(history, (entry) => entry.subscriberId);
  const orderNumbers = [...new Set(rows.map((row) => (row.order as SquarespacePreviewOrder).orderNumber))];
  const recordedOrders = orderNumbers.length ? await db.select({ id: orders.id, number: orders.externalOrderNumber }).from(orders)
    .where(inArray(orders.externalOrderNumber, orderNumbers)) : [];
  const recordedByNumber = Map.groupBy(recordedOrders, (order) => order.number);
  return Response.json({ reviews: rows.map((row) => {
    const saved = withPostcardSchedule(normalizeNorthPolePreviewOrder(row.order as SquarespacePreviewOrder), everletterTodayIso(new Date()));
    const parentId = saved.id.split("::item::")[0];
    const existing = (recordedByNumber.get(saved.orderNumber) ?? []).some(({ id }) =>
      id === `SQ-${saved.id}` || !saved.id.includes("::item::") || !id.startsWith(`SQ-${parentId}::item::`));
    const isTeacup = normalizeCharacter(saved.character) === "Teacup Series" || normalizeCharacter(saved.products.join(" ")) === "Teacup Series";
    const email = saved.customerEmail.trim().toLowerCase();
    const subscriberId = byEmail.get(email) || undefined;
    const recipient = saved.recipientName.trim().toLowerCase();
    const priorLetters = subscriberId ? historyBySubscriber.get(subscriberId) ?? [] : [];
    const hasMarleyHistory = priorLetters.some((entry) => entry.recipient.trim().toLowerCase() === recipient && entry.character.toLowerCase() === "marley");
    // Piper's December 2 order is the first purchase in the Gazette series.
    const isNewGazette = saved.character === "Marley" && saved.createdOn.slice(0, 10) >= "2026-12-02" &&
      !!recipient && !!email && byEmail.get(email) !== null && !hasMarleyHistory && !existing;
    const order = isTeacup ? { ...saved, character: "Teacup Series", plan: "One-time", warnings: saved.warnings.filter((warning) => !/^(character|plan) needs review$/i.test(warning)) }
      : isNewGazette ? { ...saved, character: "Gazette" } : saved;
    const monthly = order.plan === "Month-to-month";
    const matches = monthly && subscriberId ? (historyBySubscriber.get(subscriberId) ?? []).filter((entry) =>
      entry.recipient.trim().toLowerCase() === order.recipientName.trim().toLowerCase() &&
      renewalCharacterKeys(order.character, order.plan).includes(entry.character.trim().toLowerCase())) : [];
    const matchedOnce = new Set(matches.map((entry) => entry.subscriptionId)).size === 1;
    const lastScheduledLetter = Math.max(0, ...matches.map((entry) => entry.letter ?? 0));
    const lastMailedLetter = Math.max(0, ...matches.filter((entry) => entry.status === "Mailed").map((entry) => entry.letter ?? 0));
    const renewalProgress = matchedOnce && lastScheduledLetter ? { lastScheduledLetter, lastMailedLetter: lastMailedLetter || null } : undefined;
    const orderDate = order.createdOn.slice(0, 10);
    const lastShipDate = matches.reduce((latest, entry) => (entry.scheduledDate ?? "") > latest ? entry.scheduledDate! : latest, "");
    const historical = matchedOnce && /^\d{4}-\d{2}-\d{2}$/.test(orderDate) && Number.isFinite(Date.parse(orderDate)) && lastShipDate >= batchDatesForOrder(orderDate, 2)[1];
    const warnings = historical ? [...order.warnings, "Mailing history already covers this payment window. Check which letters it paid for."] : order.warnings;
    return { ...row, order: { ...order, warnings, existing, subscriberId, renewalProgress, renewalNeedsMatch: monthly && byEmail.has(email) && !renewalProgress } };
  }) });
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { order?: SquarespacePreviewOrder };
    if (!body.order?.id || !body.order.orderNumber || !Array.isArray(body.order.warnings)) return Response.json({ error: "That Squarespace order is incomplete." }, { status: 400 });
    const order = normalizeNorthPolePreviewOrder(body.order);
    let actorEmail = "no-session@test.invalid";
    try { actorEmail = (await auth())?.user?.email ?? actorEmail; } catch {}
    const db = getDb();
    const inserted = await db.transaction(async (tx) => {
      const rows = await tx.insert(squarespaceOrderReviews).values({ squarespaceOrderId: order.id, orderNumber: order.orderNumber, snapshot: order, stagedBy: actorEmail })
        .onConflictDoNothing({ target: squarespaceOrderReviews.squarespaceOrderId }).returning({ id: squarespaceOrderReviews.id });
      if (rows.length) await tx.insert(auditEvents).values({ actorEmail, kind: "squarespaceReview", itemKey: order.id, previousValue: null, newValue: `Order ${order.orderNumber} sent to Needs Review` });
      return rows[0];
    });
    if (!inserted) return Response.json({ error: "That order is already in Needs Review." }, { status: 409 });
    return Response.json({ ok: true, reviewId: inserted.id });
  } catch (error) {
    console.error("Could not stage Squarespace order", error);
    return Response.json({ error: "Could not send this order to Needs Review." }, { status: 500 });
  }
}
