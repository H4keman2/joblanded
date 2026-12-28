import { describe, expect, it } from "vitest";
import {
  addJobInput,
  containsToken,
  scoreAgainstResume,
  titleWordsFrom,
  dedupeSkills,
  draftMatchScore,
  preTailorFit,
} from "./jobs.functions";

describe("containsToken", () => {
  it("matches a whole-word occurrence", () => {
    expect(containsToken("senior product manager", "product")).toBe(true);
  });

  it("does not false-positive match a short token as a substring", () => {
    // "ai" inside "training"/"maintain" used to flood matches before this
    // word-boundary check existed.
    expect(containsToken("we offer training and career growth", "ai")).toBe(false);
    expect(containsToken("please maintain the codebase", "ai")).toBe(false);
  });

  it("matches a short token at a real word boundary", () => {
    expect(containsToken("experience with ai and ml tooling", "ai")).toBe(true);
  });

  it("returns false for an empty token", () => {
    expect(containsToken("anything", "")).toBe(false);
  });
});

describe("titleWordsFrom", () => {
  it("extracts meaningful words and drops short filler words", () => {
    const words = titleWordsFrom(["Senior Product Manager"]);
    expect(words.has("product")).toBe(true);
    expect(words.has("manager")).toBe(true);
    expect(words.has("senior")).toBe(false); // filtered filler word
  });
});

describe("dedupeSkills", () => {
  it("removes case/whitespace-insensitive duplicates", () => {
    expect(dedupeSkills(["Python", "python", " PYTHON ", "SQL"])).toEqual(["Python", "SQL"]);
  });
});

describe("scoreAgainstResume", () => {
  it("returns null fit when there's nothing to compare against", () => {
    const { fit, matched } = scoreAgainstResume("some job text", "Some Title", [], new Set());
    expect(fit).toBeNull();
    expect(matched).toEqual([]);
  });

  it("scores higher when more skills overlap", () => {
    const skills = ["python", "sql", "product management"];
    const titleWords = titleWordsFrom(["Product Manager"]);

    const strong = scoreAgainstResume(
      "Looking for a product manager skilled in python, sql and product management.",
      "Product Manager",
      skills,
      titleWords,
    );
    const weak = scoreAgainstResume(
      "Looking for a warehouse associate.",
      "Warehouse Associate",
      skills,
      titleWords,
    );

    expect(strong.fit).not.toBeNull();
    expect(weak.fit ?? 0).toBeLessThan(strong.fit ?? 0);
  });

  it("caps fit at 100", () => {
    const skills = ["python"];
    const titleWords = titleWordsFrom(["Python Developer"]);
    const { fit } = scoreAgainstResume(
      "Python developer role, python python python python",
      "Python Developer",
      skills,
      titleWords,
    );
    expect(fit).not.toBeNull();
    expect(fit!).toBeLessThanOrEqual(100);
  });
});

describe("draftMatchScore", () => {
  it("reads the match score out of stored draft JSON", () => {
    expect(draftMatchScore(JSON.stringify({ match: { score: 64.4, note: "x" } }))).toBe(64);
  });

  it("returns null for malformed or score-less content", () => {
    expect(draftMatchScore("not json")).toBeNull();
    expect(draftMatchScore(JSON.stringify({ angle: "No match here" }))).toBeNull();
    expect(draftMatchScore(JSON.stringify({ match: { score: "high" } }))).toBeNull();
  });
});

describe("preTailorFit", () => {
  const job = {
    title: "Product Manager",
    company: "Acme",
    description: "Looking for a product manager skilled in python and sql.",
  };

  it("scores the original resume against the posting", () => {
    const fit = preTailorFit(job, {
      skills: ["python", "sql"],
      titles: ["Product Manager"],
    });
    expect(fit).not.toBeNull();
    expect(fit!).toBeGreaterThan(0);
  });

  it("returns null when the resume has no parsed skills or titles", () => {
    expect(preTailorFit(job, {})).toBeNull();
    expect(preTailorFit(job, null)).toBeNull();
  });
});

describe("addJobInput sourceUrl", () => {
  const description = "x".repeat(90);

  it("accepts http/https posting links and an empty link", () => {
    expect(
      addJobInput.safeParse({ description, sourceUrl: "https://example.com/jobs/1" }).success,
    ).toBe(true);
    expect(addJobInput.safeParse({ description, sourceUrl: "" }).success).toBe(true);
  });

  it("truncates an oversized posting instead of rejecting it", () => {
    const parsed = addJobInput.parse({ description: "x".repeat(50_000), sourceUrl: "" });
    expect(parsed.description).toHaveLength(30_000);
  });

  it("rejects non-http schemes that would render as hrefs", () => {
    expect(addJobInput.safeParse({ description, sourceUrl: "javascript:alert(1)" }).success).toBe(
      false,
    );
    expect(
      addJobInput.safeParse({ description, sourceUrl: "data:text/html;base64,PHNjcmlwdD4=" })
        .success,
    ).toBe(false);
  });
});
