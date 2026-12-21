import { describe, expect, it } from "vitest";
import { describeSessionCount, newSessionDraft, parseSessionTime, sessionDraftOf, toSessionSave } from "./session";

describe("newSessionDraft", () => {
  it("defaults to the phone's local day and time now, with nothing else set", () => {
    const now = new Date(2026, 11, 19, 7, 5, 42);
    expect(newSessionDraft(now)).toEqual({
      occurredOn: "2026-12-19",
      occurredAt: "07:05",
      notes: "",
      usedItemIds: [],
    });
  });
});

describe("sessionDraftOf and toSessionSave", () => {
  it("turns a saved Session into a draft and back into the same save", () => {
    const session = {
      id: "0193f0e2-7b1c-4f00-8a00-000000000001",
      item: { id: "wingspan", name: "Wingspan" },
      occurredOn: "2026-12-18",
      occurredAt: null,
      notes: "Cabin",
      usedItems: [{ id: "european", name: "European Expansion" }],
      revision: 3,
    };

    expect(toSessionSave(session.id, session.item.id, sessionDraftOf(session))).toEqual({
      id: session.id,
      itemId: "wingspan",
      occurredOn: "2026-12-18",
      occurredAt: null,
      notes: "Cabin",
      usedItemIds: ["european"],
    });
  });
});

describe("parseSessionTime", () => {
  it("puts an HH:MM time on the given local day, for the time picker", () => {
    const day = new Date(2026, 11, 19);
    expect(parseSessionTime("21:45", day)).toEqual(new Date(2026, 11, 19, 21, 45));
  });

  it("gives null for no time", () => {
    expect(parseSessionTime(null, new Date(2026, 11, 19))).toBeNull();
  });
});

describe("describeSessionCount", () => {
  it.each([
    [0, "No Sessions yet"],
    [1, "1 Session"],
    [12, "12 Sessions"],
  ])("describes %i", (count, text) => {
    expect(describeSessionCount(count)).toBe(text);
  });
});
