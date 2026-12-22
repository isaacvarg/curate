import { describe, expect, it } from "vitest";
import type { Field } from "./field";
import type { RatingScale } from "./rating-scale";
import { sessionFormFields } from "./session-form";

const oneToFive: RatingScale = { kind: "numeric", min: 1, max: 5, step: 1 };
const moods: RatingScale = { kind: "labels", labels: ["Meh", "Fun", "Brilliant"] };
const replayability = { name: "Replayability", scale: oneToFive };

// A board game Level's Fields, in their order.
const players: Field = { id: "players", kind: "attribute", name: "Players", position: 0, config: { type: "number" } };
const theme: Field = { id: "theme", kind: "rating", form: "overall", name: "Theme", position: 1, scale: oneToFive };
const tension: Field = { id: "tension", kind: "rating", form: "session", name: "Tension", position: 2, scale: moods };
const notes: Field = { id: "notes", kind: "observation", form: "session", name: "Notes", position: 3, config: { type: "text" } };
const art: Field = { id: "art", kind: "rating", form: "overall", name: "Art", position: 4, scale: oneToFive };
const fields = [players, theme, tension, notes, art];

describe("sessionFormFields", () => {
  it("asks the Overall Verdict, the overall Rating fields and the Observations when the same as Overall", () => {
    const level = { overallVerdict: replayability, sessionForm: { mode: "sameAsOverall" } } as const;

    expect(sessionFormFields(level, fields)).toEqual({
      verdict: replayability,
      ratingFields: [theme, art],
      observations: [notes],
    });
  });

  it("asks the Session Verdict, the session Rating fields and the Observations with its own form", () => {
    const funTonight = { name: "Fun tonight", scale: moods };
    const level = { overallVerdict: replayability, sessionForm: { mode: "own", verdict: funTonight } } as const;

    expect(sessionFormFields(level, fields)).toEqual({
      verdict: funTonight,
      ratingFields: [tension],
      observations: [notes],
    });
  });
});
