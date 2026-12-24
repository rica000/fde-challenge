import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Catalog } from "../src/catalog.ts";
import { matchLine, matchRfq, normalizeUnit } from "../src/match.ts";
import type { LlmLine } from "../src/schema.ts";

function makeLine(overrides: Partial<LlmLine>): LlmLine {
  return {
    line: 1,
    as_written: "sample item",
    quantity: 1,
    unit: "EA",
    match_method: null,
    confidence: null,
    needs_review: false,
    flags: [],
    note: null,
    ...overrides,
  };
}

const fakeCatalog: Catalog = {
  products: [
    {
      part_number: "RL100001",
      description: "Deep groove ball bearing 6299-2RS rubber sealed",
      category: "Bearings",
      unit: "EA",
      status: "active",
      replaced_by: null,
      primary_warehouse: "DAL",
    },
    {
      part_number: "RL100002",
      description: "Hex bolt 7/8-9 x 3 in grade 8 steel",
      category: "Fasteners",
      unit: "BX",
      status: "active",
      replaced_by: null,
      primary_warehouse: "ATL",
    },
    {
      part_number: "RL100003",
      description: "Hydraulic elbow 90 deg steel discontinued",
      category: "Hydraulics",
      unit: "EA",
      status: "discontinued",
      replaced_by: "RL100004",
      primary_warehouse: "PHX",
    },
    {
      part_number: "RL100004",
      description: "Hydraulic elbow 90 deg stainless replacement",
      category: "Hydraulics",
      unit: "EA",
      status: "active",
      replaced_by: null,
      primary_warehouse: "PHX",
    },
    {
      part_number: "RL100005",
      description: "V-belt Z99 industrial drive belt",
      category: "Power Transmission",
      unit: "EA",
      status: "active",
      replaced_by: null,
      primary_warehouse: "DAL",
    },
    {
      part_number: "RL100006",
      description: "V-belt Z98 industrial drive belt",
      category: "Power Transmission",
      unit: "EA",
      status: "active",
      replaced_by: null,
      primary_warehouse: "DAL",
    },
  ],
  crossReferences: [
    {
      competitor: "Fake Supply",
      competitor_part_number: "NF-000111",
      ridgeline_part_number: "RL100001",
      notes: "dup? confirm with ops",
      last_verified: "2025-01-01",
    },
    {
      competitor: "Fake Supply",
      competitor_part_number: "NF-000111",
      ridgeline_part_number: "RL100005",
      notes: null,
      last_verified: "2025-01-01",
    },
    {
      competitor: "Fake Supply",
      competitor_part_number: "APX-OLD-90",
      ridgeline_part_number: "RL100003",
      notes: "pkg qty differs",
      last_verified: null,
    },
  ],
  customers: [],
};

describe("matchLine", () => {
  it("matches valid RL part number and rejects unknown RL part number", () => {
    const valid = matchLine(
      makeLine({ as_written: "RL100001 x 5", unit: "ea" }),
      fakeCatalog,
    );
    assert.equal(valid.ridgeline_part_number, "RL100001");
    assert.equal(valid.match_method, "ridgeline_part_number");
    assert.equal(valid.unit, "EA");
    assert.equal(valid.confidence, 1);
    assert.equal(valid.needs_review, false);

    const missing = matchLine(
      makeLine({ as_written: "RL999999 x 2", unit: "ea" }),
      fakeCatalog,
    );
    assert.equal(missing.ridgeline_part_number, null);
    assert.equal(missing.match_method, null);
    assert.equal(missing.confidence, 0);
    assert.equal(missing.needs_review, true);
    assert.ok(missing.flags.includes("unknown_ridgeline_part_number"));
  });

  it("handles duplicate cross-reference as empty and flags unverified discontinued replacement", () => {
    const dup = matchLine(
      makeLine({ as_written: "NF-000111 x 4" }),
      fakeCatalog,
    );
    assert.equal(dup.ridgeline_part_number, null);
    assert.equal(dup.match_method, null);
    assert.equal(dup.needs_review, true);
    assert.ok(dup.flags.includes("ambiguous_cross_reference"));

    const replaced = matchLine(
      makeLine({ as_written: "APX-OLD-90 x 2" }),
      fakeCatalog,
    );
    assert.equal(replaced.ridgeline_part_number, "RL100004");
    assert.equal(replaced.match_method, "cross_reference");
    assert.equal(replaced.needs_review, true);
    assert.ok(replaced.flags.includes("xref_pkg_qty_differs"));
    assert.ok(replaced.flags.includes("xref_unverified"));
    assert.ok(replaced.flags.includes("discontinued_replaced"));
  });

  it("maps units to catalog codes and preserves customer unit on mismatch", () => {
    assert.equal(normalizeUnit("boxes"), "BX");
    assert.equal(normalizeUnit("each"), "EA");

    const okUnit = matchLine(
      makeLine({ as_written: "RL100002 x 3", unit: "boxes" }),
      fakeCatalog,
    );
    assert.equal(okUnit.unit, "BX");
    assert.equal(okUnit.flags.includes("unit_mismatch"), false);

    const diffUnit = matchLine(
      makeLine({ as_written: "RL100002 x 3", unit: "cases" }),
      fakeCatalog,
    );
    assert.equal(diffUnit.unit, "cases");
    assert.equal(diffUnit.needs_review, true);
    assert.ok(diffUnit.flags.includes("unit_mismatch"));
  });

  it("matches unique description and refuses ambiguous tie", () => {
    const unique = matchLine(
      makeLine({ as_written: "deep groove ball bearing 6299-2RS rubber sealed" }),
      fakeCatalog,
    );
    assert.equal(unique.ridgeline_part_number, "RL100001");
    assert.equal(unique.match_method, "description");
    assert.ok((unique.confidence ?? 0) > 0.5);

    const tie = matchLine(
      makeLine({ as_written: "industrial drive belt v-belt" }),
      fakeCatalog,
    );
    assert.equal(tie.ridgeline_part_number, null);
    assert.equal(tie.match_method, null);
    assert.equal(tie.needs_review, true);
    assert.ok(tie.flags.includes("ambiguous_description_match"));
  });

  it("falls back to description on unmatched competitor PN when description is present", () => {
    const fallback = matchLine(
      makeLine({
        as_written: "APX-ZZ-9999 deep groove ball bearing 6299-2RS rubber sealed",
      }),
      fakeCatalog,
    );
    assert.equal(fallback.ridgeline_part_number, "RL100001");
    assert.equal(fallback.match_method, "description");
    assert.equal(fallback.needs_review, true);
    assert.ok(fallback.flags.includes("cross_reference_not_found"));
    assert.ok(fallback.flags.includes("xref_miss_desc_fallback"));
  });

  it("resolves relative references against the previous line while keeping review flag", () => {
    const valveCatalog: Catalog = {
      products: [
        {
          part_number: "RL200001",
          description: "Brass gate valve 1 in full port",
          category: "Valves",
          unit: "EA",
          status: "active",
          replaced_by: null,
          primary_warehouse: "DAL",
        },
        {
          part_number: "RL200002",
          description: "Brass gate valve 1/2 in full port",
          category: "Valves",
          unit: "EA",
          status: "active",
          replaced_by: null,
          primary_warehouse: "DAL",
        },
      ],
      crossReferences: [],
      customers: [],
    };
    const matched = matchRfq(
      {
        rfq_id: "fake_rfq",
        customer_id: null,
        lines: [
          makeLine({ line: 1, as_written: 'NF-123456 1" brass gate valve FP' }),
          makeLine({ line: 2, as_written: 'same as above but 1/2"' }),
        ],
      },
      valveCatalog,
    );
    assert.equal(matched.lines[1]?.ridgeline_part_number, "RL200002");
    assert.equal(matched.lines[1]?.match_method, "description");
    assert.equal(matched.lines[1]?.needs_review, true);
    assert.ok(matched.lines[1]?.flags.includes("relative_reference"));
  });
});
