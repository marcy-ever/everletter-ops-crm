import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getDb } from "@/db";
import { auditEvents, fulfillmentControls, fulfillmentExports, mailings, orders, squarespaceOrderReviews, subscribers, subscriptions } from "@/db/schema";
import { buildMailingId, buildRecipientId } from "@/lib/domain/ids";
import { comparableMailingText, previewLegacyRingo } from "@/lib/domain/legacy-ringo-preflight";
import { smartsheetSchedule } from "@/lib/domain/smartsheet-schedule";
import { withCheckoutMailingAddress } from "@/lib/domain/squarespace-preview";

export function parseRenewalAddress(value: unknown) {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  const { street, city, state, zip } = input;
  if (input.customerConfirmed !== true || typeof street !== "string" || !street.trim() || street.length > 120 ||
      typeof city !== "string" || !city.trim() || city.length > 80 ||
      typeof state !== "string" || !/^[A-Z]{2}$/.test(state) ||
      typeof zip !== "string" || !/^\d{5}(?:-\d{4})?$/.test(zip)) return;
  return { addressLine1: street.trim(), addressLine2: null, city: city.trim(), state, zip };
}

export async function reconcileLegacyRingo(
  input: { orderNumber: string; firstDate: string; confirmation?: string; frozenPacketVerified?: boolean; addressCorrection?: unknown },
  actorEmail: string,
  readSheet = () => smartsheetSchedule(process.env.SMARTSHEET_API_TOKEN ?? "",
    process.env.SMARTSHEET_SCHEDULE_ID ?? "", "Everletter Mailing Schedule").read(),
) {
  if (process.env.SMARTSHEET_SYNC_ENABLED !== "false") throw new Error("Scheduled sync must be off.");
  const number = input.orderNumber.replace(/^0+(?=\d)/, "");
  return getDb().transaction(async (db) => {
    await db.execute(sql`set local lock_timeout = '5s'`);
    await db.execute(sql`set local statement_timeout = '20s'`);
    const reviews = await db.select().from(squarespaceOrderReviews)
      .where(and(eq(squarespaceOrderReviews.status, "Pending"), sql`ltrim(${squarespaceOrderReviews.orderNumber}, '0') = ${number}`)).limit(2);
    if (reviews.length !== 1) throw new Error("Expected one pending renewal.");
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${"squarespace:" + reviews[0].orderNumber}))`);
    const [pending] = await db.select().from(squarespaceOrderReviews)
      .where(and(eq(squarespaceOrderReviews.id, reviews[0].id), eq(squarespaceOrderReviews.status, "Pending"))).for("update");
    if (!pending) throw new Error("The renewal is no longer pending.");
    const order = withCheckoutMailingAddress(pending.snapshot);
    const [existing] = await db.select({ id: orders.id }).from(orders)
      .where(sql`ltrim(${orders.externalOrderNumber}, '0') = ${number}`).limit(1);
    if (existing) throw new Error("The renewal is already saved.");
    const isOliver = order.character === "Oliver";
    const edition = isOliver ? "New Oliver" : "New Ringo";
    const correction = parseRenewalAddress(input.addressCorrection);
    if (isOliver ? !correction : input.addressCorrection !== undefined) {
      throw new Error("New Oliver requires an owner-attested customer address correction.");
    }
    const date = order.createdOn.slice(0, 10);
    if (order.paymentState !== "PAID" || order.testMode || order.fulfillmentStatus === "CANCELED" ||
        order.warnings.some((warning) => /payment is|canceled|test order/i.test(warning)) ||
        order.products.length !== 1 || (order.character !== "Ringo" && !isOliver) || order.plan !== "Month-to-month" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) {
      throw new Error("Expected a supported paid monthly renewal.");
    }
    const email = comparableMailingText(order.customerEmail);
    const recipient = comparableMailingText(order.recipientName);
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${"squarespace-customer:" + email}))`);
    const matches = await db.select({ subscription: subscriptions }).from(subscriptions)
      .innerJoin(subscribers, eq(subscriptions.subscriberId, subscribers.id))
      .where(and(sql`lower(trim(${subscribers.email})) = ${email}`,
        sql`lower(trim(${subscriptions.recipientName})) = ${recipient}`,
        inArray(sql`lower(trim(${subscriptions.character}))`, isOliver ? ["oliver", "new oliver", "old oliver"] : ["ringo", "new ringo"]))).limit(2);
    if (matches.length !== 1 || matches[0].subscription.status !== "Active" || !email || !recipient) {
      throw new Error("Expected one active matching CRM subscription.");
    }
    const subscription = matches[0].subscription;
    if (isOliver && comparableMailingText(subscription.character) !== "new oliver") {
      throw new Error("Expected the existing New Oliver edition.");
    }
    const address = [order.addressLine1, order.addressLine2, order.city, order.addressState, order.postalCode].filter(Boolean).join(" ");
    const savedAddress = [subscription.addressLine1, subscription.addressLine2, subscription.city, subscription.state, subscription.zip].filter(Boolean).join(" ");
    const corrected = correction && [correction.addressLine1, correction.city, correction.state, correction.zip].join(" ");
    if (!order.addressLine1 || !order.postalCode ||
        ![address, corrected].some((candidate) => candidate && comparableMailingText(candidate) === comparableMailingText(savedAddress))) {
      throw new Error("Checkout and CRM mailing addresses must match.");
    }
    const history = await db.select().from(mailings).where(eq(mailings.subscriptionId, subscription.id))
      .orderBy(mailings.letterNumber, mailings.id).for("update");
    const orderIds = new Set(history.map((row) => row.id.split("::")[0]));
    const [base] = orderIds.size === 1 ? await db.select().from(orders).where(eq(orders.id, [...orderIds][0])) : [];
    if (!base || base.subscriptionId !== subscription.id || history.some((row) => !row.active || row.letterNumber === null)) {
      throw new Error("Historical base order or mailing identity requires review.");
    }
    const result = previewLegacyRingo({
      order: number, baseOrder: base.externalOrderNumber, paid: true, orderDate: date, firstDate: input.firstDate,
      recipient: order.recipientName, email, address, edition, correctedAddress: corrected, sheet: await readSheet(),
      crm: history.map((row) => ({ letter: row.letterNumber!, date: row.scheduledDate, status: row.status })),
    });
    const historical = result.historicalGaps;
    const frozen = historical.filter((row) => row.status === "To Prepare" && row.date === "2027-01-01");
    if (!historical.length || historical.some((row) => row.status !== "Mailed" && !frozen.includes(row))) {
      throw new Error("Only verified mailed history and the frozen January 1 packet can be recovered.");
    }
    const [closed] = await db.select({ id: fulfillmentExports.id }).from(fulfillmentExports)
      .where(and(inArray(fulfillmentExports.batchDate, result.proposed.map((row) => row.date)),
        eq(fulfillmentExports.exportKind, "Main"), ne(fulfillmentExports.designGroup, "COMBINED_PRODUCTION_LIST"))).limit(1);
    if (closed) throw new Error("A proposed mailing belongs to a closed printer batch.");

    const confirmation = createHash("sha256").update(JSON.stringify({ reviewId: reviews[0].id, subscription: subscription.id,
      base: base.id, order, history, result, correction })).digest("hex");
    if (!input.confirmation) return { ...result, confirmation, requiresFrozenPacketVerification: frozen.length > 0, correctedAddress: corrected };
    if (input.confirmation !== confirmation || (frozen.length && !input.frozenPacketVerified)) {
      throw new Error("Preview again and verify the frozen packet before applying.");
    }

    const orderId = `SQ-${order.id}`;
    await db.insert(orders).values({
      id: orderId, subscriptionId: subscription.id, externalOrderNumber: order.orderNumber,
      orderedAt: new Date(order.createdOn), billingAddressLine1: order.billingAddressLine1 || null,
      billingAddressLine2: order.billingAddressLine2 || null, billingCity: order.billingCity || null,
      billingState: order.billingState || null, billingZip: order.billingPostalCode || null,
      billingCountry: order.billingCountry || null,
    });
    const recipientId = buildRecipientId({ subscriberId: subscription.subscriberId, recipientName: order.recipientName, address });
    const additions = [
      ...historical.map((row) => ({ ...row, historical: true })),
      ...result.proposed.map((row) => ({ ...row, historical: false, status: "To Prepare" })),
    ];
    for (const [index, row] of additions.entries()) {
      const sourceOrderId = row.historical ? base.id : orderId;
      const id = `${sourceOrderId}::${edition}::${row.letter}`;
      const sourceRow = String(1_000_000_000 + reviews[0].id * 100 + index);
      const recoveredNote = row.status === "Mailed" ? "Mailing status recovered from Smartsheet."
        : "Already in frozen January 1 printer packet. Dispatch unconfirmed.";
      const gift = !isOliver && !row.historical && row.letter === result.proposed[0].letter ? order.giftMessage?.trim() : "";
      const notes = `${edition} edition. ` + (row.historical ? recoveredNote : `Imported from Squarespace order #${order.orderNumber}`)
        + (gift ? `\nGift message: ${gift}` : "");
      await db.insert(mailings).values({
        id, subscriptionId: subscription.id, active: true, letterNumber: row.letter, scheduledDate: row.date, status: row.status,
        appMailingId: buildMailingId({ orderId: sourceOrderId, recipientId, character: edition, letterNumber: row.letter, sourceRow }),
        lastSourceRow: sourceRow, recipientName: subscription.recipientName,
        ...(isOliver && row.historical ? { addressLine1: order.addressLine1, addressLine2: order.addressLine2 || null,
          city: order.city, state: order.addressState, zip: order.postalCode } : correction ?? {
          addressLine1: subscription.addressLine1, addressLine2: subscription.addressLine2,
          city: subscription.city, state: subscription.state, zip: subscription.zip,
        }),
        notes,
      });
      if (row.historical) {
        await db.insert(fulfillmentControls).values({
          mailingId: id, excludeFromPrinter: true, mailingEligible: false,
          batchName: row.date === "2027-01-01" ? "Frozen January 1 printer packet" : "",
        });
      }
    }
    await db.update(subscriptions).set({
      totalLettersExpected: Math.max(subscription.totalLettersExpected, result.proposed[1].letter),
      ...correction,
    }).where(eq(subscriptions.id, subscription.id));
    await db.update(squarespaceOrderReviews).set({ status: "Imported", reviewedAt: new Date() })
      .where(eq(squarespaceOrderReviews.id, reviews[0].id));
    await db.insert(auditEvents).values({
      actorEmail, kind: isOliver ? "legacyOliverRenewalAddressCorrection" : "legacyRingoRenewal", itemKey: subscription.id,
      newValue: correction ? JSON.stringify({ order: order.orderNumber, customerConfirmed: true, previous: savedAddress, corrected }) : order.orderNumber,
    });
    return { ...result, applied: true };
  });
}
