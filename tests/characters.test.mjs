import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCharacter, driveCharacterKey, letterNumberKey, envelopeStockForCharacter } from "../lib/domain/characters.ts";
import { birthdayPostcardMailDate, normalizeBirthdayDate } from "../lib/domain/squarespace-preview.ts";

// New coverage from step 3b's extraction (lib/domain/characters.ts didn't
// exist before this) - not a re-assertion of what the render snapshots
// already cover. envelopeStockForCharacter added in step 3c, when it
// moved here from app/crm/legacy-app.js.

test("normalizeCharacter recognizes a known character embedded in longer spreadsheet text", () => {
  assert.equal(normalizeCharacter("Marley"), "Marley");
  assert.equal(normalizeCharacter("RINGO kid"), "Ringo");
  assert.equal(normalizeCharacter("Kids Birthday Postcard"), "Birthday Postcard");
  assert.equal(normalizeCharacter("Gazette subscription"), "Gazette");
  assert.equal(normalizeCharacter("North Pole annual special"), "North Pole");
  assert.equal(normalizeCharacter("New Oliver"), "New Oliver");
  assert.equal(normalizeCharacter("Old Oliver"), "Old Oliver");
  assert.equal(normalizeCharacter("The Teacup Series"), "Teacup Series");
  assert.equal(normalizeCharacter("Mother's Day"), "Teacup Series");
});

test("normalizeCharacter treats 'old marley' as a distinct character identity, not a substring match on 'marley'", () => {
  assert.equal(normalizeCharacter("old marley"), "Old Marley");
  assert.equal(normalizeCharacter("Old Marley - returning"), "Old Marley");
});

test("normalizeCharacter falls back to 'Needs Review' for blank input, and to the raw trimmed string for an unrecognized character", () => {
  assert.equal(normalizeCharacter(""), "Needs Review");
  assert.equal(normalizeCharacter(null), "Needs Review");
  assert.equal(normalizeCharacter(undefined), "Needs Review");
  assert.equal(normalizeCharacter("   "), "Needs Review");
  assert.equal(normalizeCharacter("Mystery Character"), "Mystery Character");
});

test("driveCharacterKey strips a leading new/old qualifier and lowercases, so New Marley/Old Marley/Marley share one Drive-config key", () => {
  assert.equal(driveCharacterKey("Marley"), "marley");
  assert.equal(driveCharacterKey("New Marley"), "marley");
  assert.equal(driveCharacterKey("Old Marley"), "marley");
  assert.equal(driveCharacterKey("  Ringo  "), "ringo");
});

test("driveCharacterKey returns an empty string for blank/missing input", () => {
  assert.equal(driveCharacterKey(""), "");
  assert.equal(driveCharacterKey(null), "");
  assert.equal(driveCharacterKey(undefined), "");
});

test("letterNumberKey stringifies a real number", () => {
  assert.equal(letterNumberKey("3"), "3");
  assert.equal(letterNumberKey(7), "7");
});

test("letterNumberKey treats '' and null as the number 0, not as missing - a real JS Number() coercion quirk worth locking, not assuming", () => {
  // Number("") === 0 and Number(null) === 0 in JS, and both are finite, so
  // letterNumberKey("") and letterNumberKey(null) both return "0" - not ""
  // the way you might expect "blank input" to behave. undefined and
  // non-numeric text genuinely aren't finite numbers, so those do return "".
  assert.equal(letterNumberKey(""), "0");
  assert.equal(letterNumberKey(null), "0");
});

test("letterNumberKey returns an empty string for undefined or non-numeric text", () => {
  assert.equal(letterNumberKey(undefined), "");
  assert.equal(letterNumberKey("abc"), "");
});

test("envelopeStockForCharacter gives each kid character its own colored envelope", () => {
  assert.equal(envelopeStockForCharacter("Marley"), "Marley color envelope");
  assert.equal(envelopeStockForCharacter("Ringo"), "Ringo color envelope");
  assert.equal(envelopeStockForCharacter("Oliver"), "Oliver color envelope");
  assert.equal(envelopeStockForCharacter("Harper"), "Harper color envelope");
  assert.equal(envelopeStockForCharacter("Legends"), "Legends color envelope");
});

test("envelopeStockForCharacter falls back to the shared adult standard stock for every non-kid character", () => {
  assert.equal(envelopeStockForCharacter("Penelope"), "Adult standard envelope");
  assert.equal(envelopeStockForCharacter("Seraphine"), "Adult standard envelope");
  assert.equal(envelopeStockForCharacter("Marigold"), "Adult standard envelope");
  assert.equal(envelopeStockForCharacter(""), "Adult standard envelope");
});

test("envelopeStockForCharacter groups Old Marley with Marley (via driveCharacterKey's new/old stripping), not as its own stock", () => {
  assert.equal(envelopeStockForCharacter("Old Marley"), "Marley color envelope");
});

test("birthday postcards are identified as having no envelope", () => {
  assert.equal(envelopeStockForCharacter("Birthday Postcard"), "Birthday postcard — no envelope");
});

test("Gazette uses its own A9 stock", () => {
  assert.equal(envelopeStockForCharacter("Gazette"), "Gazette A9 envelope");
  assert.equal(envelopeStockForCharacter("North Pole"), "North Pole A9 envelope");
});

test("birthday postcards are scheduled exactly seven calendar days before the birthday", () => {
  assert.equal(normalizeBirthdayDate("10/31/2027"), "2027-10-31");
  assert.equal(birthdayPostcardMailDate("2026-12-29"), "2026-12-22");
  assert.equal(birthdayPostcardMailDate("2027-08-04"), "2027-07-28");
  assert.equal(birthdayPostcardMailDate("2027-01-05"), "2026-12-29");
});

test("monthly Oliver checkout can continue New Oliver without matching Old Oliver", async () => {
  const { renewalCharacterKeys } = await import("../lib/domain/characters.ts");
  assert.deepEqual(renewalCharacterKeys("Oliver", "Month-to-month"), ["oliver", "new oliver"]);
  assert.deepEqual(renewalCharacterKeys("Oliver", "6-month"), ["oliver"]);
  assert.deepEqual(renewalCharacterKeys("Old Oliver", "Month-to-month"), ["old oliver"]);
  assert.deepEqual(renewalCharacterKeys("Ringo", "Month-to-month"), ["ringo", "new ringo"]);
  assert.deepEqual(renewalCharacterKeys("Ringo", "6-month"), ["ringo"]);
});

test("postcard scheduling uses the next birthday and preserves explicit mail dates", async () => {
  const { withPostcardSchedule } = await import("../lib/domain/squarespace-preview.ts");
  const historical = { character: "Birthday Postcard", birthdayDate: "2/14/2022", createdOn: "2026-12-11", details: ["Character: Oliver"], warnings: ["Birthday postcard mail date has already passed"] };
  const repaired = withPostcardSchedule(historical, "2026-12-13");
  assert.equal(repaired.birthdayDate, "2022-02-14");
  assert.equal(repaired.postcardMailDate, "2027-02-07");
  assert.deepEqual(repaired.warnings, []);
  assert.equal(birthdayPostcardMailDate("2020-01-05", "2026-12-13"), "2026-12-29");
  const explicit = withPostcardSchedule({ ...historical, postcardMailDate: "2027-02-09" }, "2027-02-10");
  assert.equal(explicit.postcardMailDate, "2027-02-09");
  assert.deepEqual(explicit.warnings, ["Birthday postcard mail date has already passed"]);
});

test("postcard sender choices match checkout and ambiguous or legacy missing senders stay unknown", async () => {
  const { POSTCARD_SENDERS, postcardSenderFromDetails, postcardSenderFromNotes } = await import("../lib/domain/squarespace-preview.ts");
  assert.deepEqual(POSTCARD_SENDERS, ["Oliver", "Ringo", "Harper", "Marley"]);
  for (const sender of POSTCARD_SENDERS) {
    assert.equal(postcardSenderFromDetails(["Character: " + sender]), sender);
  }
  assert.equal(postcardSenderFromDetails(["Character: Oliver", "Postcard from: Marley"]), "");
  assert.equal(postcardSenderFromDetails(["Character: Legends"]), "");
  assert.equal(postcardSenderFromNotes("BIRTHDAY: 2022-02-14"), "");
  assert.equal(postcardSenderFromNotes("BIRTHDAY: 2022-02-14; POSTCARD FROM: Oliver"), "Oliver");
});
