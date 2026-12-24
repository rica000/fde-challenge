import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";

export interface Product {
  part_number: string;
  description: string;
  category: string;
  unit: string;
  status: string;
  replaced_by: string | null;
  primary_warehouse: string;
}

export interface CrossReference {
  competitor: string;
  competitor_part_number: string;
  ridgeline_part_number: string;
  notes: string | null;
  last_verified: string | null;
}

export interface Customer {
  customer_id: string;
  name: string;
  region: string;
}

export interface Catalog {
  products: Product[];
  crossReferences: CrossReference[];
  customers: Customer[];
}

type CsvRow = Record<string, string>;

function readCsv(filePath: string): CsvRow[] {
  const raw = readFileSync(filePath, "utf8");
  return parse(raw, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as CsvRow[];
}

function emptyToNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Loads the 3 catalog CSVs (products, cross_reference, customers).
 * Deliberately omits price fields so prices are never stored or output.
 */
export function loadCatalog(dataDir = "data"): Catalog {
  const products = readCsv(join(dataDir, "products.csv")).map((row) => ({
    part_number: row.part_number ?? "",
    description: row.description ?? "",
    category: row.category ?? "",
    unit: row.unit ?? "",
    status: row.status ?? "",
    replaced_by: emptyToNull(row.replaced_by),
    primary_warehouse: row.primary_warehouse ?? "",
  }));

  const crossReferences = readCsv(join(dataDir, "cross_reference.csv")).map(
    (row) => ({
      competitor: row.competitor ?? "",
      competitor_part_number: row.competitor_part_number ?? "",
      ridgeline_part_number: row.ridgeline_part_number ?? "",
      notes: emptyToNull(row.notes),
      last_verified: emptyToNull(row.last_verified),
    }),
  );

  const customers = readCsv(join(dataDir, "customers.csv")).map((row) => ({
    customer_id: row.customer_id ?? "",
    name: row.name ?? "",
    region: row.region ?? "",
  }));

  return { products, crossReferences, customers };
}
