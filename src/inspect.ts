import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { loadCatalog } from "./catalog.ts";
import { extractRfq } from "./extract.ts";
import { loadRfq } from "./loaders.ts";
import type { LlmRfq } from "./schema.ts";

const DATA_DIR = "data";
const RFQS_DIR = join(DATA_DIR, "rfqs");

function printExtractionTable(extraction: LlmRfq): void {
  const customer = extraction.customer_id ?? "null";
  console.log(
    `\n--- ${extraction.rfq_id} | customer_id: ${customer} | lines: ${extraction.lines.length} ---`,
  );
  const rows = extraction.lines.map((item) => ({
    line: item.line,
    qty: item.quantity,
    unit: item.unit,
    review: item.needs_review ? "yes" : "no",
    flags: item.flags.join(", "),
    as_written: item.as_written,
    note: item.note ?? "",
  }));
  console.table(rows);
}

async function main(): Promise<void> {
  const catalog = loadCatalog(DATA_DIR);
  console.log("=== Catalog Counts ===");
  console.log(`products: ${catalog.products.length}`);
  console.log(`cross_reference: ${catalog.crossReferences.length}`);
  console.log(`customers: ${catalog.customers.length}`);

  const entries = (await readdir(RFQS_DIR))
    .filter((name) => !name.startsWith("."))
    .sort();

  console.log(`\n=== Extractions (${entries.length}) ===`);
  for (const name of entries) {
    const loaded = await loadRfq(join(RFQS_DIR, name));
    const extraction = await extractRfq(loaded);
    printExtractionTable(extraction);
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
