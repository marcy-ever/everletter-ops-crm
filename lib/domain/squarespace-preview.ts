export interface SquarespacePreviewOrder {
  id: string; orderNumber: string; createdOn: string; customerName: string; customerEmail: string;
  shippingAddress: string; products: string[]; details: string[]; paymentState: string;
  addressLine1?: string; addressLine2?: string; city?: string; addressState?: string; postalCode?: string;
  billingAddress?: string; billingAddressLine1?: string; billingAddressLine2?: string;
  billingCity?: string; billingState?: string; billingPostalCode?: string; billingCountry?: string;
  fulfillmentStatus?: string; testMode?: boolean;
  giftMessage?: string;
  birthdayDate?: string;
  postcardMailDate?: string;
  postcardSender?: string;
  childFirstName?: string;
  preferredWoodlandCharacter?: string;
  northPolePersonalization?: string;
  recipientName: string; character: string; plan: string;
  existing: boolean; staged?: boolean; reviewStatus?: "Pending" | "Imported" | "Ignored"; warnings: string[];
  subscriberId?: string;
  renewalProgress?: { lastScheduledLetter: number; lastMailedLetter: number | null };
  renewalNeedsMatch?: boolean;
}

export interface SquarespaceImportInput {
  email: string; customerName: string; recipientName: string;
  addressLine1: string; addressLine2: string; city: string; addressState: string; postalCode: string;
  character: string; plan: string;
  giftMessage?: string;
  birthdayDate?: string;
  postcardMailDate?: string;
  postcardSender?: string;
  childFirstName?: string;
  preferredWoodlandCharacter?: string;
  northPolePersonalization?: string;
}

export function normalizeBirthdayDate(value: unknown): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const us = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const candidate = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : us ? `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}` : "";
  if (!candidate) return "";
  const date = new Date(`${candidate}T00:00:00Z`);
  return Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== candidate ? "" : candidate;
}

export function birthdayPostcardMailDate(birthdayDate: unknown, referenceDate?: string): string {
  const normalized = normalizeBirthdayDate(birthdayDate);
  if (!normalized) return "";
  const reference = normalizeBirthdayDate(referenceDate);
  let occurrence = normalized;
  if (reference && normalized < reference) {
    const monthDay = normalized.slice(5);
    for (let year = Number(reference.slice(0, 4)); year <= 9999; year += 1) {
      occurrence = normalizeBirthdayDate(String(year).padStart(4, "0") + "-" + monthDay);
      if (occurrence && occurrence >= reference) break;
    }
    if (!occurrence || occurrence < reference) return "";
  }
  const date = new Date(occurrence + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - 7);
  return date.toISOString().slice(0, 10);
}

export const POSTCARD_SENDERS = ["Oliver", "Ringo", "Harper", "Marley"] as const;

export function normalizePostcardSender(value: unknown): string {
  const name = String(value || "").trim().toLowerCase();
  return POSTCARD_SENDERS.find((sender) => sender.toLowerCase() === name) || "";
}

export function postcardSenderFromDetails(details: string[]): string {
  const choices = details.flatMap((detail) => {
    const option = detail.match(/^(?:character|(?:choose|select|preferred|postcard|which) (?:a |your |woodland )?character(?:\?)?|postcard from|sender):\s*(.+)$/i);
    return option ? [normalizePostcardSender(option[1])] : [];
  });
  const unique = [...new Set(choices)];
  return unique.length === 1 ? unique[0] : "";
}

export function postcardSenderFromNotes(notes: string | undefined): string {
  return normalizePostcardSender(notes?.match(/(?:^|;\s*)POSTCARD FROM:\s*([^;]+)/i)?.[1]);
}

export function withPostcardSchedule(order: SquarespacePreviewOrder, today: string): SquarespacePreviewOrder {
  if (order.character !== "Birthday Postcard") return order;
  const birthdayDate = normalizeBirthdayDate(order.birthdayDate);
  const postcardMailDate = normalizeBirthdayDate(order.postcardMailDate) || birthdayPostcardMailDate(birthdayDate, order.createdOn.slice(0, 10));
  const postcardSender = normalizePostcardSender(order.postcardSender) || postcardSenderFromDetails(order.details ?? []);
  const warnings = order.warnings.filter((warning) => warning !== "Birthday postcard mail date has already passed" && warning !== "Postcard sender needs review");
  if (!postcardSender) warnings.push("Postcard sender needs review");
  if (postcardMailDate && postcardMailDate < today) warnings.push("Birthday postcard mail date has already passed");
  return { ...order, birthdayDate, postcardMailDate, postcardSender, warnings };
}

export interface SquarespacePreviewState {
  loading: boolean; failed: boolean; message: string; orders: SquarespacePreviewOrder[]; hasMore: boolean;
  lastCheckedAt?: string; pendingReviewCount?: number;
}

export interface SquarespaceOrderReviewState {
  loading: boolean; failed: boolean; message: string;
  reviews: Array<{ id: number; order: SquarespacePreviewOrder; createdAt: string }>;
}

export function giftMessageForOrder(order: Pick<SquarespacePreviewOrder, "giftMessage" | "details">): string {
  if (order.giftMessage?.trim()) return order.giftMessage.trim();
  const detail = order.details.find((item) => /^gift message|^special instructions?/i.test(item.trim()));
  return detail?.replace(/^[^:]*:\s*/, "").trim() || "";
}

function detailValue(details: string[], label: RegExp): string {
  const detail = details.find((item) => label.test(item.slice(0, Math.max(0, item.indexOf(":")))));
  return detail?.replace(/^[^:]*:\s*/, "").trim() || "";
}

export function withCheckoutMailingAddress(order: SquarespacePreviewOrder): SquarespacePreviewOrder {
  if (order.addressLine1?.trim() || order.shippingAddress.trim()) return order;
  const address = detailValue(order.details, /^where should the letters be mailed\?$/i);
  if (!address) return order;

  // Split from the end so apartment and suite details stay with the street.
  const domesticAddress = address.replace(/(?:,\s*|\s+)(?:U\.?S\.?(?:A\.?)?|United (?:States(?: of America)?|Staes))$/i, "");
  const match = domesticAddress.match(/^(.+?),\s*([^,]+),\s*([A-Za-z ]+?)\s+(\d{5}(?:-\d{4})?)$/);
  if (!match || !/\d/.test(match[1])) return order;
  const [, street, city, state, zip] = match;
  return {
    ...order,
    shippingAddress: domesticAddress,
    addressLine1: street.trim(),
    city: city.trim(),
    addressState: state.trim(),
    postalCode: zip,
    warnings: order.warnings.filter((warning) => warning !== "Missing mailing address"),
  };
}

export function normalizeNorthPolePreviewOrder(order: SquarespacePreviewOrder): SquarespacePreviewOrder {
  if (!/personalized christmas letter from the north pole/i.test(order.products.join(" "))) return order;
  const childFirstName = order.childFirstName?.trim() || detailValue(order.details, /child(?:'|’)?s first name|child first name/i);
  const preferredWoodlandCharacter = order.preferredWoodlandCharacter?.trim() || detailValue(order.details, /preferred woodland character/i);
  const northPolePersonalization = order.northPolePersonalization?.trim() || detailValue(order.details, /tell us something wonderful/i);
  const warnings = order.warnings.filter((warning) => !/^(character|plan) needs review$/i.test(warning));
  if (!childFirstName && !warnings.includes("Child's first name needs review")) warnings.push("Child's first name needs review");
  if (!preferredWoodlandCharacter && !warnings.includes("Preferred woodland character needs review")) warnings.push("Preferred woodland character needs review");
  return { ...order, character: "North Pole", plan: "One-time", childFirstName, preferredWoodlandCharacter, northPolePersonalization, warnings };
}
