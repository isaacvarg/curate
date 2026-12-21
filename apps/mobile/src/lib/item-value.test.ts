import { defaultVerdict } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { formatItemValue, itemValueSourceChoices } from "./item-value";

describe("formatItemValue", () => {
  it("shows a whole value on a star scale as stars, like a Verdict", () => {
    expect(formatItemValue(defaultVerdict.scale, { unit: 0.75, display: 4 })).toBe("★★★★☆");
  });

  it("shows an average between stars as a number out of the maximum, to one decimal", () => {
    expect(formatItemValue(defaultVerdict.scale, { unit: 2 / 3, display: 1 + 4 * (2 / 3) })).toBe("3.7/5");
  });

  it("shows one decimal more than the scale's step on other numeric scales", () => {
    const halves = { kind: "numeric", min: 0, max: 10, step: 0.5 } as const;

    expect(formatItemValue(halves, { unit: 0.7234, display: 7.234 })).toBe("7.23/10");
    expect(formatItemValue(halves, { unit: 0.75, display: 7.5 })).toBe("7.5/10");
  });

  it("shows the label on a label scale", () => {
    expect(formatItemValue({ kind: "labels", labels: ["Meh", "Fun"] }, { unit: 1, display: "Fun" })).toBe("Fun");
  });
});

describe("itemValueSourceChoices", () => {
  it("offers all six sources, the default first", () => {
    expect(itemValueSourceChoices.map((c) => c.value)).toEqual([
      "overallThenSessionAverage",
      "overall",
      "sessionAverage",
      "latestSession",
      "participantAverage",
      "childAverage",
    ]);
  });
});
