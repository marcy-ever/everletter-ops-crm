import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith(".") || /\.[a-z]+$/i.test(specifier)) return nextResolve(specifier, context);
    try {
      return nextResolve(specifier + ".ts", context);
    } catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
      return nextResolve(specifier + "/index.ts", context);
    }
  },
});

const args = process.argv.slice(2);
async function main() {
  const { runSmartsheetPilot, runSmartsheetSchedule } = await import("../lib/server/smartsheet-schedule-worker.ts");
  if (!args.length) return runSmartsheetSchedule();
  const [mode, orderNumber, firstDate] = args;
  if (args.length !== 3 || !["--dry-run", "--execute"].includes(mode)) {
    throw new Error("Usage: pnpm sync:smartsheet --dry-run|--execute ORDER_NUMBER FIRST_MAIL_DATE");
  }
  const result = await runSmartsheetPilot(orderNumber, firstDate, mode === "--execute");
  console.log(JSON.stringify({ mode, ...result }));
  return 0;
}

main().then((code) => process.exit(code), () => {
  console.error("Smartsheet reconciliation blocked. Check configuration, the approved CRM schedule, and existing sheet rows before retrying.");
  process.exit(1);
});
