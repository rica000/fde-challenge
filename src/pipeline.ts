import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { loadCatalog, type Catalog } from "./catalog.ts";
import { THRESHOLD_REVIEW } from "./config.ts";
import { extractRfqWithMeta, type ExtractionUsage } from "./extract.ts";
import { loadRfq } from "./loaders.ts";
import { matchRfq } from "./match.ts";
import { OutputRfqSchema, type OutputLine, type OutputRfq } from "./schema.ts";

const DATA_DIR = "data";
const RFQS_DIR = join(DATA_DIR, "rfqs");
const OUTPUTS_DIR = "outputs";

interface PipelineSummaryRow {
  rfq_id: string;
  status: "ok" | "stub" | "failed";
  lines: number;
  review: number;
  latency_ms: number;
  in_tokens: number;
  out_tokens: number;
  total_tokens: number;
}

function getRfqIdFromName(fileName: string): string {
  return basename(fileName, extname(fileName));
}

function applyReviewPolicy(line: OutputLine): OutputLine {
  const needsReview =
    line.needs_review ||
    line.ridgeline_part_number === null ||
    line.confidence === null ||
    line.confidence < THRESHOLD_REVIEW ||
    line.flags.length > 0;

  return {
    ...line,
    needs_review: needsReview,
  };
}

function makeSingleLineFallback(
  rfqId: string,
  flag: string,
  note: string,
): OutputRfq {
  return OutputRfqSchema.parse({
    rfq_id: rfqId,
    customer_id: null,
    lines: [
      {
        line: 1,
        as_written: "entire RFQ",
        quantity: null,
        unit: null,
        ridgeline_part_number: null,
        match_method: null,
        confidence: null,
        needs_review: true,
        flags: [flag],
        note,
      },
    ],
  });
}

async function writeOutput(output: OutputRfq): Promise<void> {
  const targetPath = join(OUTPUTS_DIR, `${output.rfq_id}.json`);
  await writeFile(targetPath, `${JSON.stringify(output, null, 2)}\n`, "utf8");
}

async function processRfq(
  fileName: string,
  catalog: Catalog,
): Promise<PipelineSummaryRow> {
  const rfqId = getRfqIdFromName(fileName);
  const filePath = join(RFQS_DIR, fileName);
  const start = performance.now();
  let usage: ExtractionUsage = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };

  try {
    const loaded = await loadRfq(filePath);

    if (loaded.kind === "image") {
      const stub = makeSingleLineFallback(
        loaded.rfqId,
        "stub",
        "stub to be done with ocr later",
      );
      await writeOutput(stub);
      return {
        rfq_id: loaded.rfqId,
        status: "stub",
        lines: stub.lines.length,
        review: stub.lines.filter((l) => l.needs_review).length,
        latency_ms: Math.round(performance.now() - start),
        in_tokens: 0,
        out_tokens: 0,
        total_tokens: 0,
      };
    }

    const result = await extractRfqWithMeta(loaded);
    usage = result.usage;

    const matched = matchRfq(result.extraction, catalog);
    const finalized: OutputRfq = OutputRfqSchema.parse({
      ...matched,
      lines: matched.lines.map(applyReviewPolicy),
    });

    await writeOutput(finalized);

    return {
      rfq_id: finalized.rfq_id,
      status: "ok",
      lines: finalized.lines.length,
      review: finalized.lines.filter((l) => l.needs_review).length,
      latency_ms: Math.round(performance.now() - start),
      in_tokens: usage.inputTokens,
      out_tokens: usage.outputTokens,
      total_tokens: usage.totalTokens,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const failed = makeSingleLineFallback(rfqId, "extraction_failed", message);
    await writeOutput(failed);

    return {
      rfq_id: rfqId,
      status: "failed",
      lines: failed.lines.length,
      review: failed.lines.filter((l) => l.needs_review).length,
      latency_ms: Math.round(performance.now() - start),
      in_tokens: usage.inputTokens,
      out_tokens: usage.outputTokens,
      total_tokens: usage.totalTokens,
    };
  }
}

async function main(): Promise<void> {
  const catalog = loadCatalog(DATA_DIR);
  await mkdir(OUTPUTS_DIR, { recursive: true });

  const entries = (await readdir(RFQS_DIR))
    .filter((name) => !name.startsWith("."))
    .sort();

  const startAll = performance.now();
  const rows = await Promise.all(entries.map((name) => processRfq(name, catalog)));
  const totalWallMs = Math.round(performance.now() - startAll);

  console.log(`\n=== Pipeline Summary (threshold=${THRESHOLD_REVIEW}) ===`);
  console.table(rows);
  console.log(
    `Total wall time: ${totalWallMs} ms | Outputs written to ${OUTPUTS_DIR}/`,
  );
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
