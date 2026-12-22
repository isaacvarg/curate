import { defaultVerdict, type ItemValueInputs, type Session } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { formatItemValue, itemValueShown, itemValueSourceChoices } from "./item-value";
import type { Change, SyncInput } from "./sync";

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

describe("itemValueShown", () => {
  const stars = defaultVerdict.scale;
  // Wingspan, valued by my Session average: one synced Session where I gave 2.
  const synced = { id: "s1", used: false, occurredOn: "2026-12-18", occurredAt: null, loggedAt: "2026-12-18T20:00:00.000Z" };
  const inputs: ItemValueInputs = {
    source: "sessionAverage",
    verdictScale: stars,
    sessionVerdictScale: stars,
    overallVerdict: null,
    sessions: [{ ...synced, verdicts: [{ mine: true, verdict: 2 }] }],
    children: null,
  };

  let nextId = 1;
  function change(recordId: string, write: SyncInput): Change {
    return { id: nextId++, mutation: { ...write, recordId }, status: "pending" };
  }
  // A Session of `itemId` saved on the phone, where I and a Guest gave these Verdicts.
  function saved(id: string, itemId: string, mine: number | null, theirs: number | null): Change {
    const shown: Session = {
      id,
      item: { id: itemId, name: itemId },
      occurredOn: "2026-12-19",
      occurredAt: null,
      notes: "",
      usedItems: [],
      participants: [
        { id: `${id}-me`, person: { type: "user", id: "me", name: "Me" }, verdict: mine, fields: {}, notes: "" },
        { id: `${id}-sam`, person: { type: "guest", id: "sam", name: "Sam" }, verdict: theirs, fields: {}, notes: "" },
      ],
      revision: 0,
      loggedAt: "2026-12-19T20:00:00.000Z",
    };
    const save = { id, itemId, occurredOn: shown.occurredOn, occurredAt: null, notes: "", usedItemIds: [], participants: [] };
    return change(id, { kind: "session.save", input: { save, shown } });
  }

  it("is the server's value when nothing is waiting to sync", () => {
    expect(itemValueShown("wingspan", "me", inputs, [])).toEqual({ unit: 0.25, display: 2 });
  });

  it("counts my Verdicts in Sessions logged on the phone that haven't synced yet", () => {
    expect(itemValueShown("wingspan", "me", inputs, [saved("s2", "wingspan", 5, 1)])).toEqual({ unit: 0.625, display: 3.5 });
    // Another Item's Session doesn't count.
    expect(itemValueShown("wingspan", "me", inputs, [saved("s2", "catan", 5, 1)])).toEqual({ unit: 0.25, display: 2 });
  });

  it("follows edits and deletes of synced Sessions waiting to sync", () => {
    expect(itemValueShown("wingspan", "me", inputs, [saved("s1", "wingspan", 4, null)])).toEqual({ unit: 0.75, display: 4 });
    expect(itemValueShown("wingspan", "me", inputs, [change("s1", { kind: "session.delete", input: { id: "s1" } })])).toBeNull();
  });

  it("reads the Guests' Verdicts too for the Participant average", () => {
    const everyone = { ...inputs, source: "participantAverage" as const };

    expect(itemValueShown("wingspan", "me", everyone, [saved("s2", "wingspan", null, 5)])).toEqual({ unit: 0.625, display: 3.5 });
  });
});
