import { describe, expect, it } from "vitest";
import {
  describeSessionCount,
  describeSessionIssues,
  loggerParticipant,
  newSessionDraft,
  parseSessionTime,
  sessionDraftOf,
  setParticipantValue,
  shownSessionOf,
  toSessionSave,
} from "./session";

const me = { participantId: "0193f0e2-7b1c-4f00-8a00-0000000000aa", userId: "me" };

describe("newSessionDraft", () => {
  it("defaults to the phone's local day and time now, with the logger as the only Participant", () => {
    const now = new Date(2026, 11, 19, 7, 5, 42);
    expect(newSessionDraft(now, me)).toEqual({
      occurredOn: "2026-12-19",
      occurredAt: "07:05",
      notes: "",
      usedItemIds: [],
      participants: [
        { id: me.participantId, person: { type: "user", userId: "me" }, verdict: null, fields: {}, notes: "" },
      ],
    });
  });
});

describe("loggerParticipant", () => {
  it("is the logger with nothing recorded yet", () => {
    expect(loggerParticipant(me)).toEqual({
      id: me.participantId,
      person: { type: "user", userId: "me" },
      verdict: null,
      fields: {},
      notes: "",
    });
  });
});

describe("setParticipantValue", () => {
  const participant = loggerParticipant(me);

  it("sets a field's value", () => {
    expect(setParticipantValue(participant, "nose", ["oak"]).fields).toEqual({ nose: ["oak"] });
  });

  it("leaves the field out when cleared, emptied or blanked", () => {
    const set = setParticipantValue(setParticipantValue(participant, "nose", ["oak"]), "palate", "Smoky");
    expect(setParticipantValue(set, "nose", []).fields).toEqual({ palate: "Smoky" });
    expect(setParticipantValue(set, "palate", "  ").fields).toEqual({ nose: ["oak"] });
    expect(setParticipantValue(set, "nose", null).fields).toEqual({ palate: "Smoky" });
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
      participants: [
        {
          id: me.participantId,
          person: { type: "user" as const, id: "me", name: "Isa" },
          verdict: 4,
          fields: { fun: 5, nose: ["oak"] },
          notes: "Close game",
        },
      ],
      revision: 3,
    };

    expect(toSessionSave(session.id, session.item.id, sessionDraftOf(session), new Set(["fun", "nose"]))).toEqual({
      id: session.id,
      itemId: "wingspan",
      occurredOn: "2026-12-18",
      occurredAt: null,
      notes: "Cabin",
      usedItemIds: ["european"],
      participants: [
        {
          id: me.participantId,
          person: { type: "user", userId: "me" },
          verdict: 4,
          fields: { fun: 5, nose: ["oak"] },
          notes: "Close game",
        },
      ],
    });
  });

  it("leaves out the values of fields the Item hides now, which the server keeps", () => {
    const draft = newSessionDraft(new Date(2026, 11, 19), me);
    const participant = { ...loggerParticipant(me), fields: { fun: 5, smoke: 3 } };

    const save = toSessionSave("s", "wingspan", { ...draft, participants: [participant] }, new Set(["fun"]));

    expect(save.participants[0]?.fields).toEqual({ fun: 5 });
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

describe("shownSessionOf", () => {
  it("is the Session as it will read once saved, for showing while the save waits", () => {
    const save = {
      id: "s1",
      itemId: "wingspan",
      occurredOn: "2026-12-19",
      occurredAt: null,
      notes: " Cabin ",
      usedItemIds: ["oceania", "europe"],
      participants: [
        { id: me.participantId, person: { type: "user" as const, userId: "me" }, verdict: 8, fields: { fun: 4 }, notes: "" },
      ],
    };

    const shown = shownSessionOf(save, {
      item: { id: "wingspan", name: "Wingspan" },
      // In the Item's child order, which the used Items follow.
      children: [
        { id: "europe", name: "European Expansion" },
        { id: "oceania", name: "Oceania Expansion" },
      ],
      logger: { id: "me", name: "Isaac" },
      revision: 3,
    });

    expect(shown).toEqual({
      id: "s1",
      item: { id: "wingspan", name: "Wingspan" },
      occurredOn: "2026-12-19",
      occurredAt: null,
      notes: "Cabin",
      usedItems: [
        { id: "europe", name: "European Expansion" },
        { id: "oceania", name: "Oceania Expansion" },
      ],
      participants: [
        { id: me.participantId, person: { type: "user", id: "me", name: "Isaac" }, verdict: 8, fields: { fun: 4 }, notes: "" },
      ],
      revision: 3,
    });
  });
});

describe("describeSessionIssues", () => {
  it("says what to fix, naming the field, once per problem", () => {
    const fields = [{ id: "fun", name: "Fun" }];
    expect(
      describeSessionIssues(
        [
          { kind: "invalidValue", participantId: "p1", fieldId: "fun", message: "Must be at most 5" },
          { kind: "participantRepeated", participantId: "p2" },
          { kind: "participantRepeated", participantId: "p3" },
          { kind: "usedItemNotChild", itemId: "catan" },
        ],
        fields,
      ),
    ).toEqual(["Fun: Must be at most 5", "Someone is listed twice.", "Something marked as used isn't part of this Item."]);
  });
});

