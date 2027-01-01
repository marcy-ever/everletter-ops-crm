/**
 * Character-identity rules: normalizing a raw spreadsheet character value
 * into one of the known Everletter characters, the two lowercase,
 * "new"/"old"-prefix-stripped keys used to look characters up in
 * character-keyed config (Drive folder URLs, letter numbering), and which
 * envelope stock a character prints on. Pure - no DOM, no state, no clock
 * - so it ships in both the client bundle (app/crm/legacy-app.js) and
 * server code.
 */

import { titleCase } from "./format";

export const EVERLETTER_CHARACTERS = ["Marley", "Old Marley", "Gazette", "North Pole", "Ringo", "Oliver", "New Oliver", "Old Oliver", "Harper", "Penelope", "Marigold", "Seraphine", "Legends", "Teacup Series", "Birthday Postcard"] as const;

// Recognizes loose spreadsheet phrasing (character names embedded in longer
// strings, e.g. "Marley - Kid") rather than requiring an exact match - real
// spreadsheet data isn't consistent about this. "old marley" is checked
// before the generic character-name scan since it's a distinct character
// identity, not a substring match on "marley".
export function normalizeCharacter(value: unknown): string {
  const raw = String(value || "").trim();
  if (!raw) return "Needs Review";
  const lower = raw.toLowerCase();
  if (lower.includes("birthday") && lower.includes("postcard")) return "Birthday Postcard";
  if (lower.includes("north pole")) return "North Pole";
  if (lower.includes("teacup") || lower.includes("mother's day") || lower.includes("mothers day")) return "Teacup Series";
  const known = ["gazette", "marley", "ringo", "oliver", "harper", "penelope", "marigold", "seraphine", "legends"];
  if (lower.includes("old marley")) return "Old Marley";
  if (lower.includes("new oliver")) return "New Oliver";
  if (lower.includes("old oliver")) return "Old Oliver";
  const found = known.find((name) => lower.includes(name));
  if (found) return found.charAt(0).toUpperCase() + found.slice(1);
  return raw;
}

// The key used to look a character up in character-keyed config (Drive
// folder URLs, envelope stock). Strips a leading "new "/"old " qualifier so
// e.g. "Old Marley" and "Marley" share the same Drive folders, and
// lowercases so lookups aren't case-sensitive.
export function driveCharacterKey(character: unknown): string {
  return String(character || "")
    .trim()
    .replace(/^(new|old)\s+/i, "")
    .toLowerCase();
}

// The key used to look a letter number up in character-keyed, per-letter
// config (e.g. driveConfig.letterFolders). Empty string for anything that
// doesn't parse as a real number, rather than a stringified "NaN".
export function letterNumberKey(value: unknown): string {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? String(parsed) : "";
}

// Which physical envelope stock a character prints on - each "kid"
// character gets its own colored envelope; everyone else prints on the
// shared adult standard stock.
export function envelopeStockForCharacter(character: unknown): string {
  const key = driveCharacterKey(character);
  if (key === "birthday postcard") return "Birthday postcard — no envelope";
  if (key === "gazette") return "Gazette A9 envelope";
  if (key === "north pole") return "North Pole A9 envelope";
  const kidCharacters = new Set(["harper", "legends", "marley", "oliver", "ringo"]);
  if (kidCharacters.has(key)) return `${titleCase(key)} color envelope`;
  return "Adult standard envelope";
}

export function renewalCharacterKeys(character: string, plan: string): string[] {
  const key = character.trim().toLowerCase();
  if (plan === "Month-to-month" && key === "oliver") return [key, "new oliver"];
  if (plan === "Month-to-month" && key === "ringo") return [key, "new ringo"];
  return [key];
}
