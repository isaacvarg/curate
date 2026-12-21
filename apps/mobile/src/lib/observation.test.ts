import type { ObservationConfig } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { describeObservation, parseObservationDraft, toObservationDraft } from "./observation";

describe("parseObservationDraft", () => {
  it("reads free text", () => {
    expect(parseObservationDraft(toObservationDraft())).toEqual({ config: { type: "text" } });
  });

  it("reads a choice's options, keeping saved ids and dropping blank rows", () => {
    const draft = {
      ...toObservationDraft(),
      type: "multipleChoice" as const,
      options: [{ id: "vanilla", label: "Vanilla pod" }, { label: "  " }, { label: "Smoke" }],
    };

    expect(parseObservationDraft(draft)).toEqual({
      config: { type: "multipleChoice", options: [{ id: "vanilla", label: "Vanilla pod" }, { label: "Smoke" }] },
    });
  });

  it("refuses a choice with no options", () => {
    const draft = { ...toObservationDraft(), type: "singleChoice" as const, options: [{ label: "" }] };

    expect(parseObservationDraft(draft)).toEqual({ error: "Add at least one option." });
  });

  it("reads a bounded scale", () => {
    const draft = { ...toObservationDraft(), type: "scale" as const, scale: { kind: "numeric" as const, min: "1", max: "5", step: "1" } };

    expect(parseObservationDraft(draft)).toEqual({ config: { type: "scale", scale: { kind: "numeric", min: 1, max: 5, step: 1 } } });
  });

  it("refuses a scale the shared rules reject", () => {
    const draft = { ...toObservationDraft(), type: "scale" as const, scale: { kind: "numeric" as const, min: "5", max: "1", step: "1" } };

    expect(parseObservationDraft(draft)).toEqual({ error: "Minimum must be below maximum." });
  });

  it("round-trips a saved configuration", () => {
    const saved: ObservationConfig = { type: "singleChoice", options: [{ id: "a", label: "Unpeated" }, { id: "b", label: "Peated" }] };

    expect(parseObservationDraft(toObservationDraft(saved))).toEqual({ config: saved });
  });
});

describe("describeObservation", () => {
  it("summarises each type for lists", () => {
    expect(describeObservation({ type: "text" })).toBe("Text");
    expect(describeObservation({ type: "multipleChoice", options: [{ id: "a", label: "Vanilla" }, { id: "b", label: "Oak" }] })).toBe(
      "Multiple choice: Vanilla, Oak",
    );
    expect(describeObservation({ type: "scale", scale: { kind: "numeric", min: 1, max: 5, step: 1 } })).toBe("Scale 1–5");
  });
});
