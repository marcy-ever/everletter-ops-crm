import { and, count, eq, inArray, sql } from "drizzle-orm";
import { auth } from "@/auth";
import { getDb } from "@/db";
import { auditEvents, integrationSyncState, orders, squarespaceOrderReviews } from "@/db/schema";
import type { SquarespacePreviewOrder } from "@/lib/domain/squarespace-preview";
import { GET as getSquarespacePreview } from "@/app/api/squarespace-preview/route";

const PROVIDER = "squarespace_orders";

export async function GET() {
  const db = getDb();
  const [states, pending] = await Promise.all([
    db.select().from(integrationSyncState).where(eq(integrationSyncState.provider, PROVIDER)).limit(1),
    db.select({ count: count() }).from(squarespaceOrderReviews).where(eq(squarespaceOrderReviews.status, "Pending")),
  ]);
  return Response.json({ lastCheckedAt: states[0]?.lastCheckedAt?.toISOString() ?? "", pendingReviewCount: pending[0]?.count ?? 0 });
}

export async function POST() {
  try {
    const previewResponse = await getSquarespacePreview();
    if (!previewResponse.ok) return previewResponse;
    const preview = await previewResponse.json() as { orders?: SquarespacePreviewOrder[] };
    const remoteOrders = preview.orders ?? [];
    let actorEmail = "no-session@test.invalid";
    try { actorEmail = (await auth())?.user?.email ?? actorEmail; } catch {}
    const result = await getDb().transaction(async (tx) => {
      for (const order of remoteOrders.filter((item) => item.existing && item.billingAddressLine1)) {
        await tx.update(orders).set({
          billingAddressLine1: order.billingAddressLine1,
          billingAddressLine2: order.billingAddressLine2 || null,
          billingCity: order.billingCity || null,
          billingState: order.billingState || null,
          billingZip: order.billingPostalCode || null,
          billingCountry: order.billingCountry || null,
        }).where(eq(orders.externalOrderNumber, order.orderNumber));
      }
      const states = await tx.select().from(integrationSyncState).where(eq(integrationSyncState.provider, PROVIDER)).limit(1);
      if (!states.length) {
        const newest = remoteOrders.map((order) => new Date(order.createdOn)).filter((date) => !Number.isNaN(date.valueOf())).sort((a, b) => b.valueOf() - a.valueOf())[0] ?? new Date();
        await tx.insert(integrationSyncState).values({ provider: PROVIDER, baselineOrderCreatedAt: newest, lastCheckedAt: new Date() });
        return { initialized: true, staged: 0 };
      }
      const baseline = states[0].baselineOrderCreatedAt.valueOf();
      const parentIds = [...new Set(remoteOrders.filter((order) => order.id.includes("::item::")).map((order) => order.id.split("::item::")[0]))];
      const parentReviews = parentIds.length ? await tx.select().from(squarespaceOrderReviews)
        .where(inArray(squarespaceOrderReviews.squarespaceOrderId, parentIds)) : [];
      const parents = new Map(parentReviews.map((review) => [review.squarespaceOrderId, review.status]));
      const eligible = remoteOrders.filter((order) => {
        const parent = parents.get(order.id.split("::item::")[0]);
        return (!parent || parent === "Pending")
          && (parent === "Pending" || new Date(order.createdOn).valueOf() > baseline)
          && !order.existing && !order.reviewStatus && order.paymentState === "PAID"
          && order.fulfillmentStatus !== "CANCELED" && !order.testMode;
      });
      let staged = 0;
      for (const order of eligible) {
        const inserted = await tx.insert(squarespaceOrderReviews).values({ squarespaceOrderId: order.id, orderNumber: order.orderNumber, snapshot: order, stagedBy: actorEmail })
          .onConflictDoNothing({ target: squarespaceOrderReviews.squarespaceOrderId }).returning({ id: squarespaceOrderReviews.id });
        if (order.id.includes("::item::")) {
          const parentId = order.id.split("::item::")[0];
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`squarespace:${order.orderNumber}`}))`);
          await tx.update(squarespaceOrderReviews).set({ status: "Ignored", reviewedAt: new Date() })
            .where(and(eq(squarespaceOrderReviews.squarespaceOrderId, parentId), eq(squarespaceOrderReviews.status, "Pending")));
        }
        if (inserted.length) {
          staged += 1;
          await tx.insert(auditEvents).values({ actorEmail, kind: "squarespaceAutoReview", itemKey: order.id, previousValue: null, newValue: `Order ${order.orderNumber} automatically sent to Needs Review` });
        }
      }
      await tx.update(integrationSyncState).set({ lastCheckedAt: new Date() }).where(eq(integrationSyncState.provider, PROVIDER));
      return { initialized: false, staged };
    });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    console.error("Could not automatically check Squarespace", error);
    return Response.json({ error: "Could not automatically check Squarespace." }, { status: 500 });
  }
}
