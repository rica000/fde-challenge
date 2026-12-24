import type { Catalog, CrossReference, Product } from "./catalog.ts";
import type { LlmLine, LlmRfq, OutputLine, OutputRfq } from "./schema.ts";

const UNIT_MAP: Record<string, string> = {
  ea: "EA",
  each: "EA",
  pc: "EA",
  pcs: "EA",
  piece: "EA",
  pieces: "EA",
  unit: "EA",
  units: "EA",
  bx: "BX",
  box: "BX",
  boxes: "BX",
  cs: "CS",
  case: "CS",
  cases: "CS",
  ft: "FT",
  foot: "FT",
  feet: "FT",
  pk: "PK",
  pkg: "PK",
  pack: "PK",
  packs: "PK",
  package: "PK",
  packages: "PK",
  pr: "PR",
  pair: "PR",
  pairs: "PR",
  rl: "RL",
  roll: "RL",
  rolls: "RL",
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
  "x",
  "qty",
  "ea",
  "each",
  "box",
  "boxes",
  "bx",
  "case",
  "cases",
  "cs",
  "need",
  "same",
  "above",
  "please",
  "quote",
  "equivalent",
  "available",
]);

const ABBREV_MAP: Record<string, string> = {
  hyd: "hydraulic",
  brg: "bearing",
  brgs: "bearing",
  fp: "full port",
  ss: "stainless steel",
  thk: "thickness",
  gal: "gallon",
  deg: "degree",
  gr: "grade",
};

const RIDGELINE_PN_RE = /\bRL\d{6}\b/gi;
const COMPETITOR_PN_RE = /\b(?:APX-[A-Z0-9-]+|NF-\d{4,}|MRD\d{4,})\b/gi;
const RELATIVE_REF_RE = /\bsame\s+(?:as\s+above|spec\s+as\s+line\s*(\d+))\b/i;
const DIMENSION_RE = /\b\d+(?:\s+\d+\/\d+|\/\d+)?(?:\s*(?:"|in\b))?/gi;
const ALPHANUM_SPEC_RE = /^(?=.*[a-z])(?=.*\d)[a-z0-9-]+$/;

const DESC_MIN_SCORE = 0.55;
const DESC_MIN_MARGIN = 0.12;

export function normalizeUnit(unit: string | null): string | null {
  if (unit === null) return null;
  const key = unit.trim().toLowerCase().replace(/\.+$/, "");
  if (!key) return null;
  return UNIT_MAP[key] ?? unit.trim().toUpperCase();
}

export function extractRidgelinePartNumbers(text: string): string[] {
  const matches = text.match(RIDGELINE_PN_RE) ?? [];
  return [...new Set(matches.map((m) => m.toUpperCase()))];
}

export function extractCompetitorPartNumbers(text: string): string[] {
  const matches = text.match(COMPETITOR_PN_RE) ?? [];
  return [...new Set(matches.map((m) => m.toUpperCase()))];
}

export function findCrossReferenceMatches(
  text: string,
  crossReferences: readonly CrossReference[],
): CrossReference[] {
  const upperText = text.toUpperCase();
  const seen = new Set<string>();
  const results: CrossReference[] = [];

  for (const row of crossReferences) {
    const compPn = row.competitor_part_number.trim().toUpperCase();
    if (!compPn) continue;
    const escaped = compPn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![A-Z0-9-])${escaped}(?![A-Z0-9-])`);
    if (re.test(upperText)) {
      const key = `${compPn}::${row.ridgeline_part_number.toUpperCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push(row);
      }
    }
  }

  return results;
}

function tokenize(text: string): string[] {
  const expanded = text
    .toLowerCase()
    .replace(/["""'']/g, " ")
    .replace(/[^a-z0-9./#-]+/g, " ")
    .split(/\s+/)
    .map((tok) => tok.replace(/^[^a-z0-9#]+|[^a-z0-9]+$/g, ""))
    .filter((tok) => tok.length > 0 && !STOP_WORDS.has(tok));

  const out: string[] = [];
  for (const tok of expanded) {
    const mapped = ABBREV_MAP[tok];
    if (mapped) {
      out.push(...mapped.split(" "));
    } else {
      out.push(tok);
    }
  }
  return out;
}

function stemToken(token: string): string {
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("rs") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function isSpecToken(token: string): boolean {
  return ALPHANUM_SPEC_RE.test(token);
}

export function scoreDescriptionMatch(
  query: string,
  description: string,
  quantity?: number | null,
): number {
  let cleanedQuery = query;
  if (quantity !== null && quantity !== undefined) {
    const escapedQty = String(quantity).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Strip explicit quantity+unit phrases and leading counts, never dimensions like `x 2"`.
    cleanedQuery = cleanedQuery
      .replace(
        new RegExp(
          `\\b${escapedQty}\\s*(?:ea|each|pcs?|pieces?|units?|bx|box(?:es)?|cs|cases?|ft|feet|foot|pk|pkg|packs?|packages?|pr|pairs?|rl|rolls?)\\b`,
          "gi",
        ),
        " ",
      )
      .replace(new RegExp(`^\\s*${escapedQty}(?!\\s*(?:"|in\\b|/|x\\b))\\s+`, "i"), " ");
  }

  const qTokens = [...new Set(tokenize(cleanedQuery).map(stemToken))];
  const dTokens = [...new Set(tokenize(description).map(stemToken))];
  if (qTokens.length === 0 || dTokens.length === 0) return 0;

  const dSet = new Set(dTokens);
  let weightedHits = 0;
  let totalWeight = 0;
  let hasSpecTokenHit = false;

  for (const qt of qTokens) {
    const weight = isSpecToken(qt) ? 2 : 1;
    totalWeight += weight;
    if (dSet.has(qt)) {
      weightedHits += weight;
      if (isSpecToken(qt)) hasSpecTokenHit = true;
    }
  }
  if (weightedHits === 0) return 0;

  // Favor covering query tokens (with extra weight on exact alphanumeric spec codes)
  // while keeping precision as a guard against overly broad descriptions.
  const recall = weightedHits / totalWeight;
  const rawHits = qTokens.filter((qt) => dSet.has(qt)).length;
  const precision = rawHits / dTokens.length;
  const specBonus = hasSpecTokenHit ? 0.1 : 0;
  return Number(Math.min(1, 0.75 * recall + 0.25 * precision + specBonus).toFixed(4));
}

function appendNote(existing: string | null, addition: string): string {
  if (!existing || existing.trim().length === 0) return addition;
  return `${existing.trim()}; ${addition}`;
}

function addFlag(flags: string[], flag: string): void {
  if (!flags.includes(flag)) {
    flags.push(flag);
  }
}

function noteToFlag(note: string): string {
  const lower = note.toLowerCase();
  if (lower.includes("pkg qty")) return "xref_pkg_qty_differs";
  if (lower.includes("close sub")) return "xref_close_sub";
  if (lower.includes("check thickness")) return "xref_check_thickness";
  if (lower.includes("dup")) return "ambiguous_cross_reference";
  return "xref_note";
}

function applyProductStatusAndUnit(
  product: Product,
  productByPn: Map<string, Product>,
  customerUnit: string | null,
  flags: string[],
  note: string | null,
): {
  partNumber: string | null;
  unit: string | null;
  note: string | null;
  needsReview: boolean;
  confidenceCap: number;
} {
  let activeProduct: Product | null = product;
  let updatedNote = note;
  let needsReview = false;
  let confidenceCap = 1;

  if (product.status.toLowerCase() === "discontinued") {
    needsReview = true;
    const replacement = product.replaced_by
      ? productByPn.get(product.replaced_by.toUpperCase())
      : undefined;

    if (replacement && replacement.status.toLowerCase() === "active") {
      addFlag(flags, "discontinued_replaced");
      updatedNote = appendNote(
        updatedNote,
        `${product.part_number} discontinued; replaced by ${replacement.part_number}`,
      );
      activeProduct = replacement;
      confidenceCap = Math.min(confidenceCap, 0.8);
    } else {
      addFlag(flags, "discontinued_no_replacement");
      updatedNote = appendNote(
        updatedNote,
        `${product.part_number} is discontinued with no active replacement`,
      );
      activeProduct = null;
      confidenceCap = 0;
    }
  }

  let outputUnit = customerUnit;
  if (activeProduct && customerUnit !== null) {
    const mapped = normalizeUnit(customerUnit);
    if (mapped && mapped !== activeProduct.unit.toUpperCase()) {
      outputUnit = customerUnit;
      addFlag(flags, "unit_mismatch");
      updatedNote = appendNote(
        updatedNote,
        `Customer unit "${customerUnit}" differs from catalog unit "${activeProduct.unit}"`,
      );
      needsReview = true;
      confidenceCap = Math.min(confidenceCap, 0.85);
    } else if (mapped) {
      outputUnit = mapped;
    }
  }

  return {
    partNumber: activeProduct ? activeProduct.part_number : null,
    unit: outputUnit,
    note: updatedNote,
    needsReview,
    confidenceCap,
  };
}

/**
 * Deterministically matches one extracted line against the catalog.
 * Priority: ridgeline_part_number -> cross_reference -> description.
 * Principle: an empty answer with a flag beats a wrong part number.
 */
export function matchLine(line: LlmLine, catalog: Catalog): OutputLine {
  const productByPn = new Map<string, Product>();
  for (const product of catalog.products) {
    productByPn.set(product.part_number.toUpperCase(), product);
  }

  const flags = [...line.flags];
  let note = line.note;
  let needsReview = line.needs_review;
  const normalizedCustomerUnit = normalizeUnit(line.unit);

  // 1. Direct Ridgeline part number (RL + 6 digits), must exist in products.csv
  const rlCandidates = extractRidgelinePartNumbers(line.as_written);
  if (rlCandidates.length > 1) {
    addFlag(flags, "multiple_ridgeline_part_numbers");
    note = appendNote(note, `Multiple RL part numbers found: ${rlCandidates.join(", ")}`);
    return {
      ...line,
      unit: normalizedCustomerUnit,
      ridgeline_part_number: null,
      match_method: null,
      confidence: 0,
      needs_review: true,
      flags,
      note,
    };
  }
  if (rlCandidates.length === 1) {
    const pn = rlCandidates[0]!;
    const product = productByPn.get(pn);
    if (!product) {
      addFlag(flags, "unknown_ridgeline_part_number");
      note = appendNote(note, `${pn} not found in products catalog`);
      return {
        ...line,
        unit: normalizedCustomerUnit,
        ridgeline_part_number: null,
        match_method: null,
        confidence: 0,
        needs_review: true,
        flags,
        note,
      };
    }

    const resolved = applyProductStatusAndUnit(
      product,
      productByPn,
      line.unit,
      flags,
      note,
    );
    return {
      ...line,
      unit: resolved.unit,
      ridgeline_part_number: resolved.partNumber,
      match_method: resolved.partNumber ? "ridgeline_part_number" : null,
      confidence: resolved.partNumber ? Math.min(1, resolved.confidenceCap) : 0,
      needs_review: needsReview || resolved.needsReview,
      flags,
      note: resolved.note,
    };
  }

  // 2. Competitor cross-reference
  const xrefMatches = findCrossReferenceMatches(
    line.as_written,
    catalog.crossReferences,
  );
  if (xrefMatches.length > 0) {
    const uniqueTargets = [
      ...new Set(xrefMatches.map((x) => x.ridgeline_part_number.toUpperCase())),
    ];
    const hasDupNote = xrefMatches.some((x) =>
      (x.notes ?? "").toLowerCase().includes("dup"),
    );

    if (uniqueTargets.length > 1 || hasDupNote) {
      addFlag(flags, "ambiguous_cross_reference");
      note = appendNote(
        note,
        `Ambiguous cross-reference targets: ${uniqueTargets.join(", ")}`,
      );
      return {
        ...line,
        unit: normalizedCustomerUnit,
        ridgeline_part_number: null,
        match_method: null,
        confidence: 0,
        needs_review: true,
        flags,
        note,
      };
    }

    const xref = xrefMatches[0]!;
    const targetPn = xref.ridgeline_part_number.toUpperCase();
    const product = productByPn.get(targetPn);
    if (!product) {
      addFlag(flags, "xref_target_missing");
      note = appendNote(
        note,
        `Cross-reference ${xref.competitor_part_number} points to missing part ${targetPn}`,
      );
      return {
        ...line,
        unit: normalizedCustomerUnit,
        ridgeline_part_number: null,
        match_method: null,
        confidence: 0,
        needs_review: true,
        flags,
        note,
      };
    }

    let confidence = 0.95;
    if (xref.notes) {
      addFlag(flags, noteToFlag(xref.notes));
      note = appendNote(note, `xref note: ${xref.notes}`);
      needsReview = true;
      confidence = Math.min(confidence, 0.75);
    }
    if (!xref.last_verified) {
      addFlag(flags, "xref_unverified");
      note = appendNote(note, "xref missing last_verified date");
      needsReview = true;
      confidence = Math.min(confidence, 0.7);
    }

    const resolved = applyProductStatusAndUnit(
      product,
      productByPn,
      line.unit,
      flags,
      note,
    );
    return {
      ...line,
      unit: resolved.unit,
      ridgeline_part_number: resolved.partNumber,
      match_method: resolved.partNumber ? "cross_reference" : null,
      confidence: resolved.partNumber
        ? Math.min(confidence, resolved.confidenceCap)
        : 0,
      needs_review: needsReview || resolved.needsReview,
      flags,
      note: resolved.note,
    };
  }

  // If an explicit competitor-style part number was present but absent from cross_reference.csv,
  // still attempt a strictly flagged description fallback when descriptive text remains.
  let descQuery = line.as_written;
  let hadUnmatchedCompPn = false;
  const unmatchedCompPns = extractCompetitorPartNumbers(line.as_written);
  if (unmatchedCompPns.length > 0) {
    hadUnmatchedCompPn = true;
    needsReview = true;
    addFlag(flags, "cross_reference_not_found");
    note = appendNote(
      note,
      `Competitor part not in cross-reference: ${unmatchedCompPns.join(", ")}`,
    );
    descQuery = line.as_written.replace(COMPETITOR_PN_RE, " ").trim();
    if (tokenize(descQuery).length < 2) {
      return {
        ...line,
        unit: normalizedCustomerUnit,
        ridgeline_part_number: null,
        match_method: null,
        confidence: 0,
        needs_review: true,
        flags,
        note,
      };
    }
  }

  // 3. Deterministic description match
  const scored = catalog.products
    .map((product) => ({
      product,
      score: scoreDescriptionMatch(descQuery, product.description, line.quantity),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  const best = scored[0];
  const second = scored[1];

  if (!best || best.score < DESC_MIN_SCORE) {
    addFlag(flags, "no_match");
    return {
      ...line,
      unit: normalizedCustomerUnit,
      ridgeline_part_number: null,
      match_method: null,
      confidence: best ? best.score : 0,
      needs_review: true,
      flags,
      note,
    };
  }

  if (second && best.score - second.score < DESC_MIN_MARGIN) {
    addFlag(flags, "ambiguous_description_match");
    note = appendNote(
      note,
      `Close description candidates: ${best.product.part_number} (${best.score}), ${second.product.part_number} (${second.score})`,
    );
    return {
      ...line,
      unit: normalizedCustomerUnit,
      ridgeline_part_number: null,
      match_method: null,
      confidence: best.score,
      needs_review: true,
      flags,
      note,
    };
  }

  if (hadUnmatchedCompPn) {
    addFlag(flags, "xref_miss_desc_fallback");
  }
  const descConfidence = Number(
    Math.min(hadUnmatchedCompPn ? 0.8 : 0.85, best.score).toFixed(2),
  );
  const resolved = applyProductStatusAndUnit(
    best.product,
    productByPn,
    line.unit,
    flags,
    note,
  );
  return {
    ...line,
    unit: resolved.unit,
    ridgeline_part_number: resolved.partNumber,
    match_method: resolved.partNumber ? "description" : null,
    confidence: resolved.partNumber
      ? Math.min(descConfidence, resolved.confidenceCap)
      : 0,
    needs_review: needsReview || resolved.needsReview || descConfidence < 0.8,
    flags,
    note: resolved.note,
  };
}

function stripPartNumbers(text: string): string {
  return text
    .replace(RIDGELINE_PN_RE, " ")
    .replace(COMPETITOR_PN_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveRelativeReferenceQuery(
  line: LlmLine,
  previousLines: readonly LlmLine[],
): string | null {
  if (previousLines.length === 0) return null;
  // Only resolve explicit intra-RFQ line references, never "last order" / "previous order".
  const match = line.as_written.match(RELATIVE_REF_RE);
  if (!match) return null;

  const refLineNum = match?.[1] ? Number.parseInt(match[1], 10) : null;
  const refLine =
    refLineNum !== null
      ? previousLines.find((l) => l.line === refLineNum)
      : previousLines[previousLines.length - 1];
  if (!refLine) return null;

  const baseDesc = stripPartNumbers(refLine.as_written);
  if (!baseDesc) return null;

  // Replace the dimension in the referenced line with any override stated after "but".
  const butParts = line.as_written.split(/\bbut\b/i);
  const overridePart = butParts.length > 1 ? butParts[1]!.trim() : "";
  const overrideDim = overridePart.match(DIMENSION_RE)?.[0]?.trim();

  if (overrideDim && DIMENSION_RE.test(baseDesc)) {
    DIMENSION_RE.lastIndex = 0;
    return baseDesc.replace(DIMENSION_RE, overrideDim).replace(/\s+/g, " ").trim();
  }
  DIMENSION_RE.lastIndex = 0;
  return overridePart ? `${baseDesc} ${overridePart}`.trim() : baseDesc;
}

export function matchRfq(rfq: LlmRfq, catalog: Catalog): OutputRfq {
  const matchedLines: OutputLine[] = [];

  for (let i = 0; i < rfq.lines.length; i++) {
    const line = rfq.lines[i]!;
    const resolvedQuery = resolveRelativeReferenceQuery(
      line,
      rfq.lines.slice(0, i),
    );

    if (resolvedQuery) {
      const synthetic: LlmLine = {
        ...line,
        as_written: resolvedQuery,
        needs_review: true,
        flags: line.flags.includes("relative_reference")
          ? line.flags
          : [...line.flags, "relative_reference"],
        note: appendNote(line.note, `Resolved relative ref as: "${resolvedQuery}"`),
      };
      const matched = matchLine(synthetic, catalog);
      matchedLines.push({
        ...matched,
        as_written: line.as_written,
        needs_review: true,
      });
    } else {
      matchedLines.push(matchLine(line, catalog));
    }
  }

  return {
    rfq_id: rfq.rfq_id,
    customer_id: rfq.customer_id,
    lines: matchedLines,
  };
}
