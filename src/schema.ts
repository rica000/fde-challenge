import { z } from "zod";

export const MatchMethodSchema = z.enum([
  "ridgeline_part_number",
  "cross_reference",
  "description",
  "llm",
]);

export type MatchMethod = z.infer<typeof MatchMethodSchema>;

/**
 * Validated quote line emitted by the pipeline.
 * Lines are numbered 1..N in the order they appear in the RFQ, using `null` for unknown values.
 * Stubbed RFQs emit a single line with `as_written` set to a short description (e.g. "entire RFQ"),
 * `needs_review: true`, `"stub"` in `flags`, and the reason in `note`.
 */
export const OutputLineSchema = z.object({
  line: z.number().int().positive(),
  as_written: z.string(),
  quantity: z.number().nullable(),
  unit: z.string().nullable(),
  ridgeline_part_number: z.string().nullable(),
  match_method: MatchMethodSchema.nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  needs_review: z.boolean(),
  flags: z.array(z.string()),
  note: z.string().nullable(),
});

export type OutputLine = z.infer<typeof OutputLineSchema>;

export const OutputRfqSchema = z.object({
  rfq_id: z.string(),
  customer_id: z.string().nullable(),
  lines: z.array(OutputLineSchema),
});

export type OutputRfq = z.infer<typeof OutputRfqSchema>;

/**
 * LLM extraction schema: identical to the output schema except it omits
 * `ridgeline_part_number` so part numbers are always resolved deterministically
 * against the catalog rather than hallucinated by the model.
 */
export const LlmLineSchema = OutputLineSchema.omit({
  ridgeline_part_number: true,
});

export type LlmLine = z.infer<typeof LlmLineSchema>;

export const LlmRfqSchema = z.object({
  rfq_id: z.string(),
  customer_id: z.string().nullable(),
  lines: z.array(LlmLineSchema),
});

export type LlmRfq = z.infer<typeof LlmRfqSchema>;
