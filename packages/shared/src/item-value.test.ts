import { describe, expect, it } from "vitest";
import { childAverageShare, type ItemValueChild, type ItemValueInput, type ItemValueSession, itemValue } from "./item-value";
import type { RatingScale } from "./rating-scale";

const oneToFive: RatingScale = { kind: "numeric", min: 1, max: 5, step: 1 };
const zeroToTen: RatingScale = { kind: "numeric", min: 0, max: 10, step: 0.5 };
const moods: RatingScale = { kind: "labels", labels: ["Meh", "Fun", "Brilliant"] };

// An Item at a Level whose Overall and Session Verdicts are both 1–5, with no
// ratings yet and no Level below.
function item(overrides: Partial<ItemValueInput> = {}): ItemValueInput {
  return {
    verdictScale: oneToFive,
    sessionVerdictScale: oneToFive,
    overallVerdict: null,
    sessions: [],
    children: null,
    ...overrides,
  };
}

let sessionCount = 0;

// A Session on 2026-12-19 with no time, logged in creation order.
function session(verdicts: ItemValueSession["verdicts"], overrides: Partial<ItemValueSession> = {}): ItemValueSession {
  sessionCount += 1;
  return {
    id: `session-${String(sessionCount).padStart(3, "0")}`,
    occurredOn: "2026-12-19",
    occurredAt: null,
    loggedAt: `2026-12-19T20:00:${String(sessionCount % 60).padStart(2, "0")}.000Z`,
    used: false,
    verdicts,
    ...overrides,
  };
}

const mine = (verdict: number | string) => ({ mine: true, verdict });
const theirs = (verdict: number | string) => ({ mine: false, verdict });

describe("itemValue, Overall Verdict then Session average (the default)", () => {
  it("is the Overall Verdict when I have one, ignoring Sessions", () => {
    const wingspan = item({ overallVerdict: 4, sessions: [session([mine(2)])] });

    expect(itemValue("overallThenSessionAverage", wingspan)).toEqual({ unit: 0.75, display: 4 });
  });

  it("falls back to my Session average, converted from the Session Verdict's scale via 0–1", () => {
    // Session Verdicts 0–10: 5 and 10 are 0.5 and 1, averaging 0.75, which is 4 on 1–5.
    const wingspan = item({
      sessionVerdictScale: zeroToTen,
      sessions: [session([mine(5), theirs(0)]), session([mine(10)])],
    });

    expect(itemValue("overallThenSessionAverage", wingspan)).toEqual({ unit: 0.75, display: 4 });
  });

  it("falls back when my Overall Rating has Rating fields but no Verdict", () => {
    const wingspan = item({ overallVerdict: null, sessions: [session([mine(2)])] });

    expect(itemValue("overallThenSessionAverage", wingspan)).toEqual({ unit: 0.25, display: 2 });
  });

  it("is unrated with no Overall Verdict and none of my Session Verdicts", () => {
    const wingspan = item({ sessions: [session([theirs(5)]), session([])] });

    expect(itemValue("overallThenSessionAverage", wingspan)).toBeNull();
  });
});

describe("itemValue, Overall Verdict only", () => {
  it("is the Overall Verdict", () => {
    expect(itemValue("overall", item({ overallVerdict: 2 }))).toEqual({ unit: 0.25, display: 2 });
  });

  it("is unrated without one, however many Sessions I logged", () => {
    const wingspan = item({ sessions: [session([mine(5)])] });

    expect(itemValue("overall", wingspan)).toBeNull();
  });
});

describe("itemValue, Session average", () => {
  it("averages my own Session Verdicts only, ignoring my Overall Verdict", () => {
    const wingspan = item({
      overallVerdict: 1,
      sessions: [session([mine(2), theirs(5)]), session([theirs(1)]), session([mine(4)])],
    });

    expect(itemValue("sessionAverage", wingspan)).toEqual({ unit: 0.5, display: 3 });
  });

  it("is unrated without any of my Session Verdicts, with no fallback to the Overall Verdict", () => {
    const wingspan = item({ overallVerdict: 5, sessions: [session([theirs(5)])] });

    expect(itemValue("sessionAverage", wingspan)).toBeNull();
  });
});

describe("itemValue, Participant average", () => {
  it("averages every Participant's Session Verdicts, Guests included", () => {
    // 2, 5 and 2 on 1–5 are 0.25, 1 and 0.25: averaging 0.5.
    const wingspan = item({
      overallVerdict: 5,
      sessions: [session([mine(2), theirs(5)]), session([theirs(2)])],
    });

    expect(itemValue("participantAverage", wingspan)).toEqual({ unit: 0.5, display: 3 });
  });

  it("is unrated when nobody recorded a Session Verdict", () => {
    const wingspan = item({ overallVerdict: 5, sessions: [session([])] });

    expect(itemValue("participantAverage", wingspan)).toBeNull();
  });
});

describe("itemValue display", () => {
  it("is unrounded on a numeric Overall Verdict scale", () => {
    // 3 and 4 on 1–5 average 3.5, shown as is on 0–10 (6.25), not snapped to a step.
    const whisky = item({ verdictScale: zeroToTen, sessions: [session([mine(3)]), session([mine(4)])] });

    expect(itemValue("sessionAverage", whisky)).toEqual({ unit: 0.625, display: 6.25 });
  });

  it("is the nearest label on a label Overall Verdict scale", () => {
    // 4 and 5 on 1–5 average 0.875: nearer "Brilliant" (1) than "Fun" (0.5).
    const game = item({ verdictScale: moods, sessions: [session([mine(4)]), session([mine(5)])] });

    expect(itemValue("sessionAverage", game)).toEqual({ unit: 0.875, display: "Brilliant" });
  });

  it("takes the nearest label below when it's nearer", () => {
    // "Fun", "Meh" and "Meh" are 0.5, 0 and 0: averaging 1/6, nearer "Meh" (0) than "Fun" (0.5).
    const game = item({
      verdictScale: moods,
      sessionVerdictScale: moods,
      sessions: [session([mine("Fun")]), session([mine("Meh")]), session([mine("Meh")])],
    });

    expect(itemValue("sessionAverage", game)).toEqual({ unit: 1 / 6, display: "Meh" });
  });
});

describe("itemValue, latest Session", () => {
  it("is my Verdict in the Session with the latest date", () => {
    const whisky = item({
      overallVerdict: 1,
      sessions: [
        session([mine(2)], { occurredOn: "2026-12-20" }),
        session([mine(5)], { occurredOn: "2027-01-02" }),
        session([mine(3)], { occurredOn: "2026-06-01" }),
      ],
    });

    expect(itemValue("latestSession", whisky)).toEqual({ unit: 1, display: 5 });
  });

  it("breaks a tie on date by time, an untimed Session counting as earlier than a timed one", () => {
    const whisky = item({
      sessions: [
        session([mine(2)], { occurredAt: "21:00" }),
        session([mine(4)], { occurredAt: "22:15" }),
        session([mine(5)], { occurredAt: null }),
      ],
    });

    expect(itemValue("latestSession", whisky)).toEqual({ unit: 0.75, display: 4 });
  });

  it("breaks a tie on date and time by when the Session was logged", () => {
    const whisky = item({
      sessions: [
        session([mine(2)], { occurredAt: "21:00", loggedAt: "2026-12-21T09:00:00.000Z" }),
        session([mine(3)], { occurredAt: "21:00", loggedAt: "2026-12-22T09:00:00.000Z" }),
        session([mine(1)], { occurredAt: "21:00", loggedAt: "2026-12-20T09:00:00.000Z" }),
      ],
    });

    expect(itemValue("latestSession", whisky)).toEqual({ unit: 0.5, display: 3 });
  });

  it("skips later Sessions where I gave no Verdict or wasn't a Participant", () => {
    const whisky = item({
      sessions: [
        session([mine(2)], { occurredOn: "2026-12-01" }),
        session([theirs(5)], { occurredOn: "2026-12-10" }),
        session([], { occurredOn: "2026-12-11" }),
      ],
    });

    expect(itemValue("latestSession", whisky)).toEqual({ unit: 0.25, display: 2 });
  });

  it("is unrated with none of my Session Verdicts, with no fallback to the Overall Verdict", () => {
    expect(itemValue("latestSession", item({ overallVerdict: 4, sessions: [session([theirs(4)])] }))).toBeNull();
  });
});

describe("itemValue, average of child Items", () => {
  // A TV Collection: Shows, Seasons, Episodes. Episodes are rated on 1–5,
  // Seasons on 0–10, Shows on labels.
  function episode(overrides: Partial<ItemValueInput> = {}) {
    return item(overrides);
  }
  function season(children: ItemValueChild[], overrides: Partial<ItemValueInput> = {}) {
    return item({ verdictScale: zeroToTen, sessionVerdictScale: zeroToTen, children, ...overrides });
  }

  it("averages the children's values via 0–1, shown on the parent's Overall Verdict scale", () => {
    // Episodes 2 and 5 on 1–5 are 0.25 and 1: averaging 0.625, 6.25 on 0–10.
    const s1 = season([episode({ overallVerdict: 2 }), episode({ overallVerdict: 5 })], { overallVerdict: 0 });

    expect(itemValue("childAverage", s1)).toEqual({ unit: 0.625, display: 6.25 });
  });

  it("counts a child with no children at its default value: Overall Verdict, then Session average", () => {
    // One Episode with an Overall Verdict (4: 0.75), one only watched in Sessions (my 2: 0.25).
    const s1 = season([episode({ overallVerdict: 4 }), episode({ sessions: [session([mine(2), theirs(5)])] })]);

    expect(itemValue("childAverage", s1)).toEqual({ unit: 0.5, display: 5 });
  });

  it("leaves unrated children out of the average", () => {
    const s1 = season([episode({ overallVerdict: 5 }), episode(), episode({ sessions: [session([theirs(1)])] })]);

    expect(itemValue("childAverage", s1)).toEqual({ unit: 1, display: 10 });
  });

  it("is unrated when every child is, or there are none, with no fallback to the Item's own ratings", () => {
    const ownRatings = { overallVerdict: 8, sessions: [session([mine(8)])] };

    expect(itemValue("childAverage", season([episode(), episode()], ownRatings))).toBeNull();
    expect(itemValue("childAverage", season([], ownRatings))).toBeNull();
  });

  it("shows an Item with no children as unrated, whatever its own ratings", () => {
    const ownRatings = { overallVerdict: 4, sessions: [session([mine(4)])] };

    // At the deepest Level, where there can be none, and above it, where there are none yet.
    expect(itemValue("childAverage", episode(ownRatings))).toBeNull();
    expect(itemValue("childAverage", season([], ownRatings))).toBeNull();
  });

  it("counts a childless Item above the deepest Level at its default value too", () => {
    // A Season with no Episodes yet, rated 10 on 0–10 (1), next to one averaging Episode 1 on 1–5 (0).
    const show = item({ verdictScale: zeroToTen, children: [season([], { overallVerdict: 10 }), season([episode({ overallVerdict: 1 })])] });

    expect(itemValue("childAverage", show)).toEqual({ unit: 0.5, display: 5 });
  });

  it("childAverageShare: what an Item counts for in its parent's average", () => {
    // Childless: its default value, on its own scale. With children: their average.
    expect(childAverageShare(episode({ overallVerdict: 4 }))).toEqual({ unit: 0.75, display: 4 });
    expect(childAverageShare(episode())).toBeNull();
    expect(childAverageShare(season([episode({ overallVerdict: 2 }), episode({ overallVerdict: 5 })], { overallVerdict: 0 }))).toEqual({
      unit: 0.625,
      display: 6.25,
    });
  });

  it("takes children's shares already worked out, as the server sends them for one Item", () => {
    // 2 and 5 on 1–5 are 0.25 and 1; the unrated child is left out.
    const s1 = season([{ value: { unit: 0.25, display: 2 } }, { value: null }, { value: { unit: 1, display: 5 } }]);

    expect(itemValue("childAverage", s1)).toEqual({ unit: 0.625, display: 6.25 });
  });

  it("recurses, averaging each child's own average rather than every grandchild at once", () => {
    // Season 1: Episodes 1 and 1 (0 and 0) → 0. Season 2: Episode 5 (1) → 1. Season 3: unrated.
    // The Show averages its Seasons: 0.5, not 1/3 (its three rated Episodes at once).
    const show = item({
      verdictScale: moods,
      children: [
        season([episode({ overallVerdict: 1 }), episode({ overallVerdict: 1 })]),
        season([episode({ overallVerdict: 5 })]),
        season([episode()]),
      ],
    });

    expect(itemValue("childAverage", show)).toEqual({ unit: 0.5, display: "Fun" });
  });
});

describe("itemValue, Sessions where the Item was only used", () => {
  // The European Expansion, used in Wingspan's Sessions: those Verdicts are Wingspan's.
  const used = (verdicts: ItemValueSession["verdicts"], overrides: Partial<ItemValueSession> = {}) =>
    session(verdicts, { used: true, ...overrides });

  it("don't feed any Verdict-based value", () => {
    const expansion = item({
      sessions: [session([mine(2), theirs(2)]), used([mine(5), theirs(5)], { occurredOn: "2027-01-01" })],
    });

    expect(itemValue("overallThenSessionAverage", expansion)).toEqual({ unit: 0.25, display: 2 });
    expect(itemValue("sessionAverage", expansion)).toEqual({ unit: 0.25, display: 2 });
    expect(itemValue("participantAverage", expansion)).toEqual({ unit: 0.25, display: 2 });
    expect(itemValue("latestSession", expansion)).toEqual({ unit: 0.25, display: 2 });
  });

  it("leave an Item that was only ever used unrated", () => {
    const expansion = item({ sessions: [used([mine(5), theirs(5)])] });

    expect(itemValue("sessionAverage", expansion)).toBeNull();
    expect(itemValue("participantAverage", expansion)).toBeNull();
    expect(itemValue("latestSession", expansion)).toBeNull();
  });
});
