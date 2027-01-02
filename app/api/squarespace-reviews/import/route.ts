import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { auth } from "@/auth";
import { getDb } from "@/db";
import { auditEvents, fulfillmentExports, ingestionEvents, mailings, orders, squarespaceOrderReviews, subscribers, subscriptions } from "@/db/schema";
import { batchDatesForOrder, upcomingBatchDates } from "@/lib/domain/batch-dates";
import { buildMailingId, buildRecipientId, buildSubscriberId, buildSubscriptionId } from "@/lib/domain/ids";
import { plannedLetterCountForOrder } from "@/lib/domain/plans";
import { birthdayPostcardMailDate, normalizeBirthdayDate, normalizeNorthPolePreviewOrder, normalizePostcardSender, withPostcardSchedule, type SquarespaceImportInput } from "@/lib/domain/squarespace-preview";

import { comparableMailingText } from "@/lib/domain/legacy-ringo-preflight";
import { renewalCharacterKeys } from "@/lib/domain/characters";

const CHARACTERS = new Set(["Marley", "Old Marley", "Gazette", "North Pole", "Ringo", "Oliver", "Harper", "Penelope", "Marigold", "Seraphine", "Legends", "Teacup Series", "Birthday Postcard"]);
const PLANS = new Set(["Month-to-month", "6-month", "12-month", "One-time"]);

export async function POST(request: Request) {
  try {
    const { reviewId, input, preview, expected, firstShipDate, existingLetterNumber } = await request.json() as { reviewId?: number; input?: SquarespaceImportInput; preview?: boolean; expected?: string; firstShipDate?: string; existingLetterNumber?: number };
    if (!Number.isInteger(reviewId) || !input) return Response.json({ error: "That order review is incomplete." }, { status: 400 });
    const email = input.email.trim().toLowerCase();
    const isBirthdayPostcard = input.character === "Birthday Postcard";
    const isNorthPole = input.character === "North Pole";
    const birthdayDate = normalizeBirthdayDate(input.birthdayDate);
    const required = [email, input.customerName, input.recipientName, input.addressLine1];
    if (required.some((value) => !String(value || "").trim()) || !CHARACTERS.has(input.character) || !PLANS.has(input.plan)) return Response.json({ error: "Complete the customer, recipient, address, character, and plan first." }, { status: 400 });
    if (isBirthdayPostcard && !birthdayDate) return Response.json({ error: "Add the child's birthday before importing this postcard." }, { status: 400 });
    if (isNorthPole && !String(input.childFirstName || "").trim()) return Response.json({ error: "Add the child's first name before importing this North Pole letter." }, { status: 400 });
    let actorEmail = "no-session@test.invalid";
    try { actorEmail = (await auth())?.user?.email ?? actorEmail; } catch {}
    const result = await getDb().transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '5s'`);
      await tx.execute(sql`set local statement_timeout = '20s'`);
      const reviewRows = await tx.select().from(squarespaceOrderReviews).where(and(eq(squarespaceOrderReviews.id, reviewId!), eq(squarespaceOrderReviews.status, "Pending"))).limit(1);
      const review = reviewRows[0];
      if (!review) throw new ImportError(409, "That order was already imported or is no longer pending.");
      const remote = normalizeNorthPolePreviewOrder(review.snapshot);
      if (remote.products.length > 1) throw new ImportError(409, "This order has multiple items. Refresh Squarespace Orders to review each item separately.");
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`squarespace:${remote.orderNumber}`}))`);
      const claimedReview = await tx.select({ id: squarespaceOrderReviews.id }).from(squarespaceOrderReviews).where(and(eq(squarespaceOrderReviews.id, reviewId!), eq(squarespaceOrderReviews.status, "Pending"))).limit(1);
      if (!claimedReview.length) throw new ImportError(409, "That order was already imported or is no longer pending.");
      if (remote.paymentState !== "PAID" || remote.fulfillmentStatus === "CANCELED" || remote.testMode || remote.warnings.some((warning) => /payment is|canceled|test order/i.test(warning))) throw new ImportError(400, "Canceled, unpaid, and test orders cannot be imported.");
      if (!/^\d{4}-\d{2}-\d{2}/.test(remote.createdOn) || Number.isNaN(new Date(remote.createdOn).valueOf())) throw new ImportError(400, "This order needs a valid order date before it can be imported.");
      const parentId = remote.id.split("::item::")[0];
      const matchingOrders = await tx.select({ id: orders.id }).from(orders).where(eq(orders.externalOrderNumber, remote.orderNumber));
      if (matchingOrders.some(({ id }) => id === `SQ-${remote.id}` || !remote.id.includes("::item::") || !id.startsWith(`SQ-${parentId}::item::`))) throw new ImportError(409, "That Squarespace order is already in Everletter.");

      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`squarespace-customer:${email}`}))`);
      const subscriberMatches = await tx.select().from(subscribers).where(sql`lower(${subscribers.email}) = ${email}`).limit(2);
      if (subscriberMatches.length > 1) throw new ImportError(409, "More than one customer has this email. Please resolve the duplicate first.");
      let subscriber = subscriberMatches[0];
      const subscriptionMatches = !subscriber || isBirthdayPostcard || isNorthPole ? [] : await tx.select().from(subscriptions).where(and(eq(subscriptions.subscriberId, subscriber.id), sql`lower(${subscriptions.recipientName}) = ${input.recipientName.trim().toLowerCase()}`, inArray(sql`lower(trim(${subscriptions.character}))`, renewalCharacterKeys(input.character, input.plan)))).limit(2);
      if (subscriptionMatches.length > 1) throw new ImportError(409, "This customer has duplicate matching subscriptions. Please resolve them first.");
      let subscription = subscriptionMatches[0];
      const existingMailings = subscription ? await tx.select({ id: mailings.id, active: mailings.active, letterNumber: mailings.letterNumber, scheduledDate: mailings.scheduledDate }).from(mailings).where(eq(mailings.subscriptionId, subscription.id)).for("update") : [];
      const mailingCharacter = existingMailings.some(({ id }) => /::New Ringo::\d+$/.test(id))
        ? "New Ringo" : subscription?.character ?? input.character;
      const firstLetter = Math.max(0, ...existingMailings.map((row) => row.letterNumber || 0)) + 1;
      const plannedCount = subscription && input.plan === "Month-to-month"
        ? 2
        : plannedLetterCountForOrder(input.plan, input.character);
      const orderDate = remote.createdOn.slice(0, 10);
      const lastShipDate = existingMailings.map((row) => row.scheduledDate ?? "").sort().at(-1) ?? "";
      if (subscription?.character.trim().toLowerCase() === "new oliver" &&
          remote.character === "Oliver" && remote.plan === "Month-to-month") {
        if (orderDate >= "2027-01-01" && lastShipDate < "2027-01-01") {
          throw new ImportError(409, "Verify the missing New Oliver mailing history before importing this renewal.");
        }
        const [verifiedCorrection] = await tx.select({ id: auditEvents.id }).from(auditEvents)
          .where(and(eq(auditEvents.kind, "legacyOliverRenewalAddressCorrection"), eq(auditEvents.itemKey, subscription.id))).limit(1);
        if (verifiedCorrection &&
            comparableMailingText([input.addressLine1, input.addressLine2, input.city, input.addressState, input.postalCode].filter(Boolean).join(" ")) !==
            comparableMailingText([subscription.addressLine1, subscription.addressLine2, subscription.city, subscription.state, subscription.zip].filter(Boolean).join(" "))) {
          throw new ImportError(409, "Use the verified mailing address on the New Oliver subscription.");
        }
      }
      let existingMailing: { id: string; letterNumber: number; scheduledDate: string } | undefined;
      if (existingLetterNumber !== undefined) {
        const matches = existingMailings.filter((row) => row.letterNumber === existingLetterNumber);
        const candidate = matches[0];
        if (!subscription || input.plan !== "Month-to-month" || remote.plan !== "Month-to-month" ||
            !Number.isInteger(existingLetterNumber) || existingLetterNumber < 1 || matches.length !== 1 ||
            existingLetterNumber !== firstLetter - 1 || !candidate.active || !candidate.scheduledDate ||
            candidate.scheduledDate !== lastShipDate || candidate.scheduledDate < orderDate) {
          throw new ImportError(409, "Choose the latest active letter on this monthly subscription, scheduled on or after the renewal date.");
        }
        const [previousCredit] = await tx.select({ id: auditEvents.id }).from(auditEvents)
          .where(and(eq(auditEvents.kind, "squarespaceRenewalCredit"), eq(auditEvents.itemKey, candidate.id))).limit(1);
        if (previousCredit) throw new ImportError(409, "That mailing already counts toward another renewal.");
        existingMailing = { id: candidate.id, letterNumber: existingLetterNumber, scheduledDate: candidate.scheduledDate };
      }
      const count = existingMailing ? 1 : plannedCount;
      const defaultDates = batchDatesForOrder(orderDate, count);
      if (subscription && input.plan === "Month-to-month" && !existingMailing && lastShipDate >= defaultDates[1]) {
        throw new ImportError(409, "Mailing history already covers this payment window. Check which letters were paid before applying this order.");
      }
      if (!subscription && firstShipDate && firstShipDate < defaultDates[0]) {
        throw new ImportError(400, "New orders must meet the seven-day mailing cutoff.");
      }
      const firstAvailable = firstShipDate || existingMailing?.scheduledDate || defaultDates[0];
      if (firstShipDate && (typeof firstShipDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(firstShipDate) || !Number.isFinite(Date.parse(firstShipDate)) || new Date(firstShipDate).toISOString().slice(0, 10) !== firstShipDate || isBirthdayPostcard || firstShipDate < orderDate || firstShipDate <= lastShipDate)) {
        throw new ImportError(400, "Choose a valid first mailing date on or after the order date and after any existing mailings.");
      }
      const postcardSender = isBirthdayPostcard
        ? normalizePostcardSender(input.postcardSender ?? withPostcardSchedule(remote, orderDate).postcardSender)
        : "";
      if (isBirthdayPostcard && !postcardSender) throw new ImportError(400, "Choose who the postcard is from.");
      const explicitPostcardDate = input.postcardMailDate ?? remote.postcardMailDate;
      const postcardMailDate = isBirthdayPostcard
        ? explicitPostcardDate ? normalizeBirthdayDate(explicitPostcardDate) : birthdayPostcardMailDate(birthdayDate, orderDate)
        : "";
      if (isBirthdayPostcard && (!postcardMailDate || postcardMailDate < orderDate)) {
        throw new ImportError(400, "Choose a valid postcard mailing date on or after the order date.");
      }
      const dates = isBirthdayPostcard ? [postcardMailDate] : firstShipDate
        ? [firstShipDate, ...upcomingBatchDates(firstShipDate, 24).filter((date) => date > firstShipDate).slice(0, count - 1)]
        : subscription
        ? upcomingBatchDates(firstAvailable > lastShipDate ? firstAvailable : lastShipDate).filter((date) => date > lastShipDate).slice(0, count)
        : defaultDates;
      if (!isBirthdayPostcard && dates.includes("2027-01-01")) throw new ImportError(409, "The January 1 printer packet is frozen.");
      if (!isBirthdayPostcard && dates.length) {
        const [released] = await tx.select({ batchDate: fulfillmentExports.batchDate }).from(fulfillmentExports)
          .where(and(inArray(fulfillmentExports.batchDate, dates), eq(fulfillmentExports.exportKind, "Main"),
            ne(fulfillmentExports.designGroup, "COMBINED_PRODUCTION_LIST"))).limit(1);
        if (released) throw new ImportError(409, "A main printer export already exists for " + released.batchDate + ". Review the handoff before adding this order.");
      }
      const plan = { subscriptionId: subscription?.id ?? null, recipientName: input.recipientName.trim(), character: mailingCharacter, firstLetter, dates, existingMailing, ...(isBirthdayPostcard ? { birthdayDate, postcardMailDate, postcardSender } : {}) };
      const confirmation = JSON.stringify(plan);
      if (preview) return { ...plan, confirmation };
      if ((existingMailing || expected !== undefined) && expected !== confirmation) throw new ImportError(409, "The schedule changed. Preview this order again before applying it.");
      if (!subscriber) {
        const subscriberId = buildSubscriberId({ email, recipientName: input.recipientName, address: input.addressLine1 });
        [subscriber] = await tx.insert(subscribers).values({ id: subscriberId, email, name: input.customerName.trim() }).returning();
      } else if (subscriber.name !== input.customerName.trim()) {
        [subscriber] = await tx.update(subscribers).set({ name: input.customerName.trim() }).where(eq(subscribers.id, subscriber.id)).returning();
      }

      const address = [input.addressLine1, input.addressLine2, input.city, input.addressState, input.postalCode].filter(Boolean).join(" ");
      const recipientId = buildRecipientId({ subscriberId: subscriber.id, recipientName: input.recipientName, address });
      if (subscription) {
        [subscription] = await tx.update(subscriptions).set({ status: "Active", termType: input.plan, totalLettersExpected: existingMailing ? Math.max(subscription.totalLettersExpected, firstLetter) : Math.max(subscription.totalLettersExpected, firstLetter - 1) + count, recipientName: input.recipientName.trim(), addressLine1: input.addressLine1.trim(), addressLine2: input.addressLine2.trim() || null, city: input.city.trim() || null, state: input.addressState.trim() || null, zip: input.postalCode.trim() || null }).where(eq(subscriptions.id, subscription.id)).returning();
      } else {
        const subscriptionId = buildSubscriptionId({ recipientId, character: input.character, plan: isBirthdayPostcard || isNorthPole ? `${input.plan}-${remote.id}` : input.plan });
        [subscription] = await tx.insert(subscriptions).values({ id: subscriptionId, subscriberId: subscriber.id, character: input.character, termType: input.plan, status: "Active", startedAt: remote.createdOn ? new Date(remote.createdOn) : null, totalLettersExpected: count, recipientName: input.recipientName.trim(), addressLine1: input.addressLine1.trim(), addressLine2: input.addressLine2.trim() || null, city: input.city.trim() || null, state: input.addressState.trim() || null, zip: input.postalCode.trim() || null }).returning();
      }
      const orderId = `SQ-${remote.id}`;
      await tx.insert(orders).values({ id: orderId, subscriptionId: subscription.id, externalOrderNumber: remote.orderNumber, orderedAt: remote.createdOn ? new Date(remote.createdOn) : null, billingAddressLine1: remote.billingAddressLine1 || null, billingAddressLine2: remote.billingAddressLine2 || null, billingCity: remote.billingCity || null, billingState: remote.billingState || null, billingZip: remote.billingPostalCode || null, billingCountry: remote.billingCountry || null, childFirstName: isNorthPole ? String(input.childFirstName || "").trim() : null, preferredWoodlandCharacter: isNorthPole ? String(input.preferredWoodlandCharacter || "").trim() || null : null, northPolePersonalization: isNorthPole ? String(input.northPolePersonalization || "").trim() || null : null });
      for (let index = 0; index < count; index += 1) {
        const letterNumber = firstLetter + index;
        const sourceRow = String(1_000_000_000 + review.id * 100 + index);
        const birthdayNote = isBirthdayPostcard ? `; BIRTHDAY: ${birthdayDate}; POSTCARD FROM: ${postcardSender}` : "";
        const northPoleNote = isNorthPole ? `; NORTH POLE CHILD FIRST NAME: ${String(input.childFirstName || "").trim()}; PREFERRED WOODLAND CHARACTER: ${String(input.preferredWoodlandCharacter || "").trim() || "None selected"}; NORTH POLE PERSONALIZATION: ${String(input.northPolePersonalization || "").trim() || "None provided"}` : "";
        await tx.insert(mailings).values({ id: `${orderId}::${mailingCharacter}::${letterNumber}`, subscriptionId: subscription.id, appMailingId: buildMailingId({ orderId, recipientId, character: mailingCharacter, letterNumber, sourceRow }), lastSourceRow: sourceRow, letterNumber, scheduledDate: dates[index], status: "To Prepare", active: true, notes: `Imported from Squarespace order #${remote.orderNumber}${birthdayNote}${northPoleNote}${mailingCharacter === "New Ringo" ? "; New Ringo edition." : ""}`, recipientName: input.recipientName.trim(), addressLine1: input.addressLine1.trim(), addressLine2: input.addressLine2.trim() || null, city: input.city.trim() || null, state: input.addressState.trim() || null, zip: input.postalCode.trim() || null });
      }
      if (existingMailing) {
        await tx.insert(auditEvents).values({ actorEmail, kind: "squarespaceRenewalCredit", itemKey: existingMailing.id, newValue: orderId });
      }
      await tx.update(squarespaceOrderReviews).set({ status: "Imported", reviewedAt: new Date() }).where(eq(squarespaceOrderReviews.id, review.id));
      await tx.insert(ingestionEvents).values({ source: "squarespace_sync", rawPayload: { order: remote, corrections: { ...input, ...(isBirthdayPostcard ? { birthdayDate, postcardMailDate, postcardSender } : {}) }, existingMailing }, status: "success", summary: `Imported Squarespace order ${remote.orderNumber}: ${count} mailing(s)` });
      await tx.insert(auditEvents).values({ actorEmail, kind: "squarespaceImport", itemKey: remote.id, previousValue: "Pending review", newValue: `${subscriber.id}; ${subscription.id}; ${count} mailing(s)` });
      if (process.env.SMARTSHEET_SYNC_ENABLED === "true" && !isBirthdayPostcard && !isNorthPole) {
        await tx.insert(ingestionEvents).values({ source: "smartsheet_schedule", status: "pending", rawPayload: { orderId }, summary: "Awaiting Smartsheet verification" });
      }
      return { subscriberId: subscriber.id, mailingCount: count };
    });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof ImportError) return Response.json({ error: error.message }, { status: error.status });
    if (isPostgresTimeout(error)) return Response.json({ error: "The import timed out safely and no customer data was saved. Please try again." }, { status: 503 });
    console.error("Could not import Squarespace order", error);
    return Response.json({ error: "Could not import this Squarespace order." }, { status: 500 });
  }
}

function isPostgresTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const candidate = current as { code?: unknown; cause?: unknown };
    if (candidate.code === "57014" || candidate.code === "55P03") return true;
    current = candidate.cause;
  }
  return false;
}

class ImportError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
