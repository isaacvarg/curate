import { randomUUID } from "node:crypto";
import type { Expression, ItemSearchSort, RatingScale, SessionParticipantInput, SessionSaveInput, User } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

type TestClient = ReturnType<typeof createTestClient>;

const zeroToTen: RatingScale = { kind: "numeric", min: 0, max: 10, step: 1 };
const moods: RatingScale = { kind: "labels", labels: ["Meh", "Fun", "Brilliant"] };

// Board games: Games with Expansions under them, both on the default 1–5
// Overall Verdict. Wingspan has the European Expansion.
async function boardGames() {
  const user = await createTestUser();
  const client = createTestClient({ user });
  const collection = await client.collection.create({ name: "Board games", levels: ["Game", "Expansion"] });
  const [game, expansionLevel] = collection.levels;
  if (!game || !expansionLevel) throw new Error("expected two Levels");
  const wingspan = await client.item.create({ collectionId: collection.id, levelId: game.id, name: "Wingspan" });
  const european = await client.item.create({
    collectionId: collection.id,
    levelId: expansionLevel.id,
    parentId: wingspan.id,
    name: "European Expansion",
  });
  return { user, client, collection, game, expansionLevel, wingspan, european };
}

function me(user: User, verdict: number | string | null): SessionParticipantInput {
  return { id: randomUUID(), person: { type: "user", userId: user.id }, verdict, fields: {}, notes: "" };
}

function guest(guestId: string, verdict: number | string | null): SessionParticipantInput {
  return { id: randomUUID(), person: { type: "guest", guestId }, verdict, fields: {}, notes: "" };
}

async function logSession(client: TestClient, itemId: string, overrides: Partial<SessionSaveInput> = {}) {
  return client.session.save({
    id: randomUUID(),
    itemId,
    occurredOn: "2026-12-19",
    occurredAt: null,
    notes: "",
    usedItemIds: [],
    participants: [],
    ...overrides,
  });
}

async function valueOf(client: TestClient, itemId: string) {
  return (await client.item.get({ id: itemId })).value;
}

describe("Item value, by default (Overall Verdict then Session average)", () => {
  it("is set on a new Collection", async () => {
    const { collection, client } = await boardGames();

    expect(collection.itemValueSource).toBe("overallThenSessionAverage");
    expect((await client.collection.get({ id: collection.id })).itemValueSource).toBe("overallThenSessionAverage");
  });

  it("is my Overall Verdict, else my Session average, else unrated", async () => {
    const { user, client, wingspan } = await boardGames();
    expect(await valueOf(client, wingspan.id)).toBeNull();

    await logSession(client, wingspan.id, { participants: [me(user, 2)] });
    await logSession(client, wingspan.id, { participants: [me(user, 5)] });
    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 0.625, display: 3.5 });

    await client.rating.setOverall({ itemId: wingspan.id, verdict: 4 });
    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 0.75, display: 4 });
  });
});

describe("collection.setItemValueSource", () => {
  it("changes the source, for every Item in the Collection", async () => {
    const { user, client, collection, wingspan } = await boardGames();
    await client.rating.setOverall({ itemId: wingspan.id, verdict: 5 });
    await logSession(client, wingspan.id, { participants: [me(user, 1)] });

    const updated = await client.collection.setItemValueSource({ id: collection.id, source: "sessionAverage" });

    expect(updated.itemValueSource).toBe("sessionAverage");
    expect((await client.collection.get({ id: collection.id })).itemValueSource).toBe("sessionAverage");
    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 0, display: 1 });
  });

  it("reads another User's Collection as missing", async () => {
    const { collection } = await boardGames();
    const stranger = createTestClient({ user: await createTestUser() });

    await expect(
      stranger.collection.setItemValueSource({ id: collection.id, source: "overall" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", defined: true });
  });

  it("rejects a source that isn't one of the six", async () => {
    const { client, collection } = await boardGames();

    await expect(
      client.collection.setItemValueSource({ id: collection.id, source: "median" as "overall" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("Item value through the procedures, by source", () => {
  it("overall: my Overall Verdict only, unrated without one", async () => {
    const { user, client, collection, wingspan } = await boardGames();
    await client.collection.setItemValueSource({ id: collection.id, source: "overall" });
    await logSession(client, wingspan.id, { participants: [me(user, 5)] });
    expect(await valueOf(client, wingspan.id)).toBeNull();

    await client.rating.setOverall({ itemId: wingspan.id, verdict: 2 });
    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 0.25, display: 2 });
  });

  it("sessionAverage: my own Session Verdicts on the Session Verdict's scale, shown on the Overall Verdict's", async () => {
    const { user, client, collection, game, wingspan } = await boardGames();
    await client.level.setSessionFormMode({ id: game.id, mode: "own" });
    await client.level.updateSessionVerdict({ id: game.id, scale: zeroToTen });
    await client.collection.setItemValueSource({ id: collection.id, source: "sessionAverage" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    await client.rating.setOverall({ itemId: wingspan.id, verdict: 1 });

    // 5 and 10 on 0–10 are 0.5 and 1: averaging 0.75, which is 4 on 1–5. Sam's 0 isn't mine.
    await logSession(client, wingspan.id, { participants: [me(user, 5), guest(sam.id, 0)] });
    await logSession(client, wingspan.id, { participants: [me(user, 10)] });
    await logSession(client, wingspan.id, { participants: [me(user, null)] });

    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 0.75, display: 4 });
  });

  it("latestSession: my Verdict in the latest Session by date, then time, then when it was logged", async () => {
    const { user, client, collection, wingspan } = await boardGames();
    await client.collection.setItemValueSource({ id: collection.id, source: "latestSession" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });

    await logSession(client, wingspan.id, { occurredOn: "2026-12-20", occurredAt: "21:00", participants: [me(user, 2)] });
    await logSession(client, wingspan.id, { occurredOn: "2026-12-20", occurredAt: "21:00", participants: [me(user, 4)] });
    await logSession(client, wingspan.id, { occurredOn: "2026-12-20", occurredAt: null, participants: [me(user, 1)] });
    await logSession(client, wingspan.id, { occurredOn: "2026-12-01", occurredAt: "23:00", participants: [me(user, 5)] });
    // Later, but only Sam has a Verdict.
    await logSession(client, wingspan.id, { occurredOn: "2026-12-21", participants: [me(user, null), guest(sam.id, 5)] });

    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 0.75, display: 4 });
  });

  it("participantAverage: everyone's Session Verdicts, Guests included", async () => {
    const { user, client, collection, wingspan } = await boardGames();
    await client.collection.setItemValueSource({ id: collection.id, source: "participantAverage" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const bea = await client.guest.upsert({ id: randomUUID(), name: "Bea" });

    // 2, 5 and 2 are 0.25, 1 and 0.25: averaging 0.5. Bea gave none.
    await logSession(client, wingspan.id, { participants: [me(user, 2), guest(sam.id, 5), guest(bea.id, null)] });
    await logSession(client, wingspan.id, { participants: [guest(sam.id, 2)] });

    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 0.5, display: 3 });
  });

  it("childAverage: the average of the children's values, each childless child counted at its default value but shown unrated", async () => {
    const { user, client, collection, expansionLevel, wingspan, european } = await boardGames();
    await client.level.updateVerdict({ id: expansionLevel.id, scale: moods });
    const oceania = await client.item.create({
      collectionId: collection.id,
      levelId: expansionLevel.id,
      parentId: wingspan.id,
      name: "Oceania Expansion",
    });
    await client.item.create({ collectionId: collection.id, levelId: expansionLevel.id, parentId: wingspan.id, name: "Asia" });
    await client.collection.setItemValueSource({ id: collection.id, source: "childAverage" });
    // Wingspan's own ratings don't count.
    await client.rating.setOverall({ itemId: wingspan.id, verdict: 1 });
    expect(await valueOf(client, wingspan.id)).toBeNull();

    // European: Overall "Brilliant" (1). Oceania: only Sessions, my "Fun" (0.5). Asia: unrated.
    await client.rating.setOverall({ itemId: european.id, verdict: "Brilliant" });
    await logSession(client, oceania.id, { participants: [me(user, "Fun")] });

    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 0.75, display: 4 });
    expect(await valueOf(client, european.id)).toBeNull();
  });

  it("doesn't count Sessions where the Item was only used toward its Verdict-based value", async () => {
    const { user, client, collection, wingspan, european } = await boardGames();
    await client.collection.setItemValueSource({ id: collection.id, source: "sessionAverage" });

    await logSession(client, wingspan.id, { usedItemIds: [european.id], participants: [me(user, 5)] });

    expect(await valueOf(client, wingspan.id)).toEqual({ unit: 1, display: 5 });
    const expansion = await client.item.get({ id: european.id });
    expect(expansion.sessionCount).toBe(1);
    expect(expansion.value).toBeNull();
  });
});

describe("item.get's value inputs", () => {
  it("gives what the Item's value is worked out from, for the phone to work it out again", async () => {
    const { user, client, wingspan } = await boardGames();
    await client.rating.setOverall({ itemId: wingspan.id, verdict: 4 });
    const session = await logSession(client, wingspan.id, { participants: [me(user, 2)] });

    expect((await client.item.get({ id: wingspan.id })).valueInput).toEqual({
      source: "overallThenSessionAverage",
      verdictScale: { kind: "numeric", min: 1, max: 5, step: 1 },
      sessionVerdictScale: { kind: "numeric", min: 1, max: 5, step: 1 },
      overallVerdict: 4,
      sessions: [
        {
          id: session.id,
          used: false,
          occurredOn: "2026-12-19",
          occurredAt: null,
          loggedAt: session.loggedAt,
          verdicts: [{ mine: true, verdict: 2 }],
        },
      ],
      children: null,
    });
  });

  it("gives the children's values already worked out, for the average of child Items", async () => {
    const { client, collection, wingspan, european } = await boardGames();
    await client.collection.setItemValueSource({ id: collection.id, source: "childAverage" });
    await client.rating.setOverall({ itemId: european.id, verdict: 2 });

    expect((await client.item.get({ id: wingspan.id })).valueInput).toMatchObject({
      source: "childAverage",
      children: [{ value: { unit: 0.25, display: 2 } }],
    });
    // The deepest Level has no children.
    expect((await client.item.get({ id: european.id })).valueInput).toMatchObject({ children: null });
  });
});

describe("item.search and item.list", () => {
  it("return each Item's value", async () => {
    const { user, client, collection, game, wingspan } = await boardGames();
    const azul = await client.item.create({ collectionId: collection.id, levelId: game.id, name: "Azul" });
    await client.rating.setOverall({ itemId: wingspan.id, verdict: 4 });
    await logSession(client, azul.id, { participants: [me(user, 2)] });
    const expected = {
      [wingspan.id]: { unit: 0.75, display: 4 },
      [azul.id]: { unit: 0.25, display: 2 },
    };

    const searched = await client.item.search({ collectionId: collection.id, levelId: game.id });
    expect(Object.fromEntries(searched.items.map((i) => [i.id, i.value]))).toEqual(expected);

    const listed = await client.item.list({ collectionId: collection.id });
    expect(Object.fromEntries(listed.map((i) => [i.id, i.value]))).toEqual(expected);
  });

  it("follow the Collection's source, child Items included", async () => {
    const { client, collection, expansionLevel, wingspan, european } = await boardGames();
    await client.collection.setItemValueSource({ id: collection.id, source: "childAverage" });
    await client.rating.setOverall({ itemId: european.id, verdict: 3 });

    // The Expansion has no children, so it shows unrated; Wingspan counts it at 3.
    const searched = await client.item.search({ collectionId: collection.id, levelId: expansionLevel.id });
    expect(searched.items.map((i) => i.value)).toEqual([null]);
    const listed = await client.item.list({ collectionId: collection.id });
    expect(listed.map((i) => [i.id, i.value])).toEqual([[wingspan.id, { unit: 0.5, display: 3 }]]);
    const children = await client.item.list({ collectionId: collection.id, parentId: wingspan.id });
    expect(children.map((i) => i.value)).toEqual([null]);
  });
});

// Four Games on the default 1–5 Verdict, chosen so that every source ranks
// them differently, with my friend Sam as a Guest:
// - Wingspan: Overall 5; one Session, me 1 and Sam 3; its Expansion is rated 3.
// - Azul: no Overall; Sessions on the 1st (me 2) and the 10th (me 4, Sam 5);
//   its Expansion is rated 1.
// - Catan: Overall 2, no Sessions, no Expansions.
// - Root: nothing at all, so unrated under every source.
async function gameNight() {
  const { user, client, collection, game, expansionLevel, wingspan, european } = await boardGames();
  const azul = await client.item.create({ collectionId: collection.id, levelId: game.id, name: "Azul" });
  const catan = await client.item.create({ collectionId: collection.id, levelId: game.id, name: "Catan" });
  await client.item.create({ collectionId: collection.id, levelId: game.id, name: "Root" });
  const azulExpansion = await client.item.create({
    collectionId: collection.id,
    levelId: expansionLevel.id,
    parentId: azul.id,
    name: "Crystal Mosaic",
  });
  const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });

  await client.rating.setOverall({ itemId: wingspan.id, verdict: 5 });
  await logSession(client, wingspan.id, { participants: [me(user, 1), guest(sam.id, 3)] });
  await client.rating.setOverall({ itemId: european.id, verdict: 3 });
  await logSession(client, azul.id, { occurredOn: "2026-12-01", participants: [me(user, 2)] });
  await logSession(client, azul.id, { occurredOn: "2026-12-10", participants: [me(user, 4), guest(sam.id, 5)] });
  await client.rating.setOverall({ itemId: azulExpansion.id, verdict: 1 });
  await client.rating.setOverall({ itemId: catan.id, verdict: 2 });

  const search = async (input: { filter?: Expression; sort?: ItemSearchSort }) =>
    (await client.item.search({ collectionId: collection.id, levelId: game.id, ...input })).items.map((i) => i.name);
  return { client, collection, game, search };
}

const valueAtLeast = (value: number | string): Expression => ({
  version: 1,
  root: {
    type: "compare",
    op: ">=",
    left: { type: "itemValue" },
    right: typeof value === "number" ? { type: "number", value } : { type: "text", value },
  },
});
const unrated: Expression = { version: 1, root: { type: "isNotSet", operand: { type: "itemValue" } } };

describe("item.search by the Item's value", () => {
  it.each([
    // Values (Wingspan, Azul, Catan): 5, 3, 2.
    ["overallThenSessionAverage", ["Catan", "Azul", "Wingspan"], ["Wingspan", "Azul"]],
    // 5, unrated, 2.
    ["overall", ["Catan", "Wingspan"], ["Wingspan"]],
    // 1, 3, unrated.
    ["sessionAverage", ["Wingspan", "Azul"], ["Azul"]],
    // 1, 4, unrated.
    ["latestSession", ["Wingspan", "Azul"], ["Azul"]],
    // 2, 3.67, unrated.
    ["participantAverage", ["Wingspan", "Azul"], ["Azul"]],
    // 3, 1, unrated.
    ["childAverage", ["Azul", "Wingspan"], ["Wingspan"]],
  ] as const)("%s: sorts by the value, unrated Items last either way, and filters on it", async (source, rated, atLeastThree) => {
    const { client, collection, search } = await gameNight();
    await client.collection.setItemValueSource({ id: collection.id, source });
    const unratedNames = ["Wingspan", "Azul", "Catan", "Root"].filter((name) => !rated.includes(name as never));

    expect(await search({ sort: { by: "value", direction: "asc" } })).toEqual([...rated, ...unratedNames]);
    expect(await search({ sort: { by: "value", direction: "desc" } })).toEqual([...[...rated].reverse(), ...unratedNames]);
    expect(await search({ filter: valueAtLeast(3) })).toEqual(atLeastThree);
    expect(await search({ filter: unrated })).toEqual(unratedNames);
  });

  it("filters before sorting by the value", async () => {
    const { search } = await gameNight();
    expect(await search({ filter: valueAtLeast(2), sort: { by: "value", direction: "desc" } })).toEqual(["Wingspan", "Azul", "Catan"]);
  });

  it("sorts by the 0–1 value, so Items shown with the same label keep their order, and filters on the label shown", async () => {
    const { user, client, collection, expansionLevel, wingspan } = await boardGames();
    await client.level.updateVerdict({ id: expansionLevel.id, scale: moods });
    const make = (name: string) =>
      client.item.create({ collectionId: collection.id, levelId: expansionLevel.id, parentId: wingspan.id, name });
    // All three show as "Brilliant": 0.75, 1 and 0.83.
    const fair = await make("Fair");
    const best = await make("Best");
    const good = await make("Good");
    await logSession(client, fair.id, { participants: [me(user, "Fun")] });
    await logSession(client, fair.id, { participants: [me(user, "Brilliant")] });
    await client.rating.setOverall({ itemId: best.id, verdict: "Brilliant" });
    for (const verdict of ["Fun", "Brilliant", "Brilliant"]) await logSession(client, good.id, { participants: [me(user, verdict)] });
    const search = async (input: { filter?: Expression; sort?: ItemSearchSort }) =>
      (await client.item.search({ collectionId: collection.id, levelId: expansionLevel.id, ...input })).items.map((i) => i.name);

    expect(await search({ sort: { by: "value", direction: "desc" } })).toEqual(["Best", "Good", "Fair", "European Expansion"]);
    expect(await search({ filter: valueAtLeast("Brilliant") })).toEqual(["Fair", "Best", "Good"]);
  });

  it("rejects an Item value filter that doesn't fit the Overall Verdict's scale", async () => {
    const { client, collection, game } = await gameNight();
    await expect(
      client.item.search({ collectionId: collection.id, levelId: game.id, filter: valueAtLeast(6) }),
    ).rejects.toMatchObject({ code: "INVALID_FILTER" });
  });

  it("rejects the Item value in a field's condition", async () => {
    const { client, game } = await gameNight();
    const notes = await client.field.create({ levelId: game.id, name: "Notes", config: { type: "text" } });
    await expect(client.field.setCondition({ id: notes.id, condition: valueAtLeast(3) })).rejects.toMatchObject({
      code: "INVALID_CONDITION",
    });
  });
});
