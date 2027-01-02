import assert from "node:assert/strict";
import test from "node:test";
import { previewLegacyRingo } from "../lib/domain/legacy-ringo-preflight.ts";
import { matchesCrmOrigin } from "../lib/server/crm-origin.ts";
import { syncScheduleRows } from "../lib/domain/smartsheet-schedule.ts";

const expected = [1, 2, 3].map((letter) => ({
  order: "01234", orderDate: "2026-12-28", recipient: "Sample Recipient",
  address: "10 Example Street", character: "Ringo", letter,
  shipDate: ["2027-01-15", "2027-02-01", "2027-02-15"][letter - 1],
  plan: "6-month", email: "buyer@example.test",
}));

function stored(row) {
  return { "Order ID": 1234, "Letter Number": row.letter, "Customer Name and Address": row.recipient + "\n" + row.address,
    Character: row.character, "Ship Date": row.shipDate };
}

test("reconciles a manual row and resumes after a partial write with a lost response", async () => {
  const rows = [stored(expected[0])];
  const attempts = [];
  const read = async () => rows.slice();
  await assert.rejects(syncScheduleRows(expected, read, async (missing) => {
    attempts.push(missing.map((row) => row.letter));
    rows.push(stored(missing[0]));
    throw new Error("Response lost");
  }), /Response lost/);
  await syncScheduleRows(expected, read, async (missing) => {
    attempts.push(missing.map((row) => row.letter));
    rows.push(...missing.map(stored));
  });
  await syncScheduleRows(expected, read, async () => assert.fail("Replay must never write"));
  assert.deepEqual(attempts, [[2, 3], [3]]);
  assert.equal(rows.length, 3);
});

test("blocks duplicate or conflicting sheet rows before appending", async () => {
  for (const rows of [
    [stored(expected[0]), stored(expected[0])],
    [{ ...stored(expected[0]), Character: "Harper" }],
  ]) {
    await assert.rejects(syncScheduleRows(expected, async () => rows, async () => assert.fail("Conflict must never write")), /conflicts/);
  }
});

test("accepts only the configured CRM browser origin behind the reverse proxy", () => {
  const publicCrm = "https://crm.theeverletter.com";
  const request = new Request("http://localhost:3000/api/smartsheet-order", {
    method: "POST", headers: { origin: publicCrm, "x-forwarded-host": "other.example.test" },
  });
  assert.notEqual(new URL(request.url).origin, request.headers.get("origin"));
  assert.ok(matchesCrmOrigin(request.headers.get("origin"), publicCrm));
  for (const origin of [null, "null", "http://localhost:3000", "http://crm.theeverletter.com",
    "https://crm.theeverletter.com:444", "https://crm.theeverletter.com.other.example.test",
    "https://other.example.test", publicCrm + ", https://other.example.test"]) {
    assert.equal(matchesCrmOrigin(origin, publicCrm), false);
  }
  assert.equal(matchesCrmOrigin(publicCrm, ""), false);
  assert.equal(matchesCrmOrigin(publicCrm, "invalid"), false);
});

function legacyFixture() {
  const dates = Array.from({ length: 20 }, (_, index) => {
    if (index === 19) return "2027-01-01";
    const date = new Date(Date.UTC(2026, 2 + Math.floor(index / 2), index % 2 ? 15 : 1));
    if (index === 18) return "2026-12-15";
    return date.toISOString().slice(0, 10);
  });
  const history = dates.map((date, index) => ({ letter: index + 1, date, status: index === 19 ? "To Prepare" : "Mailed" }));
  return {
    order: "09110", baseOrder: "9109", paid: true, orderDate: "2027-01-01", firstDate: "2027-01-15",
    recipient: "Sample Recipient", address: "10 Example Street Denver CO 80202", email: "buyer@example.test",
    crm: history.slice(0, 18),
    sheet: history.map(({ letter, date, status }) => ({
      "Order ID": 9109, "Letter Number": letter, "Ship Date": date, Status: status,
      "Customer Name and Address": "Sample Recipient\n10 Example Street, Denver, CO 80202",
      Email: "buyer@example.test", Character: "New Ringo", "Active?": true,
    })),
  };
}

test("previews a legacy renewal across missing historical rows without changing the frozen packet", () => {
  const input = legacyFixture();
  const before = structuredClone(input);
  const result = previewLegacyRingo(input);
  assert.deepEqual(result, {
    edition: "New Ringo",
    historicalGaps: [
      { letter: 19, date: "2026-12-15", status: "Mailed" },
      { letter: 20, date: "2027-01-01", status: "To Prepare" },
    ],
    proposed: [{ letter: 21, date: "2027-01-15" }, { letter: 22, date: "2027-02-01" }],
  });
  assert.deepEqual(previewLegacyRingo(input), result);
  assert.deepEqual(input, before);
});

test("New Oliver continues after the frozen packet with a separately confirmed address", () => {
  const input = legacyFixture();
  input.edition = "New Oliver";
  input.sheet.forEach((row) => { row.Character = "New Oliver"; });
  input.sheet[16].Status = "Assembling";
  input.crm.find((row) => row.letter === 17).status = "Assembling";
  assert.throws(() => previewLegacyRingo(input), /confirmed address/);
  input.correctedAddress = input.address;
  assert.throws(() => previewLegacyRingo(input), /confirmed address/);
  input.correctedAddress = "22 Example Street Denver CO 80202";
  const before = structuredClone(input);
  const result = previewLegacyRingo(input);
  assert.equal(result.edition, "New Oliver");
  assert.deepEqual(result.proposed, [{ letter: 21, date: "2027-01-15" }, { letter: 22, date: "2027-02-01" }]);
  assert.deepEqual(result.historicalGaps.map(({ letter, status }) => [letter, status]), [[19, "Mailed"], [20, "To Prepare"]]);
  assert.deepEqual(input, before);
  input.sheet.push({ ...input.sheet[19], "Order ID": 9108, Character: "Oliver" });
  assert.throws(() => previewLegacyRingo(input), /Another Smartsheet order/);
});

test("fails closed on a duplicate, wrong edition, address, payment, or frozen date", () => {
  const cases = [
    [(x) => x.sheet.push({ "Order ID": "9110.0" }), /already has Smartsheet rows/],
    [(x) => x.sheet.push({ ...x.sheet[19] }), /unique, contiguous/],
    [(x) => x.sheet.push({ ...x.sheet[19], "Order ID": 9108 }), /Another Smartsheet order/],
    [(x) => x.sheet[19].Character = "Ringo", /edition mismatch/],
    [(x) => x.address = "11 Example Street Denver CO 80202", /address/],
    [(x) => x.paid = false, /must be paid/],
    [(x) => x.firstDate = "2027-01-01", /open mailing date/],
  ];
  for (const [change, error] of cases) {
    const input = legacyFixture();
    change(input);
    assert.throws(() => previewLegacyRingo(input), error);
  }
});
