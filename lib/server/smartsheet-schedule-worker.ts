import { createHash } from "node:crypto";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "../../db/index";
import { fulfillmentExports, ingestionEvents, mailings, orders, subscribers, subscriptions } from "../../db/schema/index";
import { smartsheetSchedule, syncScheduleRows } from "../domain/smartsheet-schedule";

export async function runSmartsheetSchedule() {
  if (process.env.SMARTSHEET_SYNC_ENABLED !== "true") throw new Error("Smartsheet sync is disabled.");
  const schedule = smartsheetSchedule(process.env.SMARTSHEET_API_TOKEN ?? "", process.env.SMARTSHEET_SCHEDULE_ID ?? "");
  const db = getDb();
  const pending = and(eq(ingestionEvents.source, "smartsheet_schedule"), eq(ingestionEvents.status, "pending"));
  const jobs = await db.select({ id: ingestionEvents.id }).from(ingestionEvents).where(pending).orderBy(asc(ingestionEvents.id)).limit(25);
  let deferred = 0;
  for (const { id } of jobs) {
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql.raw("select pg_advisory_xact_lock(hashtext('everletter-smartsheet-schedule'))"));
        const [job] = await tx.select().from(ingestionEvents).where(and(pending, eq(ingestionEvents.id, id)));
        if (!job) return;
        const orderId = (job.rawPayload as { orderId?: unknown } | null)?.orderId;
        if (typeof orderId !== "string" || !orderId) throw new Error("Invalid Smartsheet job.");
        const rows = await orderSchedule(tx, orderId);
        await syncScheduleRows(rows, schedule.read, schedule.append);
        await tx.update(ingestionEvents).set({ status: "success", summary: "Smartsheet rows verified" }).where(eq(ingestionEvents.id, id));
      });
    } catch {
      deferred += 1;
      await db.update(ingestionEvents).set({ summary: "Smartsheet reconciliation pending after failed attempt" }).where(and(pending, eq(ingestionEvents.id, id)));
      console.error("Smartsheet job %d needs retry or review.", id);
    }
  }
  return deferred ? 1 : 0;
}

type Transaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

async function orderSchedule(tx: Transaction, orderId: string) {
  const candidates = await tx.select({ mailing: mailings, order: orders, subscription: subscriptions, email: subscribers.email })
    .from(orders).innerJoin(subscriptions, eq(orders.subscriptionId, subscriptions.id))
    .innerJoin(subscribers, eq(subscriptions.subscriberId, subscribers.id))
    .innerJoin(mailings, eq(mailings.subscriptionId, subscriptions.id))
    .where(eq(orders.id, orderId)).orderBy(asc(mailings.letterNumber));
  const rows = candidates.filter(({ mailing }) => mailing.id.startsWith(orderId + "::"));
  if (!rows.length || rows.some(({ mailing, order }) => !mailing.active || mailing.status !== "To Prepare" || !mailing.letterNumber || !mailing.addressLine1 || !order.orderedAt)) {
    throw new Error("CRM schedule changed or is incomplete. Review before syncing.");
  }
  return rows.map(({ mailing, order, subscription, email }) => ({
    order: order.externalOrderNumber,
    orderDate: order.orderedAt!.toISOString().slice(0, 10),
    recipient: mailing.recipientName,
    address: [mailing.addressLine1, mailing.addressLine2, mailing.city, [mailing.state, mailing.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "),
    character: mailing.id.startsWith(orderId + "::New Ringo::") ? "New Ringo" : subscription.character,
    letter: mailing.letterNumber!,
    shipDate: mailing.scheduledDate,
    plan: subscription.termType,
    email,
    giftNote: mailing.id.startsWith(orderId + "::New Ringo::") ? mailing.notes?.split("\nGift message: ")[1] : undefined,
  }));
}

export async function runSmartsheetPilot(orderNumber: string, firstDate: string, execute: boolean, web?: { confirmation?: string }) {
  if (process.env.SMARTSHEET_SYNC_ENABLED !== "false") throw new Error("Set scheduled Smartsheet sync to false before running a pilot.");
  if (!/^\d+$/.test(orderNumber) || !/^\d{4}-\d{2}-(01|15)$/.test(firstDate)) throw new Error("Provide the exact numeric order and approved first batch date.");
  const schedule = smartsheetSchedule(process.env.SMARTSHEET_API_TOKEN ?? "", process.env.SMARTSHEET_SCHEDULE_ID ?? "", web ? "Everletter Mailing Schedule" : undefined);
  return getDb().transaction(async (tx) => {
    await tx.execute(sql.raw("select pg_advisory_xact_lock(hashtext('everletter-smartsheet-schedule'))"));
    const matches = await tx.select({ id: orders.id }).from(orders)
      .where(sql`ltrim(${orders.externalOrderNumber}, '0') = ${orderNumber.replace(/^0+(?=\d)/, "")}`).limit(2);
    if (matches.length !== 1 || !matches[0].id.startsWith("SQ-")) throw new Error("Expected exactly one imported Squarespace CRM order.");
    const orderId = matches[0].id;
    const rows = await orderSchedule(tx, orderId);
    if (rows[0].shipDate !== firstDate || rows.some((row) => ["Birthday Postcard", "North Pole"].includes(row.character))) {
      throw new Error("The saved order does not match the approved standard mailing schedule.");
    }
    if (rows.some((row) => row.shipDate === "2027-01-01")) throw new Error("The January 1 printer packet is frozen.");
    const previewRows = rows.map(({ character, letter, shipDate }) => ({ character, letter, shipDate }));
    const confirmation = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    if (web && execute && web.confirmation !== confirmation) throw new Error("Preview the current order before syncing.");
    const expectedLetters = new Set(rows.map((row) => row.letter));
    async function readOrder() {
      const sheetRows = await schedule.read();
      const orderRows = sheetRows.filter((row) =>
        String(row["Order ID"] ?? "").trim().replace(/^0+(?=\d)/, "") === orderNumber.replace(/^0+(?=\d)/, ""));
      if (orderRows.some((row) => !expectedLetters.has(Number(row["Letter Number"])))) {
        throw new Error("Smartsheet has unexpected mailings for this order.");
      }
      return orderRows;
    }
    const result = await syncScheduleRows(rows, readOrder, execute ? async (pending) => {
      const [closed] = await tx.select({ id: fulfillmentExports.id }).from(fulfillmentExports)
        .where(and(inArray(fulfillmentExports.batchDate, pending.map((row) => row.shipDate)),
          eq(fulfillmentExports.exportKind, "Main"), ne(fulfillmentExports.designGroup, "COMBINED_PRODUCTION_LIST"))).limit(1);
      if (closed) throw new Error("A missing row belongs to a closed printer batch.");
      await schedule.append(pending);
    } : undefined);
    if (execute) {
      const event = and(eq(ingestionEvents.source, "smartsheet_schedule"), sql`${ingestionEvents.rawPayload}->>'orderId' = ${orderId}`);
      const updated = await tx.update(ingestionEvents).set({ status: "success", summary: "Smartsheet rows verified" }).where(event).returning({ id: ingestionEvents.id });
      if (!updated.length) await tx.insert(ingestionEvents).values({ source: "smartsheet_schedule", status: "success", rawPayload: { orderId }, summary: "Smartsheet rows verified" });
    }
    return web ? { ...result, rows: previewRows, confirmation } : result;
  });
}
