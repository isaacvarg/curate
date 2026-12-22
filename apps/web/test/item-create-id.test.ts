import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

async function beerCollection() {
  const client = createTestClient({ user: await createTestUser() });
  const collection = await client.collection.create({ name: "Beer", levels: ["Brewery", "Beer"] });
  const [brewery, beer] = collection.levels;
  if (!brewery || !beer) throw new Error("expected two Levels");
  return { client, collection, levels: { brewery, beer } };
}

describe("item.create with a phone-generated id", () => {
  it("creates the Item with that id", async () => {
    const { client, collection, levels } = await beerCollection();
    const id = randomUUID();

    const item = await client.item.create({ id, collectionId: collection.id, levelId: levels.brewery.id, name: "Cantillon" });

    expect(item.id).toBe(id);
    await expect(client.item.get({ id })).resolves.toMatchObject({ id, name: "Cantillon" });
  });

  it("yields one Item when the same create is replayed", async () => {
    const { client, collection, levels } = await beerCollection();
    const create = { id: randomUUID(), collectionId: collection.id, levelId: levels.brewery.id, name: "Cantillon" };

    const first = await client.item.create(create);
    const replay = await client.item.create(create);

    expect(replay).toEqual(first);
    const items = await client.item.list({ collectionId: collection.id });
    expect(items.map((i) => i.id)).toEqual([create.id]);
  });

  it("rejects an id that belongs to another User's Item with ID_CONFLICT, leaving it untouched", async () => {
    const theirs = await beerCollection();
    const id = randomUUID();
    await theirs.client.item.create({ id, collectionId: theirs.collection.id, levelId: theirs.levels.brewery.id, name: "Cantillon" });
    const mine = await beerCollection();

    await expect(
      mine.client.item.create({ id, collectionId: mine.collection.id, levelId: mine.levels.brewery.id, name: "Mine now" }),
    ).rejects.toMatchObject({ code: "ID_CONFLICT", defined: true });
    await expect(theirs.client.item.get({ id })).resolves.toMatchObject({ name: "Cantillon" });
    await expect(mine.client.item.list({ collectionId: mine.collection.id })).resolves.toEqual([]);
  });

  it("rejects reusing an id for an Item somewhere else in the Collection with ID_CONFLICT", async () => {
    const { client, collection, levels } = await beerCollection();
    const brewery = await client.item.create({ collectionId: collection.id, levelId: levels.brewery.id, name: "Cantillon" });
    const id = randomUUID();
    await client.item.create({ id, collectionId: collection.id, levelId: levels.brewery.id, name: "Drie Fonteinen" });

    await expect(
      client.item.create({ id, collectionId: collection.id, levelId: levels.beer.id, parentId: brewery.id, name: "Gueuze" }),
    ).rejects.toMatchObject({ code: "ID_CONFLICT", defined: true });
  });
});
