import { readFile } from "node:fs/promises";
import { GoogleGenAI, type ContentListUnion } from "@google/genai";
import { z } from "zod";
import type { LoadedRfq } from "./loaders.ts";
import { LlmRfqSchema, type LlmRfq } from "./schema.ts";

const DEFAULT_MODEL = "gemini-2.5-flash";

export const EXTRACTION_RULES: readonly string[] = [
  "Extract only: do not match catalog part numbers, invent cross-references, or output any prices.",
  "Never guess a quantity, unit, or customer. If a value is missing, vague (e.g. 'a few', 'the usual'), or ambiguous, set it to null, set needs_review to true, and add a descriptive flag.",
  "Never drop an item. Output every requested line item numbered 1..N in the order it appears, preserving as_written verbatim (including part numbers, specs, notes, and relative references like 'same as above').",
  "When an email thread or reply revises an item's spec, quantity, or unit, apply the latest revision so the last update wins, and describe the change in note.",
  "Leave customer_id as null unless an explicit customer ID is stated in the RFQ; never guess a customer ID.",
  "Set match_method to null and confidence to null during extraction; do not perform catalog matching.",
  "Set needs_review to true with a clear flag whenever a line has a vague quantity/unit, ambiguous packaging, relative reference ('same as last order', 'same as above', 'the usual'), handwritten text ambiguity, or a thread revision.",
  "Return only valid JSON matching the required schema.",
];

export const EXTRACTION_SYSTEM_PROMPT = EXTRACTION_RULES.map(
  (rule, idx) => `${idx + 1}. ${rule}`,
).join("\n");

const RESPONSE_JSON_SCHEMA = z.toJSONSchema(LlmRfqSchema);

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "Missing GEMINI_API_KEY in environment. Set it in .env before running extraction.",
    );
  }
  return new GoogleGenAI({ apiKey });
}

function getModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}

async function buildContents(
  rfq: LoadedRfq,
  retryError?: string,
): Promise<ContentListUnion> {
  const header = `Extract all quote line items from RFQ "${rfq.rfqId}" (format: ${rfq.format}).`;
  const retryNote = retryError
    ? `\n\nYour previous output failed validation with this error. Fix it and return valid JSON only:\n${retryError}`
    : "";

  if (rfq.kind === "image") {
    const bytes = await readFile(rfq.filePath);
    return [
      {
        text: `${header}\nTranscribe every requested line item from the attached image.${retryNote}`,
      },
      {
        inlineData: {
          mimeType: rfq.mimeType,
          data: bytes.toString("base64"),
        },
      },
    ];
  }

  return `${header}\n\n--- RFQ CONTENT ---\n${rfq.text}\n--- END RFQ CONTENT ---${retryNote}`;
}

function parseAndValidate(rawText: string, expectedRfqId: string): LlmRfq {
  const parsed: unknown = JSON.parse(rawText);
  const result = LlmRfqSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Schema validation failed: ${z.prettifyError(result.error)}`);
  }
  return {
    ...result.data,
    rfq_id: expectedRfqId,
  };
}

export interface ExtractionUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ExtractionResult {
  extraction: LlmRfq;
  usage: ExtractionUsage;
}

/**
 * Extracts one loaded RFQ into the LlmRfq schema using the Google GenAI SDK,
 * returning both the validated extraction and summed token usage across attempts.
 * Retries once with the validation error message on failure, then throws.
 */
export async function extractRfqWithMeta(
  rfq: LoadedRfq,
): Promise<ExtractionResult> {
  const ai = getClient();
  const model = getModel();

  let lastError: string | undefined;
  const usage: ExtractionUsage = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };

  for (let attempt = 1; attempt <= 2; attempt++) {
    const contents = await buildContents(rfq, lastError);
    const response = await ai.models.generateContent({
      model,
      contents,
      config: {
        systemInstruction: EXTRACTION_SYSTEM_PROMPT,
        temperature: 0,
        responseMimeType: "application/json",
        responseJsonSchema: RESPONSE_JSON_SCHEMA,
      },
    });

    usage.inputTokens += response.usageMetadata?.promptTokenCount ?? 0;
    usage.outputTokens += response.usageMetadata?.candidatesTokenCount ?? 0;
    usage.totalTokens += response.usageMetadata?.totalTokenCount ?? 0;

    const rawText = response.text ?? "";
    try {
      return {
        extraction: parseAndValidate(rawText, rfq.rfqId),
        usage,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempt === 2) {
        throw new Error(
          `Extraction failed for ${rfq.rfqId} after 2 attempts: ${message}`,
        );
      }
      lastError = message;
    }
  }

  throw new Error(`Extraction failed unexpectedly for ${rfq.rfqId}`);
}

/**
 * Extracts one loaded RFQ into the LlmRfq schema using the Google GenAI SDK.
 * Retries once with the validation error message on failure, then throws.
 */
export async function extractRfq(rfq: LoadedRfq): Promise<LlmRfq> {
  const { extraction } = await extractRfqWithMeta(rfq);
  return extraction;
}
