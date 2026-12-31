import assert from "node:assert/strict";
import test from "node:test";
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
