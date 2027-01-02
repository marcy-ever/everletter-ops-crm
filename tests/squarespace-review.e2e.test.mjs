import assert from "node:assert/strict";
import test from "node:test";
import { eq } from "drizzle-orm";
import { e2eSkipReason, truncateAllTables } from "./e2e-helpers.mjs";

const skip = e2eSkipReason({ requiresFixture: false });

test("a Squarespace order can be safely staged once without creating customer records", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { auditEvents, squarespaceOrderReviews, subscribers } = await import("../db/schema/index.ts");
  const { GET, POST } = await import("../app/api/squarespace-reviews/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  await db.delete(auditEvents);
  const order = { id: "sq-safe-1", orderNumber: "101", createdOn: "2026-09-01T12:00:00Z", customerName: "Safe Review", customerEmail: "review@example.test", shippingAddress: "1 Main St", products: ["Marley – Monthly Subscription"], details: [], paymentState: "PAID", recipientName: "Jamie", character: "Marley", plan: "Month-to-month", existing: false, warnings: [] };
  const response = await POST(new Request("http://localhost/api/squarespace-reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order }) }));
  assert.equal(response.status, 200);
  assert.equal((await db.select().from(squarespaceOrderReviews)).length, 1);
  assert.equal((await db.select().from(subscribers)).length, 0, "staging must not create a customer");
  assert.equal((await db.select().from(auditEvents).where(eq(auditEvents.kind, "squarespaceReview"))).length, 1);
  const duplicate = await POST(new Request("http://localhost/api/squarespace-reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order }) }));
  assert.equal(duplicate.status, 409);
  const listed = await GET();
  assert.equal((await listed.json()).reviews.length, 1);
});

test("a confirmed Squarespace review creates the customer, subscription, order, and mailing schedule exactly once", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { auditEvents, mailings, orders, squarespaceOrderReviews, subscribers, subscriptions } = await import("../db/schema/index.ts");
  const { POST: stage } = await import("../app/api/squarespace-reviews/route.ts");
  const { POST: importReview } = await import("../app/api/squarespace-reviews/import/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  await db.delete(auditEvents);
  const order = { id: "sq-import-1", orderNumber: "202", createdOn: "2025-09-01T12:00:00Z", customerName: "Taylor Customer", customerEmail: "Taylor@Example.test", shippingAddress: "10 Pine St", addressLine1: "10 Pine St", city: "Denver", addressState: "CO", postalCode: "80202", billingAddress: "99 Buyer Lane", billingAddressLine1: "99 Buyer Lane", billingCity: "Boulder", billingState: "CO", billingPostalCode: "80301", billingCountry: "US", products: ["Letters from Ringo"], details: [], paymentState: "PAID", fulfillmentStatus: "PENDING", testMode: false, recipientName: "Jamie", character: "Ringo", plan: "6-month", giftMessage: "Love from Grandma", existing: false, warnings: [] };
  const staged = await stage(new Request("http://localhost/api/squarespace-reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order }) }));
  const reviewId = (await staged.json()).reviewId;
  const input = { email: "taylor@example.test", customerName: "Taylor Customer", recipientName: "Jamie", addressLine1: "10 Pine St", addressLine2: "", city: "Denver", addressState: "CO", postalCode: "80202", character: "Ringo", plan: "6-month" };
  const importRequest = () => new Request("http://localhost/api/squarespace-reviews/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reviewId, input }) });
  const attempts = await Promise.all([importReview(importRequest()), importReview(importRequest())]);
  assert.deepEqual(attempts.map((response) => response.status).sort(), [200, 409]);
  assert.equal((await db.select().from(subscribers)).length, 1);
  assert.equal((await db.select().from(subscriptions)).length, 1);
  const importedOrders = await db.select().from(orders);
  assert.equal(importedOrders.length, 1);
  assert.equal(importedOrders[0].billingAddressLine1, "99 Buyer Lane");
  assert.equal((await db.select().from(mailings)).length, 12);
  const importedMailings = await db.select().from(mailings);
  assert.doesNotMatch(importedMailings.find((mailing) => mailing.letterNumber === 1).notes, /GIFT MESSAGE|Love from Grandma/);
  assert.doesNotMatch(importedMailings.find((mailing) => mailing.letterNumber === 2).notes, /GIFT MESSAGE/);
  assert.equal((await db.select().from(squarespaceOrderReviews))[0].status, "Imported");
  assert.equal((await db.select().from(auditEvents).where(eq(auditEvents.kind, "squarespaceImport"))).length, 1);
  const { GET: getMarketingAddresses } = await import("../app/api/marketing-addresses/route.ts");
  const marketing = await (await getMarketingAddresses()).json();
  assert.equal(marketing.rows.length, 1);
  assert.equal(marketing.rows[0].buyerName, "Taylor Customer");
  assert.match(marketing.rows[0].billingAddress, /99 Buyer Lane.*Boulder/);
  assert.match(marketing.rows[0].mailingAddress, /10 Pine St.*Denver/);
  const duplicate = await importReview(new Request("http://localhost/api/squarespace-reviews/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reviewId, input }) }));
  assert.equal(duplicate.status, 409);
  assert.equal((await db.select().from(mailings)).length, 12);
});

test("North Pole product mapping preserves personalization and imports exactly one A9 mailing without duplicates", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { mailings, orders, squarespaceOrderReviews, subscriptions } = await import("../db/schema/index.ts");
  const { GET: preview } = await import("../app/api/squarespace-preview/route.ts");
  const { POST: stage } = await import("../app/api/squarespace-reviews/route.ts");
  const { POST: importReview } = await import("../app/api/squarespace-reviews/import/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  const remote = {
    id: "sq-03085", orderNumber: "03085", createdOn: "2026-11-21T12:00:00Z", customerEmail: "amy@example.test", paymentState: "PAID", fulfillmentStatus: "PENDING", testmode: false,
    billingAddress: { firstName: "Amy", lastName: "Farkas", address1: "99 Buyer Lane", city: "Wilmington", state: "OH", postalCode: "45177", countryCode: "US" },
    shippingAddress: { firstName: "Joseph", lastName: "Howell", address1: "120 Springbird Court", city: "Wilmington", state: "OH", postalCode: "45177", countryCode: "US" },
    lineItems: [{ productName: "A Personalized Christmas Letter from the North Pole", quantity: 1, customizations: [
      { label: "Recipient Name", value: "Joseph Howell" },
      { label: "Child's first name", value: "Joe" },
      { label: "Preferred woodland character", value: "Ringo" },
      { label: "Tell us something wonderful about your child", value: "helped when I was in the hospital like such a good, big boy" },
    ] }],
  };
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SQUARESPACE_API_KEY;
  process.env.SQUARESPACE_API_KEY = "test-key";
  globalThis.fetch = async () => new Response(JSON.stringify({ result: [remote], pagination: { hasNextPage: false } }), { status: 200 });
  let parsed;
  try {
    const response = await preview();
    parsed = (await response.json()).orders[0];
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.SQUARESPACE_API_KEY; else process.env.SQUARESPACE_API_KEY = originalKey;
  }
  assert.equal(parsed.character, "North Pole");
  assert.equal(parsed.plan, "One-time");
  assert.equal(parsed.recipientName, "Joseph Howell");
  assert.equal(parsed.childFirstName, "Joe");
  assert.equal(parsed.preferredWoodlandCharacter, "Ringo");
  assert.match(parsed.northPolePersonalization, /helped when I was in the hospital/);
  assert.equal(parsed.giftMessage, "");
  assert.ok(!parsed.warnings.includes("Plan needs review"));
  assert.ok(!parsed.warnings.includes("Character needs review"));

  const staged = await stage(new Request("http://localhost/api/squarespace-reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order: parsed }) }));
  const reviewId = (await staged.json()).reviewId;
  const input = { email: parsed.customerEmail, customerName: parsed.customerName, recipientName: parsed.recipientName, addressLine1: parsed.addressLine1, addressLine2: parsed.addressLine2, city: parsed.city, addressState: parsed.addressState, postalCode: parsed.postalCode, character: parsed.character, plan: parsed.plan, childFirstName: parsed.childFirstName, preferredWoodlandCharacter: parsed.preferredWoodlandCharacter, northPolePersonalization: parsed.northPolePersonalization };
  const imported = await importReview(new Request("http://localhost/api/squarespace-reviews/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reviewId, input }) }));
  assert.equal(imported.status, 200);
  const [storedOrder] = await db.select().from(orders);
  assert.equal(storedOrder.childFirstName, "Joe");
  assert.equal(storedOrder.preferredWoodlandCharacter, "Ringo");
  assert.match(storedOrder.northPolePersonalization, /hospital/);
  const [subscription] = await db.select().from(subscriptions);
  assert.equal(subscription.character, "North Pole");
  assert.equal(subscription.termType, "One-time");
  assert.equal(subscription.totalLettersExpected, 1);
  const importedMailings = await db.select().from(mailings);
  assert.equal(importedMailings.length, 1);
  assert.equal(importedMailings[0].letterNumber, 1);
  assert.equal(importedMailings[0].scheduledDate, "2026-12-01");
  assert.equal(importedMailings[0].recipientName, "Joseph Howell");
  assert.match(importedMailings[0].notes, /NORTH POLE CHILD FIRST NAME: Joe/);
  assert.match(importedMailings[0].notes, /PREFERRED WOODLAND CHARACTER: Ringo/);
  assert.match(importedMailings[0].notes, /NORTH POLE PERSONALIZATION:/);
  assert.doesNotMatch(importedMailings[0].notes, /GIFT MESSAGE/);
  assert.equal((await db.select().from(mailings)).length, 1);
  assert.equal((await db.select().from(squarespaceOrderReviews))[0].status, "Imported");
});

test("automatic Squarespace intake establishes a safe baseline, then stages only newer paid orders", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { auditEvents, integrationSyncState, squarespaceOrderReviews } = await import("../db/schema/index.ts");
  const { POST: sync } = await import("../app/api/squarespace-sync/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  await db.delete(auditEvents);
  const remote = (id, number, createdOn) => ({ id, orderNumber: number, createdOn, customerEmail: `${id}@example.test`, paymentState: "PAID", fulfillmentStatus: "PENDING", testmode: false, shippingAddress: { firstName: "Taylor", lastName: "Customer", address1: "10 Pine St", city: "Denver", state: "CO", postalCode: "80202" }, lineItems: [{ productName: "Letters from Ringo", variantOptions: [{ optionName: "Character", value: "Letters from Ringo" }, { optionName: "Plan", value: "Monthly" }], customizations: [{ label: "Recipient Name", value: "Jamie" }] }] });
  let result = [remote("historical", "300", "2026-09-01T12:00:00Z")];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ result, pagination: { hasNextPage: false } }), { status: 200 });
  try {
    const initialized = await sync();
    assert.equal((await initialized.json()).staged, 0);
    assert.equal((await db.select().from(integrationSyncState)).length, 1);
    assert.equal((await db.select().from(squarespaceOrderReviews)).length, 0, "historical orders must not flood Needs Review");
    result = [remote("new-order", "301", "2026-09-02T12:00:00Z"), ...result];
    const checked = await sync();
    assert.equal((await checked.json()).staged, 1);
    assert.equal((await db.select().from(squarespaceOrderReviews)).length, 1);
    assert.equal((await db.select().from(auditEvents).where(eq(auditEvents.kind, "squarespaceAutoReview"))).length, 1);
    const repeated = await sync();
    assert.equal((await repeated.json()).staged, 0);
    assert.equal((await db.select().from(squarespaceOrderReviews)).length, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("an unwanted Squarespace review can be ignored without creating customer data", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { auditEvents, squarespaceOrderReviews, subscribers } = await import("../db/schema/index.ts");
  const { POST: stage } = await import("../app/api/squarespace-reviews/route.ts");
  const { POST: ignore } = await import("../app/api/squarespace-reviews/[id]/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  await db.delete(auditEvents);
  const order = { id: "sq-ignore-1", orderNumber: "401", createdOn: "2026-09-02T12:00:00Z", customerName: "Ignore Me", customerEmail: "ignore@example.test", shippingAddress: "1 Main St", products: ["Not an Everletter order"], details: [], paymentState: "PAID", recipientName: "Jamie", character: "Needs Review", plan: "Needs Review", existing: false, warnings: ["Character needs review"] };
  const staged = await stage(new Request("http://localhost/api/squarespace-reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order }) }));
  const reviewId = (await staged.json()).reviewId;
  const response = await ignore(new Request(`http://localhost/api/squarespace-reviews/${reviewId}`, { method: "POST" }), { params: Promise.resolve({ id: String(reviewId) }) });
  assert.equal(response.status, 200);
  assert.equal((await db.select().from(squarespaceOrderReviews))[0].status, "Ignored");
  assert.equal((await db.select().from(subscribers)).length, 0);
  assert.equal((await db.select().from(auditEvents).where(eq(auditEvents.kind, "squarespaceIgnored"))).length, 1);
  const repeated = await ignore(new Request(`http://localhost/api/squarespace-reviews/${reviewId}`, { method: "POST" }), { params: Promise.resolve({ id: String(reviewId) }) });
  assert.equal(repeated.status, 409);
});

test("a pending Squarespace renewal links to its existing customer by email", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { squarespaceOrderReviews, subscribers } = await import("../db/schema/index.ts");
  const { GET } = await import("../app/api/squarespace-reviews/route.ts");
  const db = getDb();
  await db.delete(squarespaceOrderReviews);
  await db.insert(subscribers).values({ id: "SUB-LINK", email: "Marcy@Example.test", name: "Marcy Customer" });
  await db.insert(squarespaceOrderReviews).values({ squarespaceOrderId: "sq-link-1", orderNumber: "501", stagedBy: "test@example.test", snapshot: { id: "sq-link-1", orderNumber: "501", createdOn: "2026-09-02T12:00:00Z", customerName: "Marcy Customer", customerEmail: "marcy@example.test", shippingAddress: "1 Main St", products: ["Letters"], details: [], paymentState: "PAID", recipientName: "Jamie", character: "Ringo", plan: "Month-to-month", existing: false, warnings: [] } });
  const response = await GET();
  const body = await response.json();
  assert.equal(body.reviews[0].order.subscriberId, "SUB-LINK");
});

test("an already-staged legacy North Pole review is repaired safely without importing it", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { mailings, squarespaceOrderReviews } = await import("../db/schema/index.ts");
  const { GET } = await import("../app/api/squarespace-reviews/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  await db.insert(squarespaceOrderReviews).values({
    squarespaceOrderId: "sq-03085-legacy", orderNumber: "03085", stagedBy: "test@example.test",
    snapshot: { id: "sq-03085-legacy", orderNumber: "03085", createdOn: "2026-11-21T12:00:00Z", customerName: "Amy Farkas", customerEmail: "amy@example.test", shippingAddress: "120 Springbird Court", products: ["A Personalized Christmas Letter from the North Pole"], details: ["Recipient Name: Joseph Howell", "Child's first name: Joe", "Preferred woodland character: Ringo", "Tell us something wonderful about your child: Helped when I was in the hospital"], paymentState: "PAID", recipientName: "Joseph Howell", character: "Ringo", plan: "Needs Review", existing: false, warnings: ["Plan needs review"] },
  });
  const body = await (await GET()).json();
  assert.equal(body.reviews[0].order.character, "North Pole");
  assert.equal(body.reviews[0].order.plan, "One-time");
  assert.equal(body.reviews[0].order.childFirstName, "Joe");
  assert.equal(body.reviews[0].order.preferredWoodlandCharacter, "Ringo");
  assert.match(body.reviews[0].order.northPolePersonalization, /hospital/);
  assert.deepEqual(body.reviews[0].order.warnings, []);
  assert.equal((await db.select().from(mailings)).length, 0, "reading the repaired review must not approve or import it");
  assert.equal((await db.select().from(squarespaceOrderReviews))[0].status, "Pending");
});

test("a renewal counts an existing mailing and creates only the missing letter on concurrent confirmation", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { auditEvents, fulfillmentExports, mailings, orders, squarespaceOrderReviews, subscribers, subscriptions } = await import("../db/schema/index.ts");
  const { POST: stage } = await import("../app/api/squarespace-reviews/route.ts");
  const { POST: importReview } = await import("../app/api/squarespace-reviews/import/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  await db.delete(auditEvents);
  const input = { email: "renewal@example.test", customerName: "Test Buyer", recipientName: "Test Recipient", addressLine1: "10 Example St", addressLine2: "", city: "Denver", addressState: "CO", postalCode: "80202", character: "Ringo", plan: "Month-to-month" };
  await db.insert(subscribers).values({ id: "SUB-RENEWAL", name: input.customerName, email: input.email });
  await db.insert(subscriptions).values({ id: "PLAN-RENEWAL", subscriberId: "SUB-RENEWAL", recipientName: input.recipientName, character: input.character, termType: input.plan, totalLettersExpected: 13, status: "Active" });
  const existing = { id: "ORD-HISTORY::Ringo::13", appMailingId: "MAIL-EXISTING", subscriptionId: "PLAN-RENEWAL", recipientName: input.recipientName, letterNumber: 13, scheduledDate: "2027-01-15", status: "To Prepare", active: true, notes: "Already sent to printer" };
  await db.insert(mailings).values(existing);
  const order = { id: "sq-renewal", orderNumber: "9100", createdOn: "2027-01-10T12:00:00Z", customerName: input.customerName, customerEmail: input.email, shippingAddress: input.addressLine1, products: ["Ringo Monthly Subscription"], details: [], paymentState: "PAID", recipientName: input.recipientName, character: input.character, plan: input.plan, existing: false, warnings: [] };
  const historical = { ...order, id: "sq-historical-renewal", orderNumber: "9090", createdOn: "2026-12-10T12:00:00Z" };
  const historicalStage = await stage(new Request("http://localhost/api/squarespace-reviews", { method: "POST", body: JSON.stringify({ order: historical }) }));
  const historicalReviewId = (await historicalStage.json()).reviewId;
  const historicalPreview = await importReview(new Request("http://localhost/api/squarespace-reviews/import", { method: "POST", body: JSON.stringify({ reviewId: historicalReviewId, input, preview: true }) }));
  assert.equal(historicalPreview.status, 409);
  assert.match((await historicalPreview.json()).error, /already covers this payment window/);
  assert.equal((await db.select().from(mailings)).length, 1);
  const staged = await stage(new Request("http://localhost/api/squarespace-reviews", { method: "POST", body: JSON.stringify({ order }) }));
  const { reviewId } = await staged.json();
  const request = (options) => new Request("http://localhost/api/squarespace-reviews/import", { method: "POST", body: JSON.stringify({ reviewId, input, ...options }) });
  const normal = await (await importReview(request({ preview: true }))).json();
  assert.equal(normal.firstLetter, 14);
  assert.equal(normal.dates.length, 2);
  const previewResponse = await importReview(request({ preview: true, existingLetterNumber: 13 }));
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.deepEqual(preview.existingMailing, { id: existing.id, letterNumber: 13, scheduledDate: "2027-01-15" });
  assert.equal(preview.firstLetter, 14);
  assert.deepEqual(preview.dates, ["2027-02-01"]);
  assert.equal((await db.select().from(mailings)).length, 1);
  assert.equal((await importReview(request({ existingLetterNumber: 13 }))).status, 409);
  const confirm = () => importReview(request({ existingLetterNumber: 13, expected: preview.confirmation }));
  const [archive] = await db.insert(fulfillmentExports).values({ batchDate: "2027-02-01", batchName: "Synthetic handoff", exportKind: "Main", designGroup: "Ringo_A7", rowCount: 1, snapshot: [] }).returning();
  const blocked = await confirm();
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /main printer export already exists/);
  assert.equal((await db.select().from(mailings)).length, 1);
  await db.delete(fulfillmentExports).where(eq(fulfillmentExports.id, archive.id));
  const attempts = await Promise.all([confirm(), confirm()]);
  assert.deepEqual(attempts.map((response) => response.status).sort(), [200, 409]);
  assert.equal((await confirm()).status, 409);
  const rows = (await db.select().from(mailings)).sort((a, b) => a.letterNumber - b.letterNumber);
  assert.deepEqual(rows.map(({ letterNumber, scheduledDate, status }) => [letterNumber, scheduledDate, status]), [
    [13, "2027-01-15", "To Prepare"], [14, "2027-02-01", "To Prepare"],
  ]);
  assert.equal(rows[0].id, existing.id);
  assert.equal(rows[0].notes, existing.notes);
  assert.equal((await db.select().from(subscriptions))[0].totalLettersExpected, 14);
  assert.equal((await db.select().from(orders)).length, 1);
  assert.equal((await db.select().from(squarespaceOrderReviews).where(eq(squarespaceOrderReviews.id, reviewId)))[0].status, "Imported");
  const [credit] = await db.select().from(auditEvents).where(eq(auditEvents.kind, "squarespaceRenewalCredit"));
  assert.equal(credit.itemKey, existing.id);
  assert.equal(credit.newValue, "SQ-sq-renewal");
});

test("a staged birthday postcard preserves the birth year and previews and saves a separate mailing date", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { ingestionEvents, mailings, subscriptions } = await import("../db/schema/index.ts");
  const { GET, POST: stage } = await import("../app/api/squarespace-reviews/route.ts");
  const { POST: importReview } = await import("../app/api/squarespace-reviews/import/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  const input = { email: "postcard@example.test", customerName: "Test Buyer", recipientName: "Test Recipient", addressLine1: "10 Example St", addressLine2: "", city: "Denver", addressState: "CO", postalCode: "80202", character: "Birthday Postcard", plan: "One-time", birthdayDate: "2022-02-14" };
  const order = { id: "sq-postcard", orderNumber: "9121", createdOn: "2026-12-11T12:00:00Z", customerName: input.customerName, customerEmail: input.email, shippingAddress: input.addressLine1, products: ["Birthday Postcard from an Everletter Friend"], details: ["Character: Oliver"], paymentState: "PAID", recipientName: input.recipientName, character: input.character, plan: input.plan, birthdayDate: input.birthdayDate, existing: false, warnings: ["Birthday postcard mail date has already passed"] };
  const staged = await stage(new Request("http://localhost/api/squarespace-reviews", { method: "POST", body: JSON.stringify({ order }) }));
  const { reviewId } = await staged.json();
  const pending = (await (await GET()).json()).reviews[0].order;
  assert.equal(pending.birthdayDate, "2022-02-14");
  assert.equal(pending.postcardMailDate, "2027-02-07");
  const request = (preview, postcardMailDate, expected, postcardSender) => new Request("http://localhost/api/squarespace-reviews/import", { method: "POST", body: JSON.stringify({ reviewId, input: { ...input, postcardMailDate, postcardSender }, preview, expected }) });
  const defaultPlan = await (await importReview(request(true))).json();
  assert.deepEqual(defaultPlan.dates, ["2027-02-07"]);
  assert.equal(defaultPlan.postcardSender, "Oliver");
  assert.equal((await importReview(request(true, "2027-02-07", undefined, "Legends"))).status, 400);
  assert.equal((await importReview(request(true, "2022-02-07"))).status, 400);
  const adjusted = await (await importReview(request(true, "2027-02-08"))).json();
  assert.deepEqual(adjusted.dates, ["2027-02-08"]);
  assert.equal((await importReview(request(false, "2027-02-08", adjusted.confirmation))).status, 200);
  const [mailing] = await db.select().from(mailings);
  assert.equal(mailing.scheduledDate, "2027-02-08");
  assert.match(mailing.notes, /BIRTHDAY: 2022-02-14/);
  assert.match(mailing.notes, /POSTCARD FROM: Oliver/);
  assert.equal((await db.select().from(subscriptions))[0].termType, "One-time");
  const [ingestion] = await db.select().from(ingestionEvents)
    .where(eq(ingestionEvents.summary, "Imported Squarespace order 9121: 1 mailing(s)"));
  assert.equal(ingestion.rawPayload.corrections.birthdayDate, "2022-02-14");
  assert.equal(ingestion.rawPayload.corrections.postcardSender, "Oliver");
  assert.equal(ingestion.rawPayload.corrections.postcardMailDate, "2027-02-08");
});

test("the birthday postcard uses its own selected option on a mixed order", { skip }, async () => {
  const { GET: preview } = await import("../app/api/squarespace-preview/route.ts");
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SQUARESPACE_API_KEY;
  process.env.SQUARESPACE_API_KEY = "test-key";
  globalThis.fetch = async () => Response.json({ result: [{
    id: "sq-mixed-postcard", orderNumber: "9109", createdOn: "2026-12-11T12:00:00Z", customerEmail: "mixed@example.test", paymentState: "PAID",
    formSubmission: [{ label: "Character", value: "Harper" }],
    lineItems: [
      { id: "postcard", productName: "Birthday Postcard from an Everletter Friend", variantOptions: [{ optionName: "Character", value: "Oliver" }], customizations: [{ label: "Child's Birthday", value: "08/04/2021" }] },
      { id: "subscription", productName: "The Legends Series – 12-Month Plan", variantOptions: [{ optionName: "Character", value: "Legends" }] },
    ],
  }] });
  try {
    const { orders } = await (await preview()).json();
    const [postcard, subscription] = orders;
    assert.equal(postcard.id, "sq-mixed-postcard::item::postcard");
    assert.equal(postcard.character, "Birthday Postcard");
    assert.equal(postcard.postcardSender, "Oliver");
    assert.equal(postcard.postcardMailDate, "2027-07-28");
    assert.equal(subscription.id, "sq-mixed-postcard::item::subscription");
    assert.equal(subscription.character, "Legends");
    assert.equal(subscription.postcardSender, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.SQUARESPACE_API_KEY; else process.env.SQUARESPACE_API_KEY = originalKey;
  }
});

test("an existing Marley recipient stays Marley while a new Marley checkout is reviewed as Gazette", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { mailings, squarespaceOrderReviews, subscribers, subscriptions } = await import("../db/schema/index.ts");
  const { GET } = await import("../app/api/squarespace-reviews/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  await db.insert(subscribers).values({ id: "SUB-MARLEY", name: "Test Buyer", email: "marley-renewal@example.test" });
  await db.insert(subscriptions).values({ id: "PLAN-MARLEY", subscriberId: "SUB-MARLEY", recipientName: "Test Recipient", character: "Marley", termType: "Month-to-month", totalLettersExpected: 2, status: "Active" });
  await db.insert(mailings).values({ id: "MARLEY-1", appMailingId: "MAIL-MARLEY", subscriptionId: "PLAN-MARLEY", recipientName: "Test Recipient", letterNumber: 1, scheduledDate: "2026-12-01", status: "Mailed", active: true });
  const base = { createdOn: "2026-12-11T12:00:00Z", customerName: "Test Buyer", shippingAddress: "1 Example St", products: ["Marley Monthly Subscription"], details: [], paymentState: "PAID", recipientName: "Test Recipient", character: "Marley", plan: "Month-to-month", existing: false, warnings: [] };
  for (const [number, email] of [["9201", "marley-renewal@example.test"], ["9202", "new-gazette@example.test"]]) {
    await db.insert(squarespaceOrderReviews).values({ squarespaceOrderId: number, orderNumber: number, snapshot: { ...base, id: number, orderNumber: number, customerEmail: email } });
  }
  const { reviews } = await (await GET()).json();
  assert.equal(reviews.find(({ order }) => order.orderNumber === "9201").order.character, "Marley");
  assert.equal(reviews.find(({ order }) => order.orderNumber === "9202").order.character, "Gazette");
});

test("four late-December notices stage once and preserve the closed January 1 batch", { skip }, async () => {
  const { getDb } = await import("../db/index.ts");
  const { fulfillmentExports, integrationSyncState, mailings, orders, squarespaceOrderReviews, subscribers, subscriptions } = await import("../db/schema/index.ts");
  const { POST: sync } = await import("../app/api/squarespace-sync/route.ts");
  const { POST: review } = await import("../app/api/squarespace-reviews/import/route.ts");
  const db = getDb();
  await truncateAllTables(db);
  await db.insert(integrationSyncState).values({ provider: "squarespace_orders", baselineOrderCreatedAt: new Date("2026-12-20T00:00:00Z") });
  const archived = { batchDate: "2027-01-01", batchName: "Synthetic closed batch", exportKind: "Main", designGroup: "Legends_A7", rowCount: 1, snapshot: [{ letter: 8 }] };

  const cases = [
    { id: "gift", number: "9101", series: "Ringo", term: "6-month", ordered: "2026-12-25", letter: 0 },
    { id: "renew-a", number: "9102", series: "Harper", term: "Month-to-month", ordered: "2026-12-28", letter: 12 },
    { id: "renew-b", number: "9103", series: "Ringo", term: "Month-to-month", ordered: "2026-12-28", letter: 12 },
    { id: "renew-c", number: "9104", series: "Legends", term: "Month-to-month", ordered: "2026-12-29", letter: 8 },
  ];
  for (const item of cases.filter(({ letter }) => letter)) {
    const { id, series, term, letter } = item;
    await db.insert(subscribers).values({ id, email: id + "@example.test", name: "Synthetic Buyer" });
    await db.insert(subscriptions).values({ id, subscriberId: id, character: series, termType: term, status: "Active", totalLettersExpected: letter, recipientName: "Synthetic Recipient" });
    await db.insert(mailings).values({ id, appMailingId: id, subscriptionId: id, recipientName: "Synthetic Recipient", active: true, status: "To Prepare", letterNumber: letter, scheduledDate: letter === 8 ? "2027-01-01" : "2026-12-15" });
  }
  const result = cases.map(({ id, number, series, term, ordered }) => ({
    id, orderNumber: number, createdOn: ordered + "T12:00:00Z", customerEmail: id + "@example.test", paymentState: "PAID", fulfillmentStatus: "PENDING",
    shippingAddress: { firstName: "Synthetic", lastName: "Buyer", address1: "1 Example St", city: "Denver", state: "CO", postalCode: "80202" },
    lineItems: [{ productName: series + " " + term, variantOptions: [{ optionName: "Character", value: series }, { optionName: "Plan", value: term }], customizations: [{ label: "Recipient Name", value: "Synthetic Recipient" }] }],
  }));
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SQUARESPACE_API_KEY;
  process.env.SQUARESPACE_API_KEY = "synthetic";
  globalThis.fetch = async () => Response.json({ result });
  try {
    assert.equal((await (await sync()).json()).staged, 4);
    assert.equal((await (await sync()).json()).staged, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.SQUARESPACE_API_KEY; else process.env.SQUARESPACE_API_KEY = originalKey;
  }
  const staged = await db.select().from(squarespaceOrderReviews);
  assert.equal(staged.length, 4);
  assert.ok(staged.every((row) => row.status === "Pending"));
  const gift = staged.find((row) => row.orderNumber === "9101");
  const input = { email: "gift@example.test", customerName: "Synthetic Buyer", recipientName: "Synthetic Recipient", addressLine1: "1 Example St", addressLine2: "", city: "Denver", addressState: "CO", postalCode: "80202", character: "Ringo", plan: "6-month" };
  const request = (options) => review(new Request("http://localhost/api/squarespace-reviews/import", {
    method: "POST", body: JSON.stringify({ reviewId: gift.id, input, ...options }),
  }));
  const stale = { dates: ["2027-01-01"], confirmation: "stale-january-1-preview" };
  assert.equal((await request({ preview: true })).status, 409);
  assert.equal(stale.dates[0], "2027-01-01");
  const [archive] = await db.insert(fulfillmentExports).values(archived).returning();
  assert.equal((await request({ preview: true })).status, 409);
  assert.equal((await request({ expected: stale.confirmation })).status, 409);
  assert.equal((await request({ firstShipDate: "2027-01-01" })).status, 409);
  const response = await request({ preview: true, firstShipDate: "2027-01-15" });
  assert.equal(response.status, 200);
  const plan = await response.json();
  assert.equal(plan.subscriptionId, null);
  assert.equal(plan.firstLetter, 1);
  assert.deepEqual(plan.dates, ["2027-01-15", "2027-02-01", "2027-02-15", "2027-03-01", "2027-03-15", "2027-04-01", "2027-04-15", "2027-05-01", "2027-05-15", "2027-06-01", "2027-06-15", "2027-07-01"]);
  assert.equal((await db.select().from(mailings)).length, 3);
  assert.equal((await db.select().from(orders)).length, 0);
  assert.deepEqual((await db.select().from(fulfillmentExports).where(eq(fulfillmentExports.id, archive.id)))[0], archive);
  assert.equal((await request({ firstShipDate: "2027-01-15", expected: plan.confirmation })).status, 200);
  const { runSmartsheetPilot } = await import("../lib/server/smartsheet-schedule-worker.ts");
  const columns = ["Order ID", "Original Order date", "Customer Name and Address", "Character", "Letter Number", "Ship Date", "Subscription", "Status", "Active?", "Email"]
    .map((title, index) => ({ id: index + 1, title }));
  const makeRow = (values) => ({ cells: values.map((value, index) => ({ columnId: index + 1, value })) });
  const saved = [
    makeRow(["09101", "", "Synthetic Recipient\n1 Example St", "Ringo", 1, "2027-01-15"]),
    makeRow(["9102", "", "Unrelated Recipient", "Harper", 1, "2027-01-01"]),
  ];
  const config = { SMARTSHEET_SYNC_ENABLED: "false", SMARTSHEET_API_TOKEN: "synthetic", SMARTSHEET_SCHEDULE_ID: "123" };
  const previous = Object.fromEntries(Object.keys(config).map((key) => [key, process.env[key]]));
  let writes = 0;
  let sheetName = "Everletter Mailing Schedule";
  Object.assign(process.env, config);
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /^https:\/\/api\.smartsheet\.com\/2\.0\/sheets\/123\b/);
    if (options.method === "POST") {
      writes += 1;
      const pending = JSON.parse(options.body);
      assert.equal(pending.length, 11);
      assert.ok(pending.every(({ cells }) => cells[0].value === "9101"));
      saved.push(...pending);
      return Response.json({});
    }
    return Response.json({ id: 123, name: sheetName, columns, rows: saved, totalRowCount: saved.length });
  };
  try {
    await assert.rejects(runSmartsheetPilot("9101", "2027-01-01", true), /approved standard mailing schedule/);
    const { POST: postPilot } = await import("../app/api/smartsheet-order/route.ts");
    assert.equal((await postPilot(new Request("http://localhost/api/smartsheet-order", {
      method: "POST", body: JSON.stringify({ action: "sync" }),
    }))).status, 403);
    sheetName = "Different Schedule";
    await assert.rejects(runSmartsheetPilot("09101", "2027-01-15", false, {}), /Unexpected Smartsheet schedule/);
    sheetName = "Everletter Mailing Schedule";
    const preview = await runSmartsheetPilot("09101", "2027-01-15", false, {});
    assert.equal(preview.existing, 1);
    assert.equal(preview.missing, 11);
    assert.deepEqual(preview.rows.map((row) => row.shipDate), plan.dates);
    await assert.rejects(runSmartsheetPilot("09101", "2027-01-15", true, {}), /Preview the current order/);
    assert.equal(writes, 0);
    assert.equal((await runSmartsheetPilot("9101", "2027-01-15", true, { confirmation: preview.confirmation })).missing, 11);
    assert.deepEqual(await runSmartsheetPilot("9101", "2027-01-15", true), { existing: 12, missing: 0 });
    assert.equal(writes, 1);
    assert.equal(saved.length, 13);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

for (const edition of ["New Ringo", "New Oliver"]) {
  test(`${edition} legacy renewal recovers frozen history once and syncs only the paid new letters`, { skip }, async () => {
    const isOliver = edition === "New Oliver";
    const sourceCharacter = isOliver ? "Oliver" : "Ringo";
    const statusFor = (index) => isOliver && index === 16 ? "Assembling" : index === 19 ? "To Prepare" : "Mailed";
    const { getDb } = await import("../db/index.ts");
    const { fulfillmentControls, fulfillmentExports, mailings, orders, squarespaceOrderReviews, subscribers, subscriptions } = await import("../db/schema/index.ts");
    const { reconcileLegacyRingo } = await import("../lib/server/legacy-ringo-renewal.ts");
    const { runSmartsheetPilot } = await import("../lib/server/smartsheet-schedule-worker.ts");
    const db = getDb();
    await truncateAllTables(db);
    const recipient = "Synthetic Recipient";
    const email = "synthetic@example.test";
    const address = { addressLine1: "1 Example St", city: "Denver", state: "CO", zip: "80202" };
    await db.insert(subscribers).values({ id: "legacy-customer", name: "Synthetic Buyer", email });
    await db.insert(subscriptions).values({ ...address, id: "legacy-sub", subscriberId: "legacy-customer",
      recipientName: recipient, character: isOliver ? edition : sourceCharacter, termType: "Month-to-month", status: "Active", totalLettersExpected: 18 });
    await db.insert(orders).values({ id: "ORD-9200", externalOrderNumber: "9200", subscriptionId: "legacy-sub" });
    const dates = Array.from({ length: 20 }, (_, i) => i === 19 ? "2027-01-01" : i === 18 ? "2026-12-15" :
      new Date(Date.UTC(2026, 2 + Math.floor(i / 2), i % 2 ? 15 : 1)).toISOString().slice(0, 10));
    await db.insert(mailings).values(dates.slice(0, 18).map((scheduledDate, i) => ({
      ...address, id: `ORD-9200::Ringo::${i + 1}`, appMailingId: `historic-${i + 1}`, subscriptionId: "legacy-sub",
      recipientName: recipient, letterNumber: i + 1, scheduledDate, status: statusFor(i), active: true,
    })));
    await db.insert(squarespaceOrderReviews).values({ orderNumber: "9201", squarespaceOrderId: "legacy-renewal", snapshot: {
      id: "legacy-renewal", orderNumber: "9201", createdOn: "2027-01-01T12:00:00Z", customerName: "Synthetic Buyer",
      customerEmail: email, recipientName: recipient, shippingAddress: "1 Example St, Denver, CO 80202",
      addressLine1: address.addressLine1, city: address.city, addressState: address.state, postalCode: address.zip,
      products: [sourceCharacter + " Monthly Subscription"], details: [], paymentState: "PAID", character: sourceCharacter,
      plan: "Month-to-month", giftMessage: "Synthetic gift note", existing: false, warnings: [],
    } });
    const [archive] = await db.insert(fulfillmentExports).values({ batchDate: "2027-01-01", batchName: "Synthetic frozen packet",
      exportKind: "Main", designGroup: "Ringo_A7", rowCount: 1, snapshot: [{ letter: 20 }] }).returning();
    let sheet = dates.map((shipDate, i) => ({ "Order ID": 9200, "Letter Number": i + 1, "Ship Date": shipDate,
      "Customer Name and Address": recipient + "\n1 Example St, Denver, CO 80202", Character: edition,
      "Active?": true, Email: email, Status: statusFor(i) }));
    const readSheet = async () => sheet;
    const correction = { customerConfirmed: true, street: "2 Example St", city: "Denver", state: "CO", zip: "80202" };
    const input = { orderNumber: "09201", firstDate: "2027-01-15", ...(isOliver ? { addressCorrection: correction } : {}) };
    const oldFetch = globalThis.fetch;
    const config = { SMARTSHEET_SYNC_ENABLED: "false", SMARTSHEET_API_TOKEN: "synthetic", SMARTSHEET_SCHEDULE_ID: "123" };
    const old = Object.fromEntries(Object.keys(config).map((key) => [key, process.env[key]]));
    Object.assign(process.env, config);
    try {
      await db.insert(subscriptions).values({ ...address, id: "parallel-sub", subscriberId: "legacy-customer",
        recipientName: recipient, character: isOliver ? "Oliver" : edition, termType: "Month-to-month", status: "Active", totalLettersExpected: 18 });
      await db.insert(orders).values({ id: "ORD-9299", externalOrderNumber: "9299", subscriptionId: "parallel-sub", amount: "20.00" });
      await db.insert(mailings).values({ ...address, id: "ORD-9299::New Ringo::18", appMailingId: "parallel-18",
        subscriptionId: "parallel-sub", recipientName: recipient, letterNumber: 18, scheduledDate: dates[17], status: "Mailed", active: true });
      await assert.rejects(reconcileLegacyRingo(input, email, async () => assert.fail("Ambiguous subscription must never read Smartsheet")),
        /one active matching CRM subscription/);
      const { POST: importReview } = await import("../app/api/squarespace-reviews/import/route.ts");
      const [review] = await db.select().from(squarespaceOrderReviews);
      const generic = await importReview(new Request("http://localhost/api/squarespace-reviews/import", { method: "POST", body: JSON.stringify({
        reviewId: review.id, preview: true, firstShipDate: input.firstDate,
        input: { email, customerName: "Synthetic Buyer", recipientName: recipient, addressLine1: address.addressLine1,
          addressLine2: "", city: address.city, addressState: address.state, postalCode: address.zip,
          character: sourceCharacter, plan: "Month-to-month" },
      }) }));
      assert.equal(generic.status, 409);
      assert.match((await generic.json()).error, /duplicate matching subscriptions/);
      assert.deepEqual((await db.select({ id: subscriptions.id }).from(subscriptions)).map(({ id }) => id).sort(), ["legacy-sub", "parallel-sub"]);
      assert.equal((await db.select().from(orders)).length, 2);
      assert.equal((await db.select().from(mailings)).length, 19);
      assert.equal((await db.select().from(squarespaceOrderReviews))[0].status, "Pending");
      await db.delete(mailings).where(eq(mailings.subscriptionId, "parallel-sub"));
      await db.delete(orders).where(eq(orders.subscriptionId, "parallel-sub"));
      await db.delete(subscriptions).where(eq(subscriptions.id, "parallel-sub"));

      if (isOliver) {
        const stale = await importReview(new Request("http://localhost/api/squarespace-reviews/import", { method: "POST", body: JSON.stringify({
          reviewId: review.id, preview: true, firstShipDate: input.firstDate,
          input: { email, customerName: "Synthetic Buyer", recipientName: recipient, addressLine1: correction.street,
            addressLine2: "", city: address.city, addressState: address.state, postalCode: address.zip,
            character: sourceCharacter, plan: "Month-to-month" },
        }) }));
        assert.equal(stale.status, 409);
        assert.match((await stale.json()).error, /missing New Oliver mailing history/);
        await assert.rejects(reconcileLegacyRingo({ ...input, addressCorrection: undefined }, email, readSheet), /address correction/);
        await assert.rejects(reconcileLegacyRingo({ ...input, addressCorrection: { ...correction, street: address.addressLine1 } }, email, readSheet), /distinct customer-confirmed address/);
      }
      const preview = await reconcileLegacyRingo(input, email, readSheet);
      assert.deepEqual(preview.proposed, [{ letter: 21, date: "2027-01-15" }, { letter: 22, date: "2027-02-01" }]);
      assert.equal(preview.requiresFrozenPacketVerification, true);
      const approved = { ...input, confirmation: preview.confirmation, frozenPacketVerified: true };
      await assert.rejects(reconcileLegacyRingo({ ...approved, frozenPacketVerified: false }, email, readSheet), /verify the frozen packet/);
      await assert.rejects(reconcileLegacyRingo({ ...approved, firstDate: "2027-02-01" }, email, readSheet), /Preview again/);
      sheet[19].Character = "Different Ringo Edition";
      await assert.rejects(reconcileLegacyRingo(approved, email, readSheet), /edition mismatch/);
      sheet[19].Character = edition;
      assert.equal((await db.select().from(mailings)).length, 18);
      const attempts = await Promise.allSettled([reconcileLegacyRingo(approved, email, readSheet), reconcileLegacyRingo(approved, email, readSheet)]);
      assert.equal(attempts.filter((entry) => entry.status === "fulfilled").length, 1);
      assert.equal((await db.select().from(subscriptions)).length, 1);
      const updated = (await db.select().from(mailings)).filter((row) => row.letterNumber > 18).sort((a, b) => a.letterNumber - b.letterNumber);
      assert.deepEqual(updated.map(({ letterNumber, status }) => [letterNumber, status]), [[19, "Mailed"], [20, "To Prepare"], [21, "To Prepare"], [22, "To Prepare"]]);
      if (isOliver) {
        assert.deepEqual(updated.map((row) => row.addressLine1), ["1 Example St", "1 Example St", "2 Example St", "2 Example St"]);
        assert.ok(updated.every((row) => !row.notes.includes("Synthetic gift note")));
        const retained = (await db.select().from(mailings)).find((row) => row.letterNumber === 17);
        assert.equal(retained.status, "Assembling");
        assert.equal(retained.addressLine1, "1 Example St");
      }
      const frozen = (await db.select().from(fulfillmentControls)).find((row) => row.mailingId === updated[1].id);
      assert.equal(frozen.excludeFromPrinter, true);
      assert.equal(frozen.mailingEligible, false);
      assert.deepEqual((await db.select().from(fulfillmentExports))[0], archive);

      const names = ["Order ID", "Original Order date", "Customer Name and Address", "Character", "Letter Number", "Ship Date", "Subscription", "Status", "Active?", "Email", "Notes"];
      const columns = names.map((title, index) => ({ title, id: index + 1 }));
      let writes = 0;
      globalThis.fetch = async (_url, options) => {
        if (options.method === "POST") {
          writes++;
          const rows = JSON.parse(options.body).map(({ cells }) => Object.fromEntries(cells.map(({ columnId, value }) => [names[columnId - 1], value])));
          assert.deepEqual(rows.map((row) => [row["Order ID"], row.Character, row["Letter Number"]]), [["9201", edition, 21], ["9201", edition, 22]]);
          assert.deepEqual(rows.map((row) => row.Notes), [isOliver ? undefined : "Synthetic gift note", undefined]);
          sheet = [...sheet, ...rows];
        }
        return Response.json({ id: 123, name: "Everletter Mailing Schedule", columns, totalRowCount: sheet.length,
          rows: sheet.map((row) => ({ cells: columns.map(({ id, title }) => ({ columnId: id, value: row[title] })) })) });
      };
      const sync = await runSmartsheetPilot("9201", "2027-01-15", false, {});
      assert.equal(sync.missing, 2);
      await runSmartsheetPilot("9201", "2027-01-15", true, { confirmation: sync.confirmation });
      const replay = await runSmartsheetPilot("9201", "2027-01-15", false, {});
      assert.equal(replay.existing, 2);
      await runSmartsheetPilot("9201", "2027-01-15", true, { confirmation: replay.confirmation });
      assert.equal(writes, 1);
    } finally {
      globalThis.fetch = oldFetch;
      for (const [key, value] of Object.entries(old)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });
}
