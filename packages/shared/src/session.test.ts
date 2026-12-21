import { describe, expect, it } from "vitest";
import type { SessionParticipantInput } from "./api/session";
import type { Field } from "./field";
import type { RatingScale } from "./rating-scale";
import { type SessionContext, validateSession } from "./session";

const oneToFive: RatingScale = { kind: "numeric", min: 1, max: 5, step: 1 };
const moods: RatingScale = { kind: "labels", labels: ["Meh", "Fun", "Brilliant"] };

// A whisky-like Level: a Peated Attribute, an overall Rating field, a session
// Rating field, and two Observations, the Smoke one only for peated Items.
const peated: Field = { id: "peated", kind: "attribute", name: "Peated", position: 0, config: { type: "yesNo" } };
const finish: Field = { id: "finish", kind: "rating", form: "overall", name: "Finish", position: 1, scale: oneToFive };
const tension: Field = { id: "tension", kind: "rating", form: "session", name: "Tension", position: 2, scale: moods };
const nose: Field = {
  id: "nose",
  kind: "observation",
  form: "session",
  name: "Nose",
  position: 3,
  config: {
    type: "multipleChoice",
    options: [
      { id: "vanilla", label: "Vanilla" },
      { id: "oak", label: "Oak" },
    ],
  },
};
const smoke: Field = {
  id: "smoke",
  kind: "observation",
  form: "session",
  name: "Smoke",
  position: 4,
  config: { type: "scale", scale: oneToFive },
  condition: {
    version: 1,
    root: { type: "compare", op: "=", left: { type: "attribute", fieldId: "peated" }, right: { type: "boolean", value: true } },
  },
};
const fields = [peated, finish, tension, nose, smoke];

const overallVerdict = { name: "Overall", scale: oneToFive };
const funTonight = { name: "Fun tonight", scale: moods };

// Wingspan's direct children are two expansions; the Item isn't peated, so
// Smoke is hidden. The form is the same as Overall unless a test says not.
function context(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    childItemIds: ["european", "oceania"],
    loggerId: "me",
    guestIds: ["sam", "bea"],
    level: { overallVerdict, sessionForm: { mode: "sameAsOverall" } },
    fields,
    attributes: { peated: false },
    ...overrides,
  };
}

const ownForm = { level: { overallVerdict, sessionForm: { mode: "own" as const, verdict: funTonight } } };

function me(overrides: Partial<SessionParticipantInput> = {}): SessionParticipantInput {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    person: { type: "user", userId: "me" },
    verdict: null,
    fields: {},
    notes: "",
    ...overrides,
  };
}

function withUsed(usedItemIds: string[]) {
  return { usedItemIds, participants: [] };
}

function withParticipants(...participants: SessionParticipantInput[]) {
  return { usedItemIds: [], participants };
}

describe("validateSession: used Items", () => {
  it("accepts a Session that used no Items", () => {
    expect(validateSession(withUsed([]), context())).toEqual({ success: true, participants: [] });
  });

  it("accepts direct child Items of the Session's Item", () => {
    expect(validateSession(withUsed(["european", "oceania"]), context())).toMatchObject({ success: true });
  });

  it("rejects an Item that isn't a direct child, naming it", () => {
    expect(validateSession(withUsed(["european", "catan-seafarers"]), context())).toEqual({
      success: false,
      issues: [{ kind: "usedItemNotChild", itemId: "catan-seafarers" }],
    });
  });

  it("rejects the same Item used twice", () => {
    expect(validateSession(withUsed(["european", "european"]), context())).toEqual({
      success: false,
      issues: [{ kind: "usedItemRepeated", itemId: "european" }],
    });
  });

  it("rejects every used Item of an Item with no children", () => {
    expect(validateSession(withUsed(["european"]), context({ childItemIds: [] }))).toEqual({
      success: false,
      issues: [{ kind: "usedItemNotChild", itemId: "european" }],
    });
  });
});

describe("validateSession: Participants", () => {
  it("accepts the logger's Verdict, Rating fields, Observations and notes, normalised for storing", () => {
    const participant = me({ verdict: 4, fields: { finish: 3, nose: ["oak", "vanilla"] }, notes: "  Sweet \n" });

    expect(validateSession(withParticipants(participant), context())).toEqual({
      success: true,
      participants: [{ ...participant, fields: { finish: 3, nose: ["oak", "vanilla"] }, notes: "Sweet" }],
    });
  });

  it("accepts a Participant with no values at all", () => {
    expect(validateSession(withParticipants(me()), context())).toEqual({ success: true, participants: [me()] });
  });

  it("accepts a Session with no Participants, such as a game the logger's kids played", () => {
    expect(validateSession(withParticipants(), context())).toEqual({ success: true, participants: [] });
  });
});

describe("validateSession: Participant values", () => {
  it("takes the Verdict on the Overall Verdict's scale when the form is the same as Overall", () => {
    expect(validateSession(withParticipants(me({ verdict: 5 })), context())).toMatchObject({ success: true });
    expect(validateSession(withParticipants(me({ verdict: "Fun" })), context())).toEqual({
      success: false,
      issues: [{ kind: "verdictOutOfScale", participantId: me().id, message: expect.any(String) }],
    });
  });

  it("takes the Verdict on the Session Verdict's scale when the form is its own", () => {
    expect(validateSession(withParticipants(me({ verdict: "Fun" })), context(ownForm))).toMatchObject({ success: true });
    expect(validateSession(withParticipants(me({ verdict: 5 })), context(ownForm))).toEqual({
      success: false,
      issues: [{ kind: "verdictOutOfScale", participantId: me().id, message: expect.any(String) }],
    });
  });

  it("asks the overall Rating fields when the same as Overall, and the session ones with its own form", () => {
    const sameAsOverall = validateSession(withParticipants(me({ fields: { finish: 4, tension: "Fun" } })), context());
    expect(sameAsOverall).toEqual({
      success: false,
      issues: [{ kind: "fieldNotOnForm", participantId: me().id, fieldId: "tension" }],
    });

    const own = validateSession(withParticipants(me({ fields: { finish: 4, tension: "Fun" } })), context(ownForm));
    expect(own).toEqual({
      success: false,
      issues: [{ kind: "fieldNotOnForm", participantId: me().id, fieldId: "finish" }],
    });
  });

  it("rejects Attributes and unknown fields as not on the Session form", () => {
    const result = validateSession(withParticipants(me({ fields: { peated: "yes", gone: "x" } })), context());
    expect(result).toEqual({
      success: false,
      issues: [
        { kind: "fieldNotOnForm", participantId: me().id, fieldId: "peated" },
        { kind: "fieldNotOnForm", participantId: me().id, fieldId: "gone" },
      ],
    });
  });

  it("checks each value against its field's type, naming the field", () => {
    const result = validateSession(withParticipants(me({ fields: { finish: 9, nose: ["peat"] } })), context());
    expect(result).toEqual({
      success: false,
      issues: [
        { kind: "invalidValue", participantId: me().id, fieldId: "finish", message: "Must be at most 5." },
        { kind: "invalidValue", participantId: me().id, fieldId: "nose", message: "Pick only the listed options." },
      ],
    });
  });

  it("rejects a value for a field the Item's Attributes hide", () => {
    expect(validateSession(withParticipants(me({ fields: { smoke: 4 } })), context())).toEqual({
      success: false,
      issues: [{ kind: "fieldHidden", participantId: me().id, fieldId: "smoke" }],
    });
    expect(
      validateSession(withParticipants(me({ fields: { smoke: 4 } })), context({ attributes: { peated: true } })),
    ).toMatchObject({ success: true });
  });
});

describe("validateSession: who takes part", () => {
  const again = "00000000-0000-4000-8000-000000000002";

  it("rejects the same User twice in one Session, naming the second", () => {
    expect(validateSession(withParticipants(me(), me({ id: again })), context())).toEqual({
      success: false,
      issues: [{ kind: "participantRepeated", participantId: again }],
    });
  });

  it("rejects a User other than the logger", () => {
    const sam = me({ id: again, person: { type: "user", userId: "sam" } });
    expect(validateSession(withParticipants(me(), sam), context())).toEqual({
      success: false,
      issues: [{ kind: "participantNotAllowed", participantId: again }],
    });
  });

  it("accepts the logger's own Guests alongside the logger", () => {
    const sam = me({ id: again, person: { type: "guest", guestId: "sam" } });
    const bea = me({ id: "00000000-0000-4000-8000-000000000003", person: { type: "guest", guestId: "bea" } });
    expect(validateSession(withParticipants(me(), sam, bea), context())).toMatchObject({ success: true });
  });

  it("rejects the same Guest twice in one Session, naming the second", () => {
    const sam = me({ person: { type: "guest", guestId: "sam" } });
    const samAgain = me({ id: again, person: { type: "guest", guestId: "sam" } });
    expect(validateSession(withParticipants(sam, samAgain), context())).toEqual({
      success: false,
      issues: [{ kind: "participantRepeated", participantId: again }],
    });
  });

  it("tells a Guest from a User with the same id", () => {
    const guestMe = me({ id: again, person: { type: "guest", guestId: "me" } });
    expect(validateSession(withParticipants(me(), guestMe), context({ guestIds: ["me"] }))).toMatchObject({
      success: true,
    });
  });

  it("rejects a Guest that isn't one of the logger's own", () => {
    const stranger = me({ id: again, person: { type: "guest", guestId: "someone-elses" } });
    expect(validateSession(withParticipants(me(), stranger), context())).toEqual({
      success: false,
      issues: [{ kind: "participantNotAllowed", participantId: again }],
    });
  });

  it("rejects two Participants with the same id", () => {
    const sam = me({ person: { type: "user", userId: "sam" } });
    expect(validateSession(withParticipants(me(), sam), context())).toMatchObject({
      success: false,
      issues: expect.arrayContaining([{ kind: "participantIdRepeated", participantId: me().id }]),
    });
  });
});
