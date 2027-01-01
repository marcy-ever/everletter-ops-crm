export type ScheduleRow = {
  order: string;
  orderDate: string;
  recipient: string;
  address: string;
  character: string;
  letter: number;
  shipDate: string;
  plan: string;
  email: string;
  giftNote?: string;
};

const columns = ["Order ID", "Original Order date", "Customer Name and Address", "Character", "Letter Number", "Ship Date", "Subscription", "Status", "Active?", "Email"] as const;
type SheetRow = Record<string, unknown>;

function normalize(value: unknown) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function orderKey(value: unknown) {
  return normalize(value).replace(/^0+(?=\d)/, "");
}

function rowKey(order: unknown, letter: unknown) {
  return orderKey(order) + ":" + Number(letter);
}

export async function syncScheduleRows(
  expected: ScheduleRow[],
  read: () => Promise<SheetRow[]>,
  append?: (rows: ScheduleRow[]) => Promise<void>,
) {
  const keys = new Set(expected.map((row) => rowKey(row.order, row.letter)));
  if (keys.size !== expected.length) throw new Error("Duplicate mailing in the CRM sync job.");

  function missing(rows: SheetRow[]) {
    const indexed = Map.groupBy(rows, (row) => rowKey(row["Order ID"], row["Letter Number"]));
    return expected.filter((row) => {
      const matches = indexed.get(rowKey(row.order, row.letter)) ?? [];
      if (!matches.length) return true;
      const [saved] = matches;
      const recipient = normalize(String(saved["Customer Name and Address"] ?? "").split(/\r?\n/, 1)[0]);
      if (matches.length !== 1 || recipient !== normalize(row.recipient) ||
          normalize(saved.Character) !== normalize(row.character) || saved["Ship Date"] !== row.shipDate ||
          (row.giftNote && normalize(saved.Notes) !== normalize(row.giftNote))) {
        throw new Error("A Smartsheet mailing conflicts with the CRM. Review the order before retrying.");
      }
      return false;
    });
  }

  const pending = missing(await read());
  if (append && pending.length) {
    await append(pending);
    if (missing(await read()).length) throw new Error("Smartsheet write is incomplete. The next run will reconcile it.");
  }
  return { existing: expected.length - pending.length, missing: pending.length };
}

export function smartsheetSchedule(token: string, sheetId: string, expectedName?: string) {
  if (!token || !/^\d+$/.test(sheetId)) throw new Error("Configure the Smartsheet API token and schedule sheet ID.");
  const url = "https://api.smartsheet.com/2.0/sheets/" + sheetId;
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const columnIds = new Map<string, number>();

  async function request(path: string, init: RequestInit = {}) {
    const response = await fetch(url + path, { ...init, headers, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Smartsheet request failed with HTTP " + response.status + ".");
    return response.json();
  }

  return {
    async read(): Promise<SheetRow[]> {
      const sheet = await request("?includeAll=true");
      if (expectedName && (String(sheet.id) !== sheetId || sheet.name !== expectedName)) throw new Error("Unexpected Smartsheet schedule.");
      if (!Array.isArray(sheet.rows) || sheet.rows.length !== sheet.totalRowCount || !Array.isArray(sheet.columns)) {
        throw new Error("Smartsheet did not return the complete schedule.");
      }
      columnIds.clear();
      const titles = new Map<number, string>();
      for (const column of sheet.columns) {
        if (columnIds.has(column.title)) throw new Error("Smartsheet column titles must be unique.");
        columnIds.set(column.title, column.id);
        titles.set(column.id, column.title);
      }
      if (columns.some((title) => !columnIds.has(title))) throw new Error("Required mailing schedule columns are missing.");
      return sheet.rows.map((row: { cells: { columnId: number; value?: unknown }[] }) =>
        Object.fromEntries(row.cells.map((cell) => [titles.get(cell.columnId), cell.value])));
    },
    async append(rows: ScheduleRow[]) {
      const body = rows.map((row) => {
        const values = [row.order.replace(/^0+(?=\d)/, ""), row.orderDate, row.recipient + "\n" + row.address,
          row.character, row.letter, row.shipDate, row.plan, "To Prepare", true, row.email];
        const cells = columns.map((title, index) => ({ columnId: columnIds.get(title), value: values[index] }));
        if (row.giftNote) {
          const columnId = columnIds.get("Notes");
          if (!columnId) throw new Error("The mailing schedule is missing its Notes column.");
          cells.push({ columnId, value: row.giftNote });
        }
        return { toTop: true, cells };
      });
      await request("/rows?allowPartialSuccess=true", { method: "POST", body: JSON.stringify(body) });
    },
  };
}
