import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { shouldReviewLine, THRESHOLD_REVIEW } from "../src/config.ts";
import type { OutputLine, OutputRfq } from "../src/schema.ts";

const ANSWER_KEY_DIR = join("data", "answer_key");
const OUTPUTS_DIR = "outputs";
const RESULTS_DIR = "evaluation";
const RESULTS_PATH = join(RESULTS_DIR, "results.json");

const SWEEP_THRESHOLDS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0];

interface AnswerKeyLine {
  line: number;
  as_written: string;
  quantity: number | null;
  unit: string | null;
  expected_part_number: string | null;
  match_method: string | null;
  flags: string[];
  note?: string;
}

interface AnswerKeyRfq {
  rfq_id: string;
  customer_id: string | null;
  customer_name?: string;
  lines: AnswerKeyLine[];
}

interface PairedLine {
  rfq_id: string;
  line: number;
  expected: AnswerKeyLine;
  actual: OutputLine | null;
  qtyOk: boolean;
  unitOk: boolean;
  partOk: boolean;
  isWrong: boolean;
  skippedReview: boolean;
}

interface FailureRecord {
  rfq_id: string;
  line: number;
  reason: string;
  expected_qty: number | null;
  actual_qty: number | null;
  expected_unit: string | null;
  actual_unit: string | null;
  expected_pn: string | null;
  actual_pn: string | null;
  confidence: number | null;
  needs_review: boolean;
  flags: string[];
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function unitsEqual(a: string | null, b: string | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

function partsEqual(a: string | null, b: string | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

function isLineReviewRequired(
  actual: OutputLine | null,
  threshold: number,
  useStoredNeedsReview: boolean,
): boolean {
  if (!actual) return true;
  return shouldReviewLine(
    {
      needs_review: useStoredNeedsReview ? actual.needs_review : false,
      ridgeline_part_number: actual.ridgeline_part_number,
      confidence: actual.confidence,
      flags: actual.flags,
    },
    threshold,
  );
}

async function loadJson<T>(filePath: string): Promise<T> {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw) as T;
}

async function main(): Promise<void> {
  const keyFiles = (await readdir(ANSWER_KEY_DIR))
    .filter((name) => name.endsWith(".json"))
    .sort();

  const pairs: PairedLine[] = [];
  const failures: FailureRecord[] = [];
  let customerMatched = 0;
  let lineCountExactRfqs = 0;
  let extraOutputLines = 0;

  for (const keyFile of keyFiles) {
    const key = await loadJson<AnswerKeyRfq>(join(ANSWER_KEY_DIR, keyFile));
    const outputPath = join(OUTPUTS_DIR, `${key.rfq_id}.json`);
    const output = await loadJson<OutputRfq>(outputPath);

    if (
      key.customer_id !== null &&
      output.customer_id !== null &&
      key.customer_id.toUpperCase() === output.customer_id.toUpperCase()
    ) {
      customerMatched += 1;
    }

    if (output.lines.length === key.lines.length) {
      lineCountExactRfqs += 1;
    } else if (output.lines.length > key.lines.length) {
      extraOutputLines += output.lines.length - key.lines.length;
    }

    for (let i = 0; i < key.lines.length; i++) {
      const expected = key.lines[i]!;
      const actual = output.lines[i] ?? null;

      const qtyOk = actual !== null && actual.quantity === expected.quantity;
      const unitOk =
        actual !== null && unitsEqual(actual.unit, expected.unit);
      const partOk =
        actual !== null &&
        partsEqual(actual.ridgeline_part_number, expected.expected_part_number);
      const isWrong = !qtyOk || !unitOk || !partOk;
      const review = isLineReviewRequired(actual, THRESHOLD_REVIEW, true);
      const skippedReview = isWrong && !review;

      pairs.push({
        rfq_id: key.rfq_id,
        line: expected.line,
        expected,
        actual,
        qtyOk,
        unitOk,
        partOk,
        isWrong,
        skippedReview,
      });

      if (isWrong) {
        const reasons: string[] = [];
        if (!actual) reasons.push("missing_line");
        else {
          if (!qtyOk) reasons.push("qty");
          if (!unitOk) reasons.push("unit");
          if (!partOk) reasons.push("part");
        }
        if (skippedReview) reasons.push("SKIPPED_REVIEW");

        failures.push({
          rfq_id: key.rfq_id,
          line: expected.line,
          reason: reasons.join("+"),
          expected_qty: expected.quantity,
          actual_qty: actual?.quantity ?? null,
          expected_unit: expected.unit,
          actual_unit: actual?.unit ?? null,
          expected_pn: expected.expected_part_number,
          actual_pn: actual?.ridgeline_part_number ?? null,
          confidence: actual?.confidence ?? null,
          needs_review: review,
          flags: actual?.flags ?? [],
        });
      }
    }
  }

  const totalKeyLines = pairs.length;
  const qtyCorrect = pairs.filter((p) => p.qtyOk).length;
  const unitCorrect = pairs.filter((p) => p.unitOk).length;
  const extractionCorrect = pairs.filter((p) => p.qtyOk && p.unitOk).length;

  const predictedNonNull = pairs.filter(
    (p) => p.actual !== null && p.actual.ridgeline_part_number !== null,
  );
  const expectedNonNull = pairs.filter(
    (p) => p.expected.expected_part_number !== null,
  );
  const expectedNull = pairs.filter(
    (p) => p.expected.expected_part_number === null,
  );

  const correctMatched = pairs.filter(
    (p) => p.expected.expected_part_number !== null && p.partOk,
  ).length;
  const wrongPartPredicted = predictedNonNull.filter((p) => !p.partOk).length;

  const reviewLines = pairs.filter((p) =>
    isLineReviewRequired(p.actual, THRESHOLD_REVIEW, true),
  );
  const autoApprovedLines = pairs.filter(
    (p) => !isLineReviewRequired(p.actual, THRESHOLD_REVIEW, true),
  );
  const wrongLinesSkipReview = pairs.filter((p) => p.skippedReview).length;
  const autoApprovedExactPart = autoApprovedLines.filter((p) => p.partOk).length;
  const unmatchedFlaggedCorrectly = expectedNull.filter(
    (p) =>
      p.actual !== null &&
      p.actual.ridgeline_part_number === null &&
      isLineReviewRequired(p.actual, THRESHOLD_REVIEW, true),
  ).length;

  const extractionAccuracy =
    totalKeyLines > 0 ? round4(extractionCorrect / totalKeyLines) : 0;
  const matchPrecision =
    predictedNonNull.length > 0
      ? round4(correctMatched / predictedNonNull.length)
      : 0;
  const matchRecall =
    expectedNonNull.length > 0
      ? round4(correctMatched / expectedNonNull.length)
      : 0;

  const additionalMetrics = {
    evaluated_rfqs: keyFiles.length,
    total_key_lines: totalKeyLines,
    extra_output_lines: extraOutputLines,
    line_count_exact_rfqs: lineCountExactRfqs,
    predicted_matched: predictedNonNull.length,
    correct_matched: correctMatched,
    wrong_part_predicted: wrongPartPredicted,
    wrong_lines_skip_review: wrongLinesSkipReview,
    review_count: reviewLines.length,
    review_rate:
      totalKeyLines > 0 ? round4(reviewLines.length / totalKeyLines) : 0,
    auto_approve_accuracy:
      autoApprovedLines.length > 0
        ? round4(autoApprovedExactPart / autoApprovedLines.length)
        : 1,
    unmatched_flagged_rate:
      expectedNull.length > 0
        ? round4(unmatchedFlaggedCorrectly / expectedNull.length)
        : 1,
    quantity_accuracy:
      totalKeyLines > 0 ? round4(qtyCorrect / totalKeyLines) : 0,
    unit_accuracy:
      totalKeyLines > 0 ? round4(unitCorrect / totalKeyLines) : 0,
    customer_id_accuracy:
      keyFiles.length > 0 ? round4(customerMatched / keyFiles.length) : 0,
  };

  const thresholdSweep = SWEEP_THRESHOLDS.map((t) => {
    let reviewCount = 0;
    let wrongSkipReview = 0;
    let autoApproved = 0;
    let autoApprovedRight = 0;

    for (const pair of pairs) {
      const needsReview = isLineReviewRequired(pair.actual, t, false);
      if (needsReview) {
        reviewCount += 1;
      } else {
        autoApproved += 1;
        if (pair.partOk) autoApprovedRight += 1;
        if (pair.isWrong) wrongSkipReview += 1;
      }
    }

    return {
      threshold: t,
      review_count: reviewCount,
      review_rate: totalKeyLines > 0 ? round4(reviewCount / totalKeyLines) : 0,
      auto_approved: autoApproved,
      wrong_lines_skip_review: wrongSkipReview,
      auto_approve_accuracy:
        autoApproved > 0 ? round4(autoApprovedRight / autoApproved) : 1,
    };
  });

  // 1. Print failures first
  console.log(`\n=== Failures (${failures.length}) ===`);
  if (failures.length === 0) {
    console.log("None!");
  } else {
    console.table(
      failures.map((f) => ({
        rfq_id: f.rfq_id,
        line: f.line,
        reason: f.reason,
        qty: `${f.expected_qty} vs ${f.actual_qty}`,
        unit: `${f.expected_unit} vs ${f.actual_unit}`,
        part: `${f.expected_pn} vs ${f.actual_pn}`,
        conf: f.confidence,
        review: f.needs_review ? "yes" : "NO",
        flags: f.flags.join(","),
      })),
    );
  }

  // 2. Print summary metrics
  console.log(`\n=== Evaluation Summary (threshold=${THRESHOLD_REVIEW}) ===`);
  console.table([
    {
      threshold: THRESHOLD_REVIEW,
      extraction_accuracy: extractionAccuracy,
      match_precision: matchPrecision,
      match_recall: matchRecall,
      wrong_skip_review: wrongLinesSkipReview,
      review_rate: additionalMetrics.review_rate,
      auto_approve_acc: additionalMetrics.auto_approve_accuracy,
      unmatched_flagged: additionalMetrics.unmatched_flagged_rate,
    },
  ]);

  // 3. Print threshold sweep
  console.log("\n=== Threshold Sweep (reusing pipeline shouldReviewLine) ===");
  console.table(thresholdSweep);

  const results = {
    threshold: THRESHOLD_REVIEW,
    extraction_accuracy: extractionAccuracy,
    match_precision: matchPrecision,
    match_recall: matchRecall,
    additional_metrics: additionalMetrics,
    failures,
    threshold_sweep: thresholdSweep,
  };

  await mkdir(RESULTS_DIR, { recursive: true });
  await writeFile(RESULTS_PATH, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  console.log(`\nWrote ${RESULTS_PATH}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
