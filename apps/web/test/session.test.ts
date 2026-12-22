import { randomUUID } from "node:crypto";
import type { SessionSaveInput } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

// Board Games: Game › Expansion, with Wingspan and two of its expansions, and
// Catan with one of its own.
async function boardGames() {
  const client = createTestClient({ user: await createTestUser() });
  const collection = await client.collection.create({ name: "Board Games", levels: ["Game", "Expansion"] });
  const [game, expansion] = collection.levels;
  if (!game || !expansion) throw new Error("expected two Levels");
  const create = (levelId: string, name: string, parentId?: string) =>
    client.item.create({ collectionId: collection.id, levelId, name, parentId });
  const wingspan = await create(game.id, "Wingspan");
  const european = await create(expansion.id, "European Expansion", wingspan.id);
  const oceania = await create(expansion.id, "Oceania Expansion", wingspan.id);
  const catan = await create(game.id, "Catan");
  const seafarers = await create(expansion.id, "Seafarers", catan.id);
  return { client, collection, wingspan, european, oceania, catan, seafarers };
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

describe("session.save", () => {
  it("creates a Session that session.get returns", async () => {
    const { client, wingspan, european } = await boardGames();
    const input = sessionInput(wingspan.id, { notes: "Played at the cabin", usedItemIds: [european.id] });

    const saved = await client.session.save(input);

    const expected = {
      id: input.id,
      item: { id: wingspan.id, name: "Wingspan" },
      occurredOn: "2026-12-19",
      occurredAt: "19:30",
      notes: "Played at the cabin",
      usedItems: [{ id: european.id, name: "European Expansion" }],
      participants: [],
      revision: 1,
      loggedAt: expect.any(String),
    };
    expect(saved).toEqual(expected);
    expect(await client.session.get({ id: input.id })).toEqual(expected);
  });
});

describe("session.save replaces the whole Session", () => {
  it("replaces the header and used Items, removing whatever the new save leaves out", async () => {
    const { client, wingspan, european, oceania } = await boardGames();
    const first = sessionInput(wingspan.id, { notes: "Cabin", usedItemIds: [european.id, oceania.id] });
    await client.session.save(first);

    const second = { ...first, occurredOn: "2026-12-18", occurredAt: null, notes: "", usedItemIds: [oceania.id] };
    const saved = await client.session.save(second);

    const expected = {
      id: first.id,
      item: { id: wingspan.id, name: "Wingspan" },
      occurredOn: "2026-12-18",
      occurredAt: null,
      notes: "",
      usedItems: [{ id: oceania.id, name: "Oceania Expansion" }],
      participants: [],
      revision: 2,
      loggedAt: expect.any(String),
    };
    expect(saved).toEqual(expected);
    expect(await client.session.get({ id: first.id })).toEqual(expected);
  });

  it("changes nothing when the same save is replayed, not even the revision", async () => {
    const { client, wingspan, european } = await boardGames();
    const input = sessionInput(wingspan.id, { notes: "Cabin", usedItemIds: [european.id] });
    const first = await client.session.save(input);

    const replayed = await client.session.save(input);

    expect(replayed).toEqual(first);
    expect(await client.session.get({ id: input.id })).toEqual(first);
    expect(await client.session.listForItem({ itemId: wingspan.id })).toHaveLength(1);
  });

  it("treats used Items listed in another order as the same save", async () => {
    const { client, wingspan, european, oceania } = await boardGames();
    const input = sessionInput(wingspan.id, { usedItemIds: [european.id, oceania.id] });
    await client.session.save(input);

    const replayed = await client.session.save({ ...input, usedItemIds: [oceania.id, european.id] });

    expect(replayed.revision).toBe(1);
  });

  it("converges on the last save when saves are replayed out of order", async () => {
    const { client, wingspan } = await boardGames();
    const input = sessionInput(wingspan.id);
    const v1 = { ...input, notes: "v1" };
    const v2 = { ...input, notes: "v2" };
    await client.session.save(v1);
    await client.session.save(v2);

    await client.session.save(v2);

    expect(await client.session.get({ id: input.id })).toMatchObject({ notes: "v2", revision: 2 });
  });

  it("trims notes", async () => {
    const { client, wingspan } = await boardGames();
    const saved = await client.session.save(sessionInput(wingspan.id, { notes: "  Cabin \n" }));
    expect(saved.notes).toBe("Cabin");
  });
});

describe("session.save checks", () => {
  it("rejects an Item that isn't a direct child as used, with INVALID_SESSION naming it", async () => {
    const { client, wingspan, european, seafarers } = await boardGames();
    const input = sessionInput(wingspan.id, { usedItemIds: [european.id, seafarers.id] });

    await expect(client.session.save(input)).rejects.toMatchObject({
      code: "INVALID_SESSION",
      defined: true,
      data: { issues: [{ kind: "usedItemNotChild", itemId: seafarers.id }] },
    });
    await expect(client.session.get({ id: input.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects a top-Level Item, the Item itself and a missing Item as used", async () => {
    const { client, wingspan, catan } = await boardGames();
    for (const usedId of [catan.id, wingspan.id, "no-such-item"]) {
      await expect(client.session.save(sessionInput(wingspan.id, { usedItemIds: [usedId] }))).rejects.toMatchObject({
        code: "INVALID_SESSION",
        data: { issues: [{ kind: "usedItemNotChild", itemId: usedId }] },
      });
    }
  });

  it("rejects an Item used twice with INVALID_SESSION", async () => {
    const { client, wingspan, european } = await boardGames();
    await expect(
      client.session.save(sessionInput(wingspan.id, { usedItemIds: [european.id, european.id] })),
    ).rejects.toMatchObject({
      code: "INVALID_SESSION",
      data: { issues: [{ kind: "usedItemRepeated", itemId: european.id }] },
    });
  });

  it("leaves the stored Session as it was when a later save is rejected", async () => {
    const { client, wingspan, european, seafarers } = await boardGames();
    const input = sessionInput(wingspan.id, { notes: "Cabin", usedItemIds: [european.id] });
    const first = await client.session.save(input);

    await expect(
      client.session.save({ ...input, notes: "Changed", usedItemIds: [seafarers.id] }),
    ).rejects.toMatchObject({ code: "INVALID_SESSION" });

    expect(await client.session.get({ id: input.id })).toEqual(first);
  });

  it("logs a Session for an Item at a deeper Level", async () => {
    const { client, european } = await boardGames();
    const saved = await client.session.save(sessionInput(european.id));
    expect(saved).toMatchObject({ item: { id: european.id }, usedItems: [] });
  });

  it("rejects an Item in someone else's Collection with NOT_FOUND", async () => {
    const { wingspan } = await boardGames();
    const stranger = createTestClient({ user: await createTestUser() });

    await expect(stranger.session.save(sessionInput(wingspan.id))).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
  });

  it("rejects an id already used by another User's Session with ID_CONFLICT, leaving it alone", async () => {
    const { client, wingspan } = await boardGames();
    const input = sessionInput(wingspan.id, { notes: "Mine" });
    const mine = await client.session.save(input);
    const other = await boardGames();

    await expect(other.client.session.save({ ...input, itemId: other.wingspan.id })).rejects.toMatchObject({
      code: "ID_CONFLICT",
      defined: true,
    });
    expect(await client.session.get({ id: input.id })).toEqual(mine);
  });

  it("rejects moving a Session to another Item with ID_CONFLICT", async () => {
    const { client, wingspan, catan } = await boardGames();
    const input = sessionInput(wingspan.id);
    await client.session.save(input);

    await expect(client.session.save({ ...input, itemId: catan.id })).rejects.toMatchObject({
      code: "ID_CONFLICT",
    });
  });

  it.each([
    ["an id that isn't a UUID", { id: "abc" }],
    ["an impossible date", { occurredOn: "2026-02-30" }],
    ["a time with seconds", { occurredAt: "19:30:00" }],
  ])("rejects %s as BAD_REQUEST", async (_, overrides) => {
    const { client, wingspan } = await boardGames();
    await expect(client.session.save(sessionInput(wingspan.id, overrides))).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("requires a signed-in User", async () => {
    const { wingspan } = await boardGames();
    const anonymous = createTestClient({ user: null });
    await expect(anonymous.session.save(sessionInput(wingspan.id))).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("session.delete", () => {
  it("deletes a Session", async () => {
    const { client, wingspan } = await boardGames();
    const input = sessionInput(wingspan.id);
    await client.session.save(input);

    await client.session.delete({ id: input.id });

    await expect(client.session.get({ id: input.id })).rejects.toMatchObject({ code: "NOT_FOUND", defined: true });
    expect(await client.session.listForItem({ itemId: wingspan.id })).toEqual([]);
  });

  it("succeeds when deleting a Session that's already gone, or never existed", async () => {
    const { client, wingspan } = await boardGames();
    const input = sessionInput(wingspan.id);
    await client.session.save(input);
    await client.session.delete({ id: input.id });

    await expect(client.session.delete({ id: input.id })).resolves.toBeUndefined();
    await expect(client.session.delete({ id: randomUUID() })).resolves.toBeUndefined();
  });

  it("leaves another User's Session alone", async () => {
    const { client, wingspan } = await boardGames();
    const input = sessionInput(wingspan.id);
    await client.session.save(input);
    const stranger = createTestClient({ user: await createTestUser() });

    await stranger.session.delete({ id: input.id });

    expect(await client.session.get({ id: input.id })).toMatchObject({ id: input.id });
  });
});

describe("session.get", () => {
  it("gives when the Session was first logged, which later saves keep", async () => {
    const { client, wingspan } = await boardGames();
    const input = sessionInput(wingspan.id);
    const before = new Date().toISOString();
    const logged = await client.session.save(input);
    const after = new Date().toISOString();

    expect(logged.loggedAt >= before && logged.loggedAt <= after).toBe(true);
    const edited = await client.session.save({ ...input, notes: "Edited" });
    expect(edited.loggedAt).toBe(logged.loggedAt);
    expect((await client.session.get({ id: input.id })).loggedAt).toBe(logged.loggedAt);
  });

  it("reads another User's Session as NOT_FOUND", async () => {
    const { client, wingspan } = await boardGames();
    const input = sessionInput(wingspan.id);
    await client.session.save(input);
    const stranger = createTestClient({ user: await createTestUser() });

    await expect(stranger.session.get({ id: input.id })).rejects.toMatchObject({ code: "NOT_FOUND", defined: true });
  });
});

describe("session.listForItem", () => {
  it("lists newest first: by day, then time with untimed last, then when logged", async () => {
    const { client, wingspan } = await boardGames();
    const save = (occurredOn: string, occurredAt: string | null, notes: string) =>
      client.session.save(sessionInput(wingspan.id, { occurredOn, occurredAt, notes }));
    await save("2026-12-01", "20:00", "oldest");
    await save("2026-12-19", null, "latest day, untimed, logged first");
    await save("2026-12-19", "09:00", "latest day, morning");
    await save("2026-12-19", null, "latest day, untimed, logged second");
    await save("2026-12-19", "21:00", "latest day, evening");

    const list = await client.session.listForItem({ itemId: wingspan.id });

    expect(list.map((s) => s.notes)).toEqual([
      "latest day, evening",
      "latest day, morning",
      "latest day, untimed, logged second",
      "latest day, untimed, logged first",
      "oldest",
    ]);
  });

  it("includes the parent's Sessions where the child Item was used, and only those", async () => {
    const { client, wingspan, european, oceania } = await boardGames();
    const withEuropean = sessionInput(wingspan.id, { occurredOn: "2026-12-10", usedItemIds: [european.id] });
    const withBoth = sessionInput(wingspan.id, { occurredOn: "2026-12-12", usedItemIds: [european.id, oceania.id] });
    const baseGame = sessionInput(wingspan.id, { occurredOn: "2026-12-14" });
    const ownSession = sessionInput(european.id, { occurredOn: "2026-12-11" });
    for (const input of [withEuropean, withBoth, baseGame, ownSession]) await client.session.save(input);

    const list = await client.session.listForItem({ itemId: european.id });

    expect(list.map((s) => s.id)).toEqual([withBoth.id, ownSession.id, withEuropean.id]);
    expect(list[0]?.item).toEqual({ id: wingspan.id, name: "Wingspan" });
    expect((await client.session.listForItem({ itemId: wingspan.id })).map((s) => s.id)).toEqual([
      baseGame.id,
      withBoth.id,
      withEuropean.id,
    ]);
  });

  it("drops a used child from its Sessions when the child is deleted", async () => {
    const { client, wingspan, european, oceania } = await boardGames();
    const input = sessionInput(wingspan.id, { usedItemIds: [european.id, oceania.id] });
    await client.session.save(input);

    await client.item.delete({ id: european.id });

    expect((await client.session.get({ id: input.id })).usedItems.map((i) => i.id)).toEqual([oceania.id]);
  });

  it("removes an Item's Sessions with the Item", async () => {
    const { client, wingspan, european } = await boardGames();
    const input = sessionInput(wingspan.id, { usedItemIds: [european.id] });
    await client.session.save(input);

    await client.item.delete({ id: wingspan.id, confirmed: true });

    await expect(client.session.get({ id: input.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects an Item in someone else's Collection with NOT_FOUND", async () => {
    const { wingspan } = await boardGames();
    const stranger = createTestClient({ user: await createTestUser() });
    await expect(stranger.session.listForItem({ itemId: wingspan.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
  });
});

describe("Session counts on Items", () => {
  it("item.get gives no Sessions and no last date for an Item never logged", async () => {
    const { client, wingspan } = await boardGames();
    expect(await client.item.get({ id: wingspan.id })).toMatchObject({ sessionCount: 0, lastSessionOn: null });
  });

  it("counts an Item's own Sessions and the parent's Sessions it was used in", async () => {
    const { client, wingspan, european, oceania } = await boardGames();
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-10", usedItemIds: [european.id] }));
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-11-02" }));
    await client.session.save(sessionInput(european.id, { occurredOn: "2026-12-01" }));

    expect(await client.item.get({ id: wingspan.id })).toMatchObject({ sessionCount: 2, lastSessionOn: "2026-12-10" });
    expect(await client.item.get({ id: european.id })).toMatchObject({ sessionCount: 2, lastSessionOn: "2026-12-10" });
    expect(await client.item.get({ id: oceania.id })).toMatchObject({ sessionCount: 0, lastSessionOn: null });
  });

  it("stops counting a Session once it's deleted or the child is no longer marked used", async () => {
    const { client, wingspan, european } = await boardGames();
    const input = sessionInput(wingspan.id, { usedItemIds: [european.id] });
    await client.session.save(input);

    await client.session.save({ ...input, usedItemIds: [] });
    expect(await client.item.get({ id: european.id })).toMatchObject({ sessionCount: 0, lastSessionOn: null });

    await client.session.delete({ id: input.id });
    expect(await client.item.get({ id: wingspan.id })).toMatchObject({ sessionCount: 0, lastSessionOn: null });
  });

  it("item.search gives each Item its count and last date, used-child Sessions included", async () => {
    const { client, collection, wingspan, european, oceania, seafarers } = await boardGames();
    const [game, expansion] = collection.levels;
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-10", usedItemIds: [european.id] }));
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-12", usedItemIds: [european.id] }));
    await client.session.save(sessionInput(oceania.id, { occurredOn: "2026-10-05" }));

    const games = await client.item.search({ collectionId: collection.id, levelId: game?.id ?? "" });
    const expansions = await client.item.search({ collectionId: collection.id, levelId: expansion?.id ?? "" });

    expect(games.items.map(({ name, sessionCount, lastSessionOn }) => ({ name, sessionCount, lastSessionOn }))).toEqual([
      { name: "Wingspan", sessionCount: 2, lastSessionOn: "2026-12-12" },
      { name: "Catan", sessionCount: 0, lastSessionOn: null },
    ]);
    expect(
      expansions.items.map(({ id, sessionCount, lastSessionOn }) => ({ id, sessionCount, lastSessionOn })),
    ).toEqual([
      { id: european.id, sessionCount: 2, lastSessionOn: "2026-12-12" },
      { id: oceania.id, sessionCount: 1, lastSessionOn: "2026-10-05" },
      { id: seafarers.id, sessionCount: 0, lastSessionOn: null },
    ]);
  });
});
