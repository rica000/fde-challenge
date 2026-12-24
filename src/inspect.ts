import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { loadCatalog } from "./catalog.ts";
import { loadRfq } from "./loaders.ts";

const DATA_DIR = "data";
const RFQS_DIR = join(DATA_DIR, "rfqs");

async function main(): Promise<void> {
  const catalog = loadCatalog(DATA_DIR);
  console.log("=== Catalog Counts ===");
  console.log(`products: ${catalog.products.length}`);
  console.log(`cross_reference: ${catalog.crossReferences.length}`);
  console.log(`customers: ${catalog.customers.length}`);

  const entries = (await readdir(RFQS_DIR))
    .filter((name) => !name.startsWith("."))
    .sort();

  console.log(`\n=== RFQs (${entries.length}) ===`);
  for (const name of entries) {
    const loaded = await loadRfq(join(RFQS_DIR, name));
    console.log(`\n--- ${loaded.rfqId} (${loaded.format}) ---`);
    if (loaded.kind === "image") {
      console.log(loaded.marker);
    } else {
      console.log(loaded.text);
    }
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
