import { describe, expect, it } from "vitest";
import { parseAiObject } from "@/lib/ai";

describe("parseAiObject", () => {
  it("returns a plain object reply", () => {
    expect(parseAiObject('{"title":"PM"}')).toEqual({ title: "PM" });
  });

  it.each(["null", "[]", '"text"', "42", "not json"])(
    "rejects a non-object reply: %s",
    (content) => {
      expect(() => parseAiObject(content)).toThrow("unexpected response");
    },
  );
});
