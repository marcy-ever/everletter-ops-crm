import assert from "node:assert/strict";
import test from "node:test";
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
