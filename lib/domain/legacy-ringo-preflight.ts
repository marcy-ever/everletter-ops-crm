import { batchDatesForOrder, upcomingBatchDates } from "./batch-dates";

type HistoricalLetter = { letter: number; date: string; status: string };
type Evidence = {
  order: string;
  baseOrder: string;
  paid: boolean;
  orderDate: string;
  firstDate: string;
  recipient: string;
  email: string;
  address: string;
  crm: HistoricalLetter[];
  sheet: Record<string, unknown>[];
  edition?: "New Ringo" | "New Oliver";
  correctedAddress?: string;
};

function orderNumber(value: unknown) {
  return String(value ?? "").trim().replace(/^0+(?=\d)/, "").replace(/\.0+$/, "");
}

export function comparableMailingText(value: unknown) {
  return String(value ?? "").trim().toLowerCase().replace(/[,\s]+/g, " ")
    .replace(/ (?:usa|united states)$/, "");
}

export function previewLegacyRingo(evidence: Evidence) {
  if (!evidence.paid) throw new Error("The renewal must be paid and active.");
  if (evidence.sheet.some((row) => orderNumber(row["Order ID"]) === orderNumber(evidence.order))) {
    throw new Error("The renewal already has Smartsheet rows. Reconcile before retrying.");
  }
  const edition = evidence.edition ?? "New Ringo";
  const isOliver = edition === "New Oliver";
  const corrected = comparableMailingText(evidence.correctedAddress);
  if (isOliver && (!corrected || corrected === comparableMailingText(evidence.address))) {
    throw new Error("A distinct customer-confirmed address is required.");
  }
  const identity = comparableMailingText(evidence.recipient + " " + evidence.address);
  const matchingAddresses = isOliver ? [identity, comparableMailingText(evidence.recipient + " " + corrected)] : [identity];
  const base = orderNumber(evidence.baseOrder);
  if (evidence.sheet.some((row) => orderNumber(row["Order ID"]) !== base &&
      (isOliver ? ["oliver", "new oliver", "old oliver"] : ["ringo", "new ringo"]).includes(comparableMailingText(row.Character)) &&
      matchingAddresses.includes(comparableMailingText(row["Customer Name and Address"])))) {
    throw new Error("Another Smartsheet order already contains mailings for this recipient.");
  }
  const history = evidence.sheet.filter((row) => orderNumber(row["Order ID"]) === base)
    .map((row) => {
      if (comparableMailingText(row.Character) !== comparableMailingText(edition)) throw new Error("Historical edition mismatch.");
      if (comparableMailingText(row["Customer Name and Address"]) !== identity ||
          comparableMailingText(row.Email) !== comparableMailingText(evidence.email)) {
        throw new Error("Historical recipient, address, or purchaser mismatch.");
      }
      if (row["Active?"] !== true || !["Mailed", "To Prepare", ...(isOliver ? ["Assembling"] : [])].includes(String(row.Status))) {
        throw new Error("Historical mailing status requires review.");
      }
      return { letter: Number(row["Letter Number"]), date: String(row["Ship Date"]), status: String(row.Status) };
    }).sort((a, b) => a.letter - b.letter);
  if (!history.length || history.some((row, index) => row.letter !== index + 1 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || (index > 0 && row.date <= history[index - 1].date))) {
    throw new Error("Historical letters must be unique, contiguous, and dated.");
  }
  if (!evidence.crm.length || new Set(evidence.crm.map((row) => row.letter)).size !== evidence.crm.length ||
      evidence.crm.some((row) => history[row.letter - 1]?.date !== row.date || history[row.letter - 1]?.status !== row.status)) {
    throw new Error("CRM history conflicts with Smartsheet.");
  }
  const saved = new Set(evidence.crm.map((row) => row.letter));
  const historicalGaps = history.filter((row) => !saved.has(row.letter));
  if (isOliver && (historicalGaps.length !== 2 || historicalGaps[0].letter !== history.length - 1 ||
      historicalGaps[0].status !== "Mailed" || historicalGaps[1].date !== "2027-01-01" || historicalGaps[1].status !== "To Prepare")) {
    throw new Error("Expected one missing mailed letter and the frozen January 1 letter at the end of history.");
  }
  const firstAvailable = batchDatesForOrder(evidence.orderDate, 1)[0];
  if (evidence.firstDate === "2027-01-01" || evidence.firstDate < firstAvailable ||
      evidence.firstDate <= history[history.length - 1].date ||
      !upcomingBatchDates(evidence.firstDate).includes(evidence.firstDate)) {
    throw new Error("Choose an open mailing date after the historical schedule and cutoff.");
  }
  return {
    edition,
    historicalGaps,
    proposed: upcomingBatchDates(evidence.firstDate).slice(0, 2).map((date, index) => ({
      letter: history.length + index + 1, date,
    })),
  };
}
