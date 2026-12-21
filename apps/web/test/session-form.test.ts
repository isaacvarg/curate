import { type Expression, type RatingScale, sessionFormFields } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

const oneToFive: RatingScale = { kind: "numeric", min: 1, max: 5, step: 1 };
const moods: RatingScale = { kind: "labels", labels: ["Meh", "Fun", "Brilliant"] };
const tenStars: RatingScale = { kind: "numeric", min: 0, max: 10, step: 0.5 };

async function gamesCollection() {
  const client = createTestClient({ user: await createTestUser() });
  const collection = await client.collection.create({ name: "Board Games", levels: ["Game", "Expansion"] });
  const [game, expansion] = collection.levels;
  if (!game || !expansion) throw new Error("expected two Levels");
  return { client, collection, game, expansion };
}

describe("a Level's Session form", () => {
  it("is the same as Overall for a new Level, with no setup", async () => {
    const { client, collection } = await gamesCollection();

    const episode = await client.level.appendDeepest({ collectionId: collection.id, name: "Promo" });
    const after = await client.collection.get({ id: collection.id });

    expect(after.levels.map((level) => level.sessionForm)).toEqual([
      { mode: "sameAsOverall" },
      { mode: "sameAsOverall" },
      { mode: "sameAsOverall" },
    ]);
    expect(episode.sessionForm).toEqual({ mode: "sameAsOverall" });
  });
});

describe("level.setSessionFormMode", () => {
  it("gives the Level its own Session Verdict, copied from the Overall Verdict", async () => {
    const { client, collection, game } = await gamesCollection();
    await client.level.updateVerdict({ id: game.id, name: "Replayability", scale: tenStars });

    const own = await client.level.setSessionFormMode({ id: game.id, mode: "own" });

    expect(own.sessionForm).toEqual({ mode: "own", verdict: { name: "Replayability", scale: tenStars } });
    const after = await client.collection.get({ id: collection.id });
    expect(after.levels.find((level) => level.id === game.id)?.sessionForm).toEqual(own.sessionForm);
  });

  it("switches back to the same as Overall, and later finds the Session Verdict as it was left", async () => {
    const { client, game } = await gamesCollection();
    await client.level.setSessionFormMode({ id: game.id, mode: "own" });
    await client.level.updateSessionVerdict({ id: game.id, name: "Fun tonight", scale: moods });

    const same = await client.level.setSessionFormMode({ id: game.id, mode: "sameAsOverall" });
    await client.level.updateVerdict({ id: game.id, name: "Replayability" });
    const ownAgain = await client.level.setSessionFormMode({ id: game.id, mode: "own" });

    expect(same.sessionForm).toEqual({ mode: "sameAsOverall" });
    expect(ownAgain.sessionForm).toEqual({ mode: "own", verdict: { name: "Fun tonight", scale: moods } });
  });

  it("changes nothing when setting the mode the Level already has", async () => {
    const { client, game } = await gamesCollection();
    await client.level.setSessionFormMode({ id: game.id, mode: "own" });
    await client.level.updateSessionVerdict({ id: game.id, name: "Fun tonight" });

    const again = await client.level.setSessionFormMode({ id: game.id, mode: "own" });

    expect(again.sessionForm).toEqual({ mode: "own", verdict: { name: "Fun tonight", scale: oneToFive } });
  });

  it("fails with a typed NOT_FOUND for another User's Level, which stays as it was", async () => {
    const { client, collection, game } = await gamesCollection();
    const stranger = createTestClient({ user: await createTestUser() });

    await expect(stranger.level.setSessionFormMode({ id: game.id, mode: "own" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
    const after = await client.collection.get({ id: collection.id });
    expect(after.levels.find((level) => level.id === game.id)?.sessionForm).toEqual({ mode: "sameAsOverall" });
  });

  it("rejects a mode that isn't one of the two", async () => {
    const { client, game } = await gamesCollection();

    await expect(
      client.level.setSessionFormMode({ id: game.id, mode: "mirror" as never }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("level.updateSessionVerdict", () => {
  it("renames and rescales the Session Verdict, leaving the Overall Verdict as it was", async () => {
    const { client, game } = await gamesCollection();
    await client.level.setSessionFormMode({ id: game.id, mode: "own" });

    const renamed = await client.level.updateSessionVerdict({ id: game.id, name: "Fun tonight" });
    const rescaled = await client.level.updateSessionVerdict({ id: game.id, scale: moods });

    expect(renamed.sessionForm).toEqual({ mode: "own", verdict: { name: "Fun tonight", scale: oneToFive } });
    expect(rescaled.sessionForm).toEqual({ mode: "own", verdict: { name: "Fun tonight", scale: moods } });
    expect(rescaled.overallVerdict).toEqual({ name: "Overall", scale: oneToFive });
  });

  it.each<[string, unknown]>([
    ["a minimum above the maximum", { scale: { kind: "numeric", min: 5, max: 1, step: 1 } }],
    ["a step that doesn't divide the range", { scale: { kind: "numeric", min: 1, max: 5, step: 3 } }],
    ["a single label", { scale: { kind: "labels", labels: ["Fun"] } }],
    ["a blank name", { name: "  " }],
  ])("rejects %s and keeps the Session Verdict", async (_name, change) => {
    const { client, collection, game } = await gamesCollection();
    await client.level.setSessionFormMode({ id: game.id, mode: "own" });

    await expect(
      client.level.updateSessionVerdict({ id: game.id, ...(change as object) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const after = await client.collection.get({ id: collection.id });
    expect(after.levels.find((level) => level.id === game.id)?.sessionForm).toEqual({
      mode: "own",
      verdict: { name: "Overall", scale: oneToFive },
    });
  });

  it("fails with a typed NOT_FOUND for another User's Level", async () => {
    const { client, game } = await gamesCollection();
    await client.level.setSessionFormMode({ id: game.id, mode: "own" });
    const stranger = createTestClient({ user: await createTestUser() });

    await expect(stranger.level.updateSessionVerdict({ id: game.id, name: "Mine" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
  });

  it("is refused while the Session form is the same as Overall, and changes nothing", async () => {
    const { client, collection, game } = await gamesCollection();

    await expect(
      client.level.updateSessionVerdict({ id: game.id, name: "Fun tonight", scale: moods }),
    ).rejects.toMatchObject({ code: "SAME_AS_OVERALL", defined: true });
    const after = await client.collection.get({ id: collection.id });
    expect(after.levels.find((level) => level.id === game.id)).toMatchObject({
      overallVerdict: { name: "Overall", scale: oneToFive },
      sessionForm: { mode: "sameAsOverall" },
    });
  });
});

// A fiction/non-fiction Attribute that session fields can be conditional on.
async function withGenre(client: Awaited<ReturnType<typeof gamesCollection>>["client"], levelId: string) {
  const genre = await client.field.create({
    levelId,
    name: "Genre",
    config: { type: "singleChoice", options: [{ label: "Fiction" }, { label: "Non-fiction" }] },
  });
  const fiction = genre.kind === "attribute" && genre.config.type === "singleChoice" ? genre.config.options[0] : undefined;
  if (!fiction) throw new Error("expected an option");
  const isFiction: Expression = {
    version: 1,
    root: { type: "compare", op: "=", left: { type: "attribute", fieldId: genre.id }, right: { type: "option", optionId: fiction.id } },
  };
  return { genre, isFiction };
}

async function sessionFormOf(client: Awaited<ReturnType<typeof gamesCollection>>["client"], collectionId: string, levelId: string) {
  const collection = await client.collection.get({ id: collectionId });
  const level = collection.levels.find((l) => l.id === levelId);
  if (!level) throw new Error("expected the Level");
  return sessionFormFields(level, await client.field.list({ levelId }));
}

describe("the Session form's fields", () => {
  it("with its own form, asks session Rating fields that can be added, edited and made conditional on Attributes", async () => {
    const { client, collection, game } = await gamesCollection();
    const { isFiction } = await withGenre(client, game.id);
    await client.level.setSessionFormMode({ id: game.id, mode: "own" });
    const theme = await client.field.create({ levelId: game.id, name: "Theme", scale: oneToFive });

    const added = await client.field.create({ levelId: game.id, name: "Tension", form: "session", scale: oneToFive });
    await client.field.rename({ id: added.id, name: "Plot tension" });
    await client.field.updateScale({ id: added.id, scale: moods });
    await client.field.setCondition({ id: added.id, condition: isFiction });

    const form = await sessionFormOf(client, collection.id, game.id);
    expect(form.verdict).toEqual({ name: "Overall", scale: oneToFive });
    expect(form.ratingFields).toEqual([
      expect.objectContaining({ id: added.id, name: "Plot tension", form: "session", scale: moods, condition: isFiction }),
    ]);
    expect(form.ratingFields.map((f) => f.id)).not.toContain(theme.id);
  });

  it("asks Observations that can be added, edited and made conditional while the same as Overall", async () => {
    const { client, collection, game } = await gamesCollection();
    const { isFiction } = await withGenre(client, game.id);
    const theme = await client.field.create({ levelId: game.id, name: "Theme", scale: oneToFive });

    const nose = await client.field.create({ levelId: game.id, name: "Nose", kind: "observation", config: { type: "text" } });
    await client.field.rename({ id: nose.id, name: "Table talk" });
    await client.field.updateConfig({ id: nose.id, config: { type: "scale", scale: oneToFive } });
    await client.field.setCondition({ id: nose.id, condition: isFiction });

    const form = await sessionFormOf(client, collection.id, game.id);
    expect(form.verdict).toEqual({ name: "Overall", scale: oneToFive });
    expect(form.ratingFields.map((f) => f.id)).toEqual([theme.id]);
    expect(form.observations).toEqual([
      expect.objectContaining({ id: nose.id, name: "Table talk", config: { type: "scale", scale: oneToFive }, condition: isFiction }),
    ]);
  });

  it("asks the same Observations with its own form", async () => {
    const { client, collection, game } = await gamesCollection();
    const nose = await client.field.create({ levelId: game.id, name: "Nose", kind: "observation", config: { type: "text" } });

    await client.level.setSessionFormMode({ id: game.id, mode: "own" });

    expect((await sessionFormOf(client, collection.id, game.id)).observations.map((f) => f.id)).toEqual([nose.id]);
  });

  it("refuses a session field's condition that reads anything but the Item's Attributes", async () => {
    const { client, game } = await gamesCollection();
    await client.level.setSessionFormMode({ id: game.id, mode: "own" });
    const tension = await client.field.create({ levelId: game.id, name: "Tension", form: "session", scale: oneToFive });
    const nose = await client.field.create({ levelId: game.id, name: "Nose", kind: "observation", config: { type: "text" } });

    await expect(
      client.field.setCondition({
        id: nose.id,
        condition: { version: 1, root: { type: "isSet", operand: { type: "rating", fieldId: tension.id } } },
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONDITION", data: { issues: [expect.objectContaining({ reason: "referenceNotAllowed" })] } });
    await expect(
      client.field.setCondition({
        id: tension.id,
        condition: { version: 1, root: { type: "isSet", operand: { type: "attribute", fieldId: nose.id } } },
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONDITION", data: { issues: [expect.objectContaining({ reason: "unknownField" })] } });
    expect((await client.field.list({ levelId: game.id })).map((f) => f.condition)).toEqual([undefined, undefined]);
  });
});
