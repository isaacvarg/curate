import { randomUUID } from "node:crypto";
import type { RatingScale, SessionParticipantInput, SessionSaveInput, User } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

const oneToFive: RatingScale = { kind: "numeric", min: 1, max: 5, step: 1 };
const moods: RatingScale = { kind: "labels", labels: ["Meh", "Fun", "Brilliant"] };

// Whiskies: one Level with a Peated Attribute, a Finish overall Rating field,
// a Tension session Rating field, a Nose Observation, and a Smoke Observation
// shown only for peated Items. Talisker is peated; Glenmorangie isn't.
async function whiskies() {
  const user = await createTestUser();
  const client = createTestClient({ user });
  const collection = await client.collection.create({ name: "Whiskies", levels: ["Whisky"] });
  const [level] = collection.levels;
  if (!level) throw new Error("expected a Level");
  const levelId = level.id;
  const peated = await client.field.create({ levelId, name: "Peated", config: { type: "yesNo" } });
  const finish = await client.field.create({ levelId, name: "Finish", scale: oneToFive });
  const tension = await client.field.create({ levelId, name: "Tension", scale: moods, form: "session" });
  const nose = await client.field.create({
    levelId,
    kind: "observation",
    name: "Nose",
    config: { type: "multipleChoice", options: [{ label: "Vanilla" }, { label: "Oak" }] },
  });
  const smoke = await client.field.create({
    levelId,
    kind: "observation",
    name: "Smoke",
    config: { type: "scale", scale: oneToFive },
  });
  await client.field.setCondition({
    id: smoke.id,
    condition: {
      version: 1,
      root: { type: "compare", op: "=", left: { type: "attribute", fieldId: peated.id }, right: { type: "boolean", value: true } },
    },
  });
  if (nose.kind !== "observation" || nose.config.type !== "multipleChoice") throw new Error("expected options");
  const [vanilla, oak] = nose.config.options.map((option) => option.id);
  if (!vanilla || !oak) throw new Error("expected two options");
  const create = (name: string) => client.item.create({ collectionId: collection.id, levelId, name });
  const talisker = await create("Talisker 10");
  await client.item.setAttributes({ itemId: talisker.id, values: { [peated.id]: true } });
  const glenmorangie = await create("Glenmorangie Original");
  await client.item.setAttributes({ itemId: glenmorangie.id, values: { [peated.id]: false } });
  return { user, client, levelId, peated, finish, tension, nose, vanilla, oak, smoke, talisker, glenmorangie };
}

function participant(user: User, overrides: Partial<SessionParticipantInput> = {}): SessionParticipantInput {
  return { id: randomUUID(), person: { type: "user", userId: user.id }, verdict: null, fields: {}, notes: "", ...overrides };
}

function sessionInput(itemId: string, overrides: Partial<SessionSaveInput> = {}): SessionSaveInput {
  return {
    id: randomUUID(),
    itemId,
    occurredOn: "2026-12-19",
    occurredAt: "19:30",
    notes: "",
    usedItemIds: [],
    participants: [],
    ...overrides,
  };
}

describe("session.save with Participants", () => {
  it("saves the logger's Verdict, Rating fields, Observations and notes, and session.get shows them", async () => {
    const { user, client, finish, nose, oak, smoke, talisker } = await whiskies();
    const me = participant(user, {
      verdict: 4,
      fields: { [finish.id]: 5, [nose.id]: [oak], [smoke.id]: 3 },
      notes: "Sweeter than I remembered",
    });
    const input = sessionInput(talisker.id, { participants: [me] });

    const saved = await client.session.save(input);

    const expected = [
      {
        id: me.id,
        person: { type: "user", id: user.id, name: user.name },
        verdict: 4,
        fields: { [finish.id]: 5, [nose.id]: [oak], [smoke.id]: 3 },
        notes: "Sweeter than I remembered",
      },
    ];
    expect(saved.participants).toEqual(expected);
    expect((await client.session.get({ id: input.id })).participants).toEqual(expected);
  });
});

describe("session.save checks Participant values against the Session form", () => {
  it("takes the Overall Verdict's scale and the overall Rating fields when the same as Overall", async () => {
    const { user, client, finish, tension, glenmorangie } = await whiskies();
    const ok = sessionInput(glenmorangie.id, { participants: [participant(user, { verdict: 5, fields: { [finish.id]: 2 } })] });
    await expect(client.session.save(ok)).resolves.toMatchObject({ participants: [{ verdict: 5 }] });

    const me = participant(user, { verdict: "Fun", fields: { [tension.id]: "Fun" } });
    await expect(client.session.save(sessionInput(glenmorangie.id, { participants: [me] }))).rejects.toMatchObject({
      code: "INVALID_SESSION",
      defined: true,
      data: {
        issues: [
          { kind: "verdictOutOfScale", participantId: me.id, message: expect.any(String) },
          { kind: "fieldNotOnForm", participantId: me.id, fieldId: tension.id },
        ],
      },
    });
  });

  it("takes the Session Verdict's scale and the session Rating fields with its own form", async () => {
    const { user, client, levelId, finish, tension, glenmorangie } = await whiskies();
    await client.level.setSessionFormMode({ id: levelId, mode: "own" });
    await client.level.updateSessionVerdict({ id: levelId, name: "Fun tonight", scale: moods });

    const ok = sessionInput(glenmorangie.id, {
      participants: [participant(user, { verdict: "Brilliant", fields: { [tension.id]: "Meh" } })],
    });
    await expect(client.session.save(ok)).resolves.toMatchObject({
      participants: [{ verdict: "Brilliant", fields: { [tension.id]: "Meh" } }],
    });

    const me = participant(user, { verdict: 4, fields: { [finish.id]: 4 } });
    await expect(client.session.save(sessionInput(glenmorangie.id, { participants: [me] }))).rejects.toMatchObject({
      code: "INVALID_SESSION",
      data: {
        issues: [
          { kind: "verdictOutOfScale", participantId: me.id, message: expect.any(String) },
          { kind: "fieldNotOnForm", participantId: me.id, fieldId: finish.id },
        ],
      },
    });
  });

  it("rejects a value that doesn't fit its field, saving nothing", async () => {
    const { user, client, nose, glenmorangie } = await whiskies();
    const me = participant(user, { fields: { [nose.id]: ["peat"] } });
    const input = sessionInput(glenmorangie.id, { participants: [me] });

    await expect(client.session.save(input)).rejects.toMatchObject({
      code: "INVALID_SESSION",
      data: { issues: [{ kind: "invalidValue", participantId: me.id, fieldId: nose.id, message: expect.any(String) }] },
    });
    await expect(client.session.get({ id: input.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("stores the values per Participant, never on the Overall Rating", async () => {
    const { user, client, finish, glenmorangie } = await whiskies();
    await client.session.save(
      sessionInput(glenmorangie.id, { participants: [participant(user, { verdict: 5, fields: { [finish.id]: 5 } })] }),
    );

    expect((await client.item.get({ id: glenmorangie.id })).overallRating).toBeNull();
  });
});

describe("session.save and hidden fields", () => {
  it("rejects a value for a field the Item's Attributes hide", async () => {
    const { user, client, smoke, glenmorangie } = await whiskies();
    const me = participant(user, { fields: { [smoke.id]: 2 } });

    await expect(client.session.save(sessionInput(glenmorangie.id, { participants: [me] }))).rejects.toMatchObject({
      code: "INVALID_SESSION",
      data: { issues: [{ kind: "fieldHidden", participantId: me.id, fieldId: smoke.id }] },
    });
  });

  it("keeps a stored value once its field is hidden, through later saves", async () => {
    const { user, client, peated, nose, vanilla, smoke, talisker } = await whiskies();
    const me = participant(user, { fields: { [smoke.id]: 4, [nose.id]: [vanilla] } });
    const input = sessionInput(talisker.id, { participants: [me] });
    await client.session.save(input);
    await client.item.setAttributes({ itemId: talisker.id, values: { [peated.id]: false } });

    // The phone can't see Smoke now, so it sends the rest without it.
    const resaved = await client.session.save({
      ...input,
      notes: "Rechecked",
      participants: [{ ...me, fields: { [nose.id]: [vanilla] } }],
    });

    expect(resaved.participants[0]?.fields).toEqual({ [smoke.id]: 4, [nose.id]: [vanilla] });
    // Sending that same save again changes nothing.
    const replayed = await client.session.save({
      ...input,
      notes: "Rechecked",
      participants: [{ ...me, fields: { [nose.id]: [vanilla] } }],
    });
    expect(replayed.revision).toBe(resaved.revision);
  });
});

describe("session.save: who takes part", () => {
  it("accepts a Participant with no values, and the logger removing themselves", async () => {
    const { user, client, glenmorangie } = await whiskies();
    const input = sessionInput(glenmorangie.id, { participants: [participant(user)] });
    const saved = await client.session.save(input);
    expect(saved.participants).toEqual([
      { id: input.participants[0]?.id, person: { type: "user", id: user.id, name: user.name }, verdict: null, fields: {}, notes: "" },
    ]);

    const without = await client.session.save({ ...input, participants: [] });

    expect(without.participants).toEqual([]);
    expect((await client.session.get({ id: input.id })).participants).toEqual([]);
  });

  it("rejects the same User twice in one Session", async () => {
    const { user, client, glenmorangie } = await whiskies();
    const second = participant(user);
    const input = sessionInput(glenmorangie.id, { participants: [participant(user), second] });

    await expect(client.session.save(input)).rejects.toMatchObject({
      code: "INVALID_SESSION",
      data: { issues: [{ kind: "participantRepeated", participantId: second.id }] },
    });
  });

  it("rejects another User as a Participant", async () => {
    const { client, glenmorangie } = await whiskies();
    const friend = participant(await createTestUser());

    await expect(
      client.session.save(sessionInput(glenmorangie.id, { participants: [friend] })),
    ).rejects.toMatchObject({
      code: "INVALID_SESSION",
      data: { issues: [{ kind: "participantNotAllowed", participantId: friend.id }] },
    });
  });

  it("rejects a Participant id already used in another Session with ID_CONFLICT", async () => {
    const { user, client, glenmorangie, talisker } = await whiskies();
    const me = participant(user);
    await client.session.save(sessionInput(glenmorangie.id, { participants: [me] }));
    const other = sessionInput(talisker.id, { participants: [me] });

    await expect(client.session.save(other)).rejects.toMatchObject({ code: "ID_CONFLICT", defined: true });
    await expect(client.session.get({ id: other.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("session.save replaces the Participants", () => {
  it("replaces every value, removing those the new save leaves out", async () => {
    const { user, client, finish, nose, oak, vanilla, glenmorangie } = await whiskies();
    const me = participant(user, { verdict: 3, fields: { [finish.id]: 2, [nose.id]: [oak] }, notes: "Hot" });
    const input = sessionInput(glenmorangie.id, { participants: [me] });
    await client.session.save(input);

    const saved = await client.session.save({
      ...input,
      participants: [{ ...me, verdict: null, fields: { [nose.id]: [vanilla, oak] }, notes: "" }],
    });

    expect(saved.revision).toBe(2);
    expect(saved.participants).toEqual([
      { id: me.id, person: { type: "user", id: user.id, name: user.name }, verdict: null, fields: { [nose.id]: [vanilla, oak] }, notes: "" },
    ]);
  });

  it("changes nothing when the same save with Participants is replayed", async () => {
    const { user, client, finish, nose, oak, glenmorangie } = await whiskies();
    const input = sessionInput(glenmorangie.id, {
      participants: [participant(user, { verdict: 4, fields: { [finish.id]: 2, [nose.id]: [oak] }, notes: "Hot" })],
    });
    const first = await client.session.save(input);

    const replayed = await client.session.save(input);

    expect(replayed).toEqual(first);
    expect(replayed.revision).toBe(1);
  });
});

describe("Participant values lock the Session form", () => {
  it("blocks switching the form mode once a Session at the Level has Participant values", async () => {
    const { user, client, levelId, glenmorangie } = await whiskies();
    await client.session.save(sessionInput(glenmorangie.id, { participants: [participant(user, { verdict: 4 })] }));

    await expect(client.level.setSessionFormMode({ id: levelId, mode: "own" })).rejects.toMatchObject({
      code: "SESSION_FORM_LOCKED",
      defined: true,
      data: { sessionCount: 1 },
    });
    // Setting the mode it already has is no switch.
    await expect(client.level.setSessionFormMode({ id: levelId, mode: "sameAsOverall" })).resolves.toMatchObject({
      sessionForm: { mode: "sameAsOverall" },
    });
  });

  it("lets the mode switch while Participants have no values, and again once those values are gone", async () => {
    const { user, client, levelId, nose, oak, glenmorangie } = await whiskies();
    const input = sessionInput(glenmorangie.id, { participants: [participant(user, { notes: "Just there" })] });
    await client.session.save(input);
    await expect(client.level.setSessionFormMode({ id: levelId, mode: "own" })).resolves.toMatchObject({
      sessionForm: { mode: "own" },
    });

    const me = participant(user, { fields: { [nose.id]: [oak] } });
    await client.session.save({ ...input, participants: [me] });
    await expect(client.level.setSessionFormMode({ id: levelId, mode: "sameAsOverall" })).rejects.toMatchObject({
      code: "SESSION_FORM_LOCKED",
    });
    await client.session.delete({ id: input.id });
    await expect(client.level.setSessionFormMode({ id: levelId, mode: "sameAsOverall" })).resolves.toMatchObject({
      sessionForm: { mode: "sameAsOverall" },
    });
  });

  it("blocks rescaling the Session Verdict once Participants have Session Verdicts, but not renaming it", async () => {
    const { user, client, levelId, glenmorangie } = await whiskies();
    await client.level.setSessionFormMode({ id: levelId, mode: "own" });
    await client.session.save(sessionInput(glenmorangie.id, { participants: [participant(user, { verdict: 3 })] }));

    await expect(client.level.updateSessionVerdict({ id: levelId, scale: moods })).rejects.toMatchObject({
      code: "SCALE_LOCKED",
      defined: true,
      data: { ratingCount: 1 },
    });
    await expect(
      client.level.updateSessionVerdict({ id: levelId, name: "Fun tonight", scale: oneToFive }),
    ).resolves.toMatchObject({ sessionForm: { mode: "own", verdict: { name: "Fun tonight", scale: oneToFive } } });
  });

  it("blocks rescaling the Overall Verdict once Participants have Verdicts on it, in the same as Overall form", async () => {
    const { user, client, levelId, glenmorangie } = await whiskies();
    await client.session.save(sessionInput(glenmorangie.id, { participants: [participant(user, { verdict: 3 })] }));

    await expect(client.level.updateVerdict({ id: levelId, scale: moods })).rejects.toMatchObject({
      code: "SCALE_LOCKED",
      data: { ratingCount: 1 },
    });
  });

  it("blocks rescaling a Rating field once a Participant has a value for it", async () => {
    const { user, client, finish, glenmorangie } = await whiskies();
    await client.session.save(
      sessionInput(glenmorangie.id, { participants: [participant(user, { fields: { [finish.id]: 3 } })] }),
    );

    await expect(client.field.updateScale({ id: finish.id, scale: moods })).rejects.toMatchObject({
      code: "SCALE_LOCKED",
      data: { valueCount: 1 },
    });
  });
});

describe("Participant values lock an Observation's settings", () => {
  async function withNoseAndSmoke() {
    const setup = await whiskies();
    const { user, client, nose, oak, smoke, talisker } = setup;
    await client.session.save(
      sessionInput(talisker.id, { participants: [participant(user, { fields: { [nose.id]: [oak], [smoke.id]: 4 } })] }),
    );
    return setup;
  }

  it("blocks changing its type once a Participant has a value", async () => {
    const { client, nose } = await withNoseAndSmoke();

    await expect(client.field.updateConfig({ id: nose.id, config: { type: "text" } })).rejects.toMatchObject({
      code: "TYPE_LOCKED",
      data: { valueCount: 1 },
    });
  });

  it("blocks changing its scale once a Participant has a value", async () => {
    const { client, smoke } = await withNoseAndSmoke();

    await expect(
      client.field.updateConfig({ id: smoke.id, config: { type: "scale", scale: { kind: "numeric", min: 0, max: 10, step: 1 } } }),
    ).rejects.toMatchObject({ code: "TYPE_LOCKED", data: { valueCount: 1 } });
  });

  it("blocks dropping an option a value uses, but allows renaming and adding options", async () => {
    const { client, nose, vanilla, oak } = await withNoseAndSmoke();

    await expect(
      client.field.updateConfig({ id: nose.id, config: { type: "multipleChoice", options: [{ id: vanilla, label: "Vanilla" }] } }),
    ).rejects.toMatchObject({ code: "CONFIG_CONFLICTS_WITH_VALUES", data: { conflictCount: 1 } });

    const updated = await client.field.updateConfig({
      id: nose.id,
      config: {
        type: "multipleChoice",
        options: [{ id: vanilla, label: "Vanilla" }, { id: oak, label: "Oaky" }, { label: "Peat" }],
      },
    });
    expect(updated).toMatchObject({ kind: "observation", config: { type: "multipleChoice" } });
  });

  it("counts Participant values in a delete preview", async () => {
    const { client, nose, finish } = await withNoseAndSmoke();

    expect(await client.field.deletePreview({ id: nose.id })).toMatchObject({ valueCount: 1 });
    expect(await client.field.deletePreview({ id: finish.id })).toMatchObject({ valueCount: 0 });
  });
});
