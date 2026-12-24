import type { OutputLine } from "./schema.ts";

/**
 * Confidence threshold below which a quote line is flagged for human review.
 * To be tuned later against evaluation results.
 */
export const THRESHOLD_REVIEW = 0.85;

/**
 * Single source of truth for the pipeline's human-review policy.
 * A line requires review if it already has needs_review=true, has no matched part,
 * has confidence null or below threshold, or carries any warning flag.
 */
export function shouldReviewLine(
  line: Pick<
    OutputLine,
    "needs_review" | "ridgeline_part_number" | "confidence" | "flags"
  >,
  threshold = THRESHOLD_REVIEW,
): boolean {
  return (
    line.needs_review ||
    line.ridgeline_part_number === null ||
    line.confidence === null ||
    line.confidence < threshold ||
    line.flags.length > 0
  );
}
