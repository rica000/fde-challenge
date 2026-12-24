# Ridgeline Quote Desk

Turns incoming RFQs (emails, PDFs, spreadsheets, and images) into validated, catalog-matched draft quote lines for human review.

## Repository

- Origin: [https://github.com/rica000/fde-challenge](https://github.com/rica000/fde-challenge)

## How to Run

Requires Node 24+ (tested on Node `v26.14.0`, running `.ts` natively with no build step).

1. Install existing dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in `GEMINI_API_KEY` (and optional `GEMINI_MODEL`, defaulting to `gemini-2.5-flash`).
3. Run the scripts:
   ```bash
   # Load catalog counts and inspect RFQ extractions as compact tables
   npm run inspect

   # Run the full parallel pipeline: load -> extract -> match -> validate -> outputs/<rfq_id>.json
   npm run pipeline

   # Evaluate outputs/ against data/answer_key/ and write evaluation/results.json
   npm run evaluate

   # Run deterministic matcher unit tests (synthetic fixtures only)
   node --test test/match.test.ts

   # Static typecheck
   npm run typecheck

   # Submission check script
   npm run check
   ```

## Approach

Most of the pipeline is **deterministic**; the LLM is isolated to structured extraction only:

- **Format loaders (`src/loaders.ts`)**: dedicated loader per file type — plain text (`.txt`), PDF (`unpdf`), Excel (`.xlsx` via `read-excel-file/node`), and PNG image marker.
- **Stubbed image RFQs**: `rfq_04_handwritten.png` is intentionally stubbed in the pipeline with one line (`as_written: "entire RFQ"`, `needs_review: true`, `flags: ["stub"]`, `note: "stub to be done with ocr later"`) rather than guessing from handwriting.
- **Narrow LLM extraction (`src/extract.ts`)**: uses `@google/genai` at `temperature: 0` with `responseJsonSchema` derived from `LlmRfqSchema` (`z.toJSONSchema`). `LlmRfqSchema` omits `ridgeline_part_number` so the model can never invent part numbers. The prompt enforces: extract only (no matching, no prices), never guess qty/unit/customer, never drop items, and latest thread revision wins. Output is validated with Zod; on failure, it retries once with the validation error, then throws.
- **Catalog without prices (`src/catalog.ts`)**: loads `products.csv` (200 rows), `cross_reference.csv` (52 rows), and `customers.csv` (10 rows) while deliberately omitting `list_price` so prices are never stored or emitted.
- **Deterministic matching (`src/match.ts`)**: strictly follows `ridgeline_part_number` (`RL` + 6 digits, must exist in `products.csv`) → `cross_reference` → `description`. Guiding principle: **an empty answer with a flag beats a wrong part number**.
  - Duplicate cross-references (`NF-610338`) return `null` with `ambiguous_cross_reference`.
  - Discontinued items (`RL150432` → `RL120374`) resolve to the active replacement with `discontinued_replaced` and `needs_review: true`.
  - Cross-reference notes (`pkg qty differs`, `close sub`, `check thickness`) and missing `last_verified` dates (9 rows) are flagged and capped in confidence.
  - Units are mapped to catalog codes (`BX`, `CS`, `EA`, `FT`, `PK`, `PR`, `RL`); if still different from `product.unit`, the customer's unit is kept and flagged `unit_mismatch`.
- **Single review policy (`src/config.ts`)**: `shouldReviewLine()` marks a line `needs_review = true` if it already has `needs_review`, has no matched part, has `confidence === null || confidence < THRESHOLD_REVIEW`, or has any warning flag.
- **Resilient parallel execution (`src/pipeline.ts`)**: processes all RFQs concurrently via `Promise.all`. Any load/extract/match/validate error still writes `outputs/<rfq_id>.json` with a single `needs_review: true` line flagged `extraction_failed` and the error in `note`.
- **Last pipeline run** (`threshold=0.85`, wall time `16753 ms`):

| `rfq_id` | `status` | `lines` | `review` | `latency_ms` | `in_tokens` | `out_tokens` | `total_tokens` |
|---|---|---:|---:|---:|---:|---:|---:|
| `rfq_01_email` | `ok` | 5 | 5 | 11128 | 500 | 308 | 2264 |
| `rfq_02_clearwater` | `ok` | 6 | 3 | 8638 | 607 | 383 | 1889 |
| `rfq_03_tricounty` | `ok` | 8 | 4 | 15130 | 615 | 828 | 3102 |
| `rfq_04_handwritten` | `stub` | 1 | 1 | 46 | 0 | 0 | 0 |
| `rfq_05_forwarded_chain` | `ok` | 3 | 3 | 16751 | 622 | 228 | 3042 |
| `rfq_06_messy` | `ok` | 6 | 6 | 10832 | 467 | 362 | 2244 |

## Evaluation

`scripts/evaluate.ts` is the only code that reads `data/answer_key/` (3 RFQs, 19 lines). It compares `outputs/` by line position and writes [evaluation/results.json](evaluation/results.json).

### Metric Definitions
- **`extraction_accuracy`**: fraction of key lines where both `quantity` and `unit` match (case-insensitive unit compare).
- **`match_precision`**: `correct_matched / predicted_matched` (how often a non-null predicted part number is exact).
- **`match_recall`**: `correct_matched / expected_non_null` (how often an expected catalog part was found).
- **`wrong_lines_skip_review`**: count of wrong lines (qty, unit, or part mismatch) where `needs_review` is `false`.
- **`unmatched_flagged_rate`**: fraction of lines with `expected_part_number: null` that stayed `null` and were flagged for review.
- **`auto_approve_accuracy`**: fraction of auto-approved lines (`needs_review: false`) with the exact right part number.

### Results (`THRESHOLD_REVIEW = 0.85`)
| Metric | Value | Detail |
|---|---:|---|
| `extraction_accuracy` | `0.8421` | `16 / 19` lines (qty `1.0000`, unit `0.8421`) |
| `match_precision` | `1.0000` | `14 / 14` predicted parts correct (`0` wrong parts) |
| `match_recall` | `0.8235` | `14 / 17` expected parts matched |
| `wrong_lines_skip_review` | `0` | Zero bad lines slipped past review |
| `review_rate` | `0.6316` | `12 / 19` lines routed to human review |
| `auto_approve_accuracy` | `1.0000` | `7 / 7` auto-approved lines exact |
| `unmatched_flagged_rate` | `1.0000` | `2 / 2` unmatched items left `null` and flagged |
| `line_count_exact_rfqs` | `3 / 3` | Zero dropped or extra lines |
| `customer_id_accuracy` | `0` | Customer resolution deferred to deterministic lookup |

### Failures (`6`, all caught by review)
| `rfq_id` | `line` | `reason` | Expected → Actual | `conf` | `review` | `flags` |
|---|---:|---|---|---:|---|---|
| `rfq_01_email` | 1 | `part` | `RL171482` → `null` | `0.5333` | `yes` | `no_match` |
| `rfq_01_email` | 2 | `unit` | `EA` → `null` | `0.55` | `yes` | `missing_unit` |
| `rfq_01_email` | 3 | `unit` | `BX` → `null` | `1` | `yes` | `missing_unit` |
| `rfq_02_clearwater` | 4 | `part` | `RL194646` → `null` | `0` | `yes` | `cross_reference_not_found` |
| `rfq_03_tricounty` | 3 | `part` | `RL172063` → `null` | `0.3229` | `yes` | `relative_reference,no_match` |
| `rfq_03_tricounty` | 6 | `unit` | `EA` → `PAIL` | `0.85` | `yes` | `unit_mismatch` |

### Chosen Threshold (`0.85`) and Sweep
Reusing `shouldReviewLine()` across `[0.5..1.0]`:
- From `0.5` to `0.95`: `12` lines reviewed (`63.2%`), `7` auto-approved, **`0` wrong lines skip review**, `auto_approve_accuracy = 1.0`.
- At `1.0`: all `19` lines reviewed (`100%`), `0` auto-approved.
- `0.85` is kept as a conservative starting point because on only 19 labeled lines, `0.5–0.95` sit on a plateau; `0.85` leaves safety margin before auto-approving borderline description matches as the catalog and eval set grow.

### Growing the Labeled Set
- Sample 50–100 historical RFQs across all formats (emails, threads, PDFs, spreadsheets, handwritten scans) plus edge cases (duplicate xrefs, discontinued parts, missing units, non-carried items).
- Log reviewer overrides directly from the Review UI as candidate labeled pairs, anonymize customer PII, and require ops sign-off before adding them to the golden regression suite.
- Run `npm run evaluate` in CI and fail on any increase in `wrong_lines_skip_review`.

## Production

```mermaid
flowchart TD
    M["Quotes Mailbox (quotes@ridgelinesupply)"] --> I["Intake Service (dedup, attachment scan, RFQ ID, queue)"]
    I --> L["Format Loaders (email, PDF, XLSX, OCR/vision for images)"]
    L -->|"unsupported / corrupt / timeout"| MQ["Manual Triage Queue (raw attachment + error note)"]

    L --> E["Gemini Extraction (Vertex AI, us-central1 residency, temp=0, no prices)"]
    E --> V{"Schema Validation (Zod + 1 retry)"}
    V -->|"fail after retry"| MQ

    V -->|"valid JSON"| MT["Deterministic Matcher (RL PN -> cross-ref -> description)"]
    CAT[("Catalog DB (products, cross_ref, customers, unit maps)")] -.-> MT
    MT --> T{"Confidence & Policy Gate (no part / < threshold / flags)"}

    T -->|"needs_review = true"| UI["Human Review UI (side-by-side source + flags + override)"]
    T -->|"auto-cleared draft (never auto-sent)"| ERP["ERP Pricing Service (contract/tier lookup, no LLM)"]
    UI -->|"approved / corrected lines"| ERP
    MQ -.->|"human entry"| UI

    ERP --> HS["Human Final Check & Send Quote to Client (no auto-send)"]

    UI -->|"corrections, overrides, unit maps, new xrefs"| FB["Feedback Store (audit log + candidate updates)"]
    FB -->|"approved by ops"| CAT
    FB -->|"anonymized regression cases"| EVAL["Offline Eval Harness & Threshold Tuning"]
    EVAL -.->|"updated threshold & rules"| T

    MON["Monitoring & Alerts (latency, tokens, fail rate, review rate, override rate, wrong-skip alerts)"]
    I -.-> MON
    L -.-> MON
    E -.-> MON
    MT -.-> MON
    UI -.-> MON
    ERP -.-> MON
    MQ -.->|"SLA breach alert"| MON
```

- **No auto-send, no LLM pricing**: the LLM only extracts structured line items under Vertex AI `us-central1` residency. Pricing comes exclusively from the ERP, and a human always sends the final quote.
- **Rough cost and latency per RFQ**: observed text RFQs use ~467–622 input tokens and ~228–828 output tokens (~1,889–3,102 total including thinking) at `8.6–16.8 s` per RFQ end-to-end (`16.8 s` parallel wall time across 6 RFQs). With Flash-tier models, LLM compute is well under a cent per RFQ; capping thinking tokens on Vertex AI can bring text latency down to ~2–5 s.
- **Failure path**: unsupported formats, corrupt files, and extraction responses that still fail Zod validation after 1 retry route to a manual triage queue with the raw attachment and error note, triggering SLA alerts.
- **How reviewer corrections improve the system**: approved reviewer overrides feed verified cross-references, resolve duplicate/stale xref entries, expand deterministic unit synonyms, link customer history for `"same as last order"` lines, and grow the regression eval set for threshold tuning.
- **Two-week roadmap**:
  1. **Week 1**: add multimodal OCR for handwritten/scanned RFQs (behind confidence flags), resolve the 3 matcher gaps surfaced by evaluation (description fallback when an unmatched competitor PN includes a description, relative-reference resolution, and `PAIL`/description scoring tuning), and add deterministic `customer_id` matching against `customers.csv`.
  2. **Week 2**: migrate extraction to Vertex AI `us-central1` with backoff/DLQ/OpenTelemetry, build a lightweight side-by-side Review UI with override logging, expand the labeled set to 50–100 RFQs, and gate CI on `wrong_lines_skip_review = 0`.


```mermaid
flowchart TD
    M["Quotes Mailbox (quotes@ridgelinesupply)"] --> I["Intake Service (dedup, attachment scan, RFQ ID, queue)"]
    I --> L["Format Loaders (email, PDF, XLSX, OCR/vision for images)"]
    L -->|"unsupported / corrupt / timeout"| MQ["Manual Triage Queue (raw attachment + error note)"]

    L --> E["Gemini Extraction (Vertex AI, us-central1 residency, temp=0, no prices)"]
    E --> V{"Schema Validation (Zod + 1 retry)"}
    V -->|"fail after retry"| MQ

    V -->|"valid JSON"| MT["Deterministic Matcher (RL PN -> cross-ref -> description)"]
    CAT[("Catalog DB (products, cross_ref, customers, unit maps)")] -.-> MT
    MT --> T{"Confidence & Policy Gate (no part / < threshold / flags)"}

    T -->|"needs_review = true"| UI["Human Review UI (side-by-side source + flags + override)"]
    T -->|"auto-cleared draft (never auto-sent)"| ERP["ERP Pricing Service (contract/tier lookup, no LLM)"]
    UI -->|"approved / corrected lines"| ERP
    MQ -.->|"human entry"| UI

    ERP --> HS["Human Final Check & Send Quote to Client (no auto-send)"]

    UI -->|"corrections, overrides, unit maps, new xrefs"| FB["Feedback Store (audit log + candidate updates)"]
    FB -->|"approved by ops"| CAT
    FB -->|"anonymized regression cases"| EVAL["Offline Eval Harness & Threshold Tuning"]
    EVAL -.->|"updated threshold & rules"| T

    MON["Monitoring & Alerts (latency, tokens, fail rate, review rate, override rate, wrong-skip alerts)"]
    I -.-> MON
    L -.-> MON
    E -.-> MON
    MT -.-> MON
    UI -.-> MON
    ERP -.-> MON
    MQ -.->|"SLA breach alert"| MON
```

- **No auto-send, no LLM pricing**: the LLM only extracts structured line items under Vertex AI `us-central1` residency. Pricing comes exclusively from the ERP, and a human always sends the final quote.
- **Rough cost and latency per RFQ**: observed text RFQs use ~467–622 input tokens and ~228–828 output tokens (~1,889–3,102 total including thinking) at `8.6–16.8 s` per RFQ end-to-end (`16.8 s` parallel wall time across 6 RFQs). With Flash-tier models, LLM compute is well under a cent per RFQ; capping thinking tokens on Vertex AI can bring text latency down to ~2–5 s.
- **Failure path**: unsupported formats, corrupt files, and extraction responses that still fail Zod validation after 1 retry route to a manual triage queue with the raw attachment and error note, triggering SLA alerts.
- **How reviewer corrections improve the system**: approved reviewer overrides feed verified cross-references, resolve duplicate/stale xref entries, expand deterministic unit synonyms, link customer history for `"same as last order"` lines, and grow the regression eval set for threshold tuning.
- **Two-week roadmap**:
  1. **Week 1**: add multimodal OCR for handwritten/scanned RFQs (behind confidence flags), resolve the 3 matcher gaps surfaced by evaluation (description fallback when an unmatched competitor PN includes a description, relative-reference resolution, and `PAIL`/description scoring tuning), and add deterministic `customer_id` matching against `customers.csv`.
  2. **Week 2**: migrate extraction to Vertex AI `us-central1` with backoff/DLQ/OpenTelemetry, build a lightweight side-by-side Review UI with override logging, expand the labeled set to 50–100 RFQs, and gate CI on `wrong_lines_skip_review = 0`.