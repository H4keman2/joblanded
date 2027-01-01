import { describe, expect, it } from "vitest";
import {
  buildSections,
  normalizePostingIndexes,
  splitPostings,
  splitPostingsDetailed,
} from "./postings.functions";

const LONG_ENOUGH = "x".repeat(60);

describe("splitPostings", () => {
  it("splits on a dashed separator line", () => {
    const text = [`First posting. ${LONG_ENOUGH}`, "---", `Second posting. ${LONG_ENOUGH}`].join(
      "\n",
    );
    const result = splitPostings(text);
    expect(result).toHaveLength(2);
    expect(result[0]).toContain("First posting");
    expect(result[1]).toContain("Second posting");
  });

  it("falls back to blank-line separation when there's no dashed separator", () => {
    const text = [`First posting. ${LONG_ENOUGH}`, "", "", `Second posting. ${LONG_ENOUGH}`].join(
      "\n",
    );
    const result = splitPostings(text);
    expect(result).toHaveLength(2);
  });

  it("drops fragments shorter than the minimum length", () => {
    const text = [`Real posting. ${LONG_ENOUGH}`, "---", "too short"].join("\n");
    const result = splitPostings(text);
    expect(result).toHaveLength(1);
  });

  it("caps the number of postings returned", () => {
    const many = Array.from({ length: 12 }, (_, i) => `Posting ${i}. ${LONG_ENOUGH}`).join(
      "\n---\n",
    );
    const result = splitPostings(many);
    expect(result.length).toBeLessThanOrEqual(8);
  });

  it("returns nothing for input with no postings of usable length", () => {
    expect(splitPostings("too short\n\n\nalso short")).toEqual([]);
  });
  it("reports how many postings fell past the cap", () => {
    const many = Array.from({ length: 12 }, (_, i) => `Posting ${i}. ${LONG_ENOUGH}`).join(
      "\n---\n",
    );
    const { postings, dropped } = splitPostingsDetailed(many);
    expect(postings).toHaveLength(8);
    expect(dropped).toBe(4);
    expect(splitPostingsDetailed(`Only one. ${LONG_ENOUGH}`).dropped).toBe(0);
  });
});

describe("normalizePostingIndexes", () => {
  it("keeps valid unique indexes, including a shuffled order", () => {
    expect(normalizePostingIndexes([2, 0, 1], 3)).toEqual([2, 0, 1]);
  });

  it("reassigns duplicates, out-of-range, fractional, and non-number indexes", () => {
    expect(normalizePostingIndexes([0, 0, 99], 3)).toEqual([0, 1, 2]);
    expect(normalizePostingIndexes([1.5, "0", null], 3)).toEqual([0, 1, 2]);
    expect(normalizePostingIndexes([-1, 1], 2)).toEqual([0, 1]);
  });

  it("falls back to the smallest unused slot when the row position is taken", () => {
    expect(normalizePostingIndexes([1, 1], 2)).toEqual([1, 0]);
  });
});

describe("buildSections education", () => {
  it("survives null and malformed education entries in stored parsed_json", () => {
    const sections = buildSections(
      {
        education: [
          null,
          "not an object",
          { degree: "BS", school: "UTampa", year: 2017 },
          { degree: { nested: true }, school: "LSU", year: null },
        ],
      },
      "raw resume text",
    );
    const education = sections.find((s) => s.name === "Education");
    expect(education?.content).toBe("BS · UTampa · 2017\nLSU");
  });
});
