import { describe, expect, it } from "bun:test";

import { calculateFormatIntersectionStats } from "./intersections";

describe("calculateFormatIntersectionStats", () => {
  it("matches NFC for own examples and intersections but reports the original text", () => {
    const example = "lu\u0301c";
    const formats = [
      { filePath: "a.txt", regex: "^lúc$", examples: [example] },
      { filePath: "b.txt", regex: "^lúc$", examples: [example] },
    ];
    const stats = calculateFormatIntersectionStats(formats);
    expect(stats.get("a.txt")).toMatchObject({
      ownMatchedExamples: 1,
      intersectingExamples: [{ filePath: "b.txt", example }],
      ownUnmatchedExamples: [],
    });
    expect(formats[0]?.examples).toEqual([example]);
  });
  it("counts own examples and intersections with other formats", () => {
    const stats = calculateFormatIntersectionStats([
      {
        filePath: "src/Bank/formats/a.txt",
        regex: "^PAY (\\d+)$",
        examples: ["PAY 100", "PAY 200", "OTHER"],
      },
      {
        filePath: "src/Bank/formats/b.txt",
        regex: "^REFUND (\\d+)$",
        examples: ["PAY 300", "REFUND 50"],
      },
      {
        filePath: "src/Bank/formats/c.txt",
        regex: "^CARD (\\d+)$",
        examples: ["CARD 1"],
      },
    ]);

    expect(stats.get("src/Bank/formats/a.txt")).toEqual({
      filePath: "src/Bank/formats/a.txt",
      totalExamples: 3,
      ownMatchedExamples: 2,
      intersectingOtherFormats: 1,
      intersectingFormatPaths: ["src/Bank/formats/b.txt"],
      intersectingExamples: [
        { filePath: "src/Bank/formats/b.txt", example: "PAY 300" },
      ],
      ownUnmatchedExamples: ["OTHER"],
    });
    expect(stats.get("src/Bank/formats/b.txt")).toEqual({
      filePath: "src/Bank/formats/b.txt",
      totalExamples: 2,
      ownMatchedExamples: 1,
      intersectingOtherFormats: 0,
      intersectingFormatPaths: [],
      intersectingExamples: [],
      ownUnmatchedExamples: ["PAY 300"],
    });
    expect(stats.get("src/Bank/formats/c.txt")).toEqual({
      filePath: "src/Bank/formats/c.txt",
      totalExamples: 1,
      ownMatchedExamples: 1,
      intersectingOtherFormats: 0,
      intersectingFormatPaths: [],
      intersectingExamples: [],
      ownUnmatchedExamples: [],
    });
  });

  it("returns zeros for missing or invalid regex", () => {
    const stats = calculateFormatIntersectionStats([
      {
        filePath: "src/Bank/formats/empty.txt",
        regex: "",
        examples: ["PAY 100"],
      },
      {
        filePath: "src/Bank/formats/invalid.txt",
        regex: "[broken",
        examples: ["PAY 200"],
      },
    ]);

    expect(stats.get("src/Bank/formats/empty.txt")).toEqual({
      filePath: "src/Bank/formats/empty.txt",
      totalExamples: 1,
      ownMatchedExamples: 0,
      intersectingOtherFormats: 0,
      intersectingFormatPaths: [],
      intersectingExamples: [],
      ownUnmatchedExamples: ["PAY 100"],
    });
    expect(stats.get("src/Bank/formats/invalid.txt")).toEqual({
      filePath: "src/Bank/formats/invalid.txt",
      totalExamples: 1,
      ownMatchedExamples: 0,
      intersectingOtherFormats: 0,
      intersectingFormatPaths: [],
      intersectingExamples: [],
      ownUnmatchedExamples: ["PAY 200"],
    });
  });
});
