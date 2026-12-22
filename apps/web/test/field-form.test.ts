import type { ObservationConfigInput, RatingScale } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

const oneToFive: RatingScale = { kind: "numeric", min: 1, max: 5, step: 1 };

async function whiskyCollection() {
  const client = createTestClient({ user: await createTestUser() });
  const collection = await client.collection.create({ name: "Whisky" });
  const [bottle] = collection.levels;
  if (!bottle) throw new Error("expected a Level");
  const item = await client.item.create({ collectionId: collection.id, levelId: bottle.id, name: "Lagavulin 16" });
  return { client, bottle, item };
}

describe("a Field's form", () => {
  it("is overall for a Rating field created without one, and absent on an Attribute", async () => {
    const { client, bottle } = await whiskyCollection();

    const region = await client.field.create({ levelId: bottle.id, name: "Region", config: { type: "text" } });
    const value = await client.field.create({ levelId: bottle.id, name: "Value", scale: oneToFive });

    expect(value).toMatchObject({ kind: "rating", form: "overall" });
    expect(region).not.toHaveProperty("form");
    expect(await client.field.list({ levelId: bottle.id })).toEqual([region, value]);
  });

  it("can be session for a Rating field", async () => {
    const { client, bottle } = await whiskyCollection();

    const fun = await client.field.create({ levelId: bottle.id, name: "Tonight", form: "session", scale: oneToFive });

    expect(fun).toMatchObject({ kind: "rating", form: "session", scale: oneToFive });
    expect(await client.field.list({ levelId: bottle.id })).toEqual([fun]);
  });

  it("is refused on an Attribute", async () => {
    const { client, bottle } = await whiskyCollection();

    await expect(
      client.field.create({ levelId: bottle.id, name: "Region", form: "overall", config: { type: "text" } } as never),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await client.field.list({ levelId: bottle.id })).toEqual([]);
  });
});

describe("Observation fields", () => {
  it.each<[string, ObservationConfigInput]>([
    ["free text", { type: "text" }],
    ["single choice", { type: "singleChoice", options: [{ label: "Unpeated" }, { label: "Heavily peated" }] }],
    ["multiple choice", { type: "multipleChoice", options: [{ label: "Vanilla" }, { label: "Oak" }, { label: "Smoke" }] }],
    ["a bounded scale", { type: "scale", scale: oneToFive }],
  ])("are created as %s on the session form", async (_name, config) => {
    const { client, bottle } = await whiskyCollection();

    const nose = await client.field.create({ levelId: bottle.id, name: "Nose", kind: "observation", config });

    expect(nose).toMatchObject({ kind: "observation", form: "session", name: "Nose", position: 0, config: { type: config.type } });
    expect(await client.field.list({ levelId: bottle.id })).toEqual([nose]);
  });

  it("mint a stable id for each new option", async () => {
    const { client, bottle } = await whiskyCollection();

    const palate = await client.field.create({
      levelId: bottle.id,
      name: "Palate",
      kind: "observation",
      config: { type: "multipleChoice", options: [{ label: "Vanilla" }, { label: "Smoke" }] },
    });
    const options = palate.kind === "observation" && palate.config.type === "multipleChoice" ? palate.config.options : [];
    const [vanilla, smoke] = options;
    if (!vanilla || !smoke) throw new Error("expected two options");

    const renamed = await client.field.updateConfig({
      id: palate.id,
      config: { type: "multipleChoice", options: [{ id: vanilla.id, label: "Vanilla pod" }, { id: smoke.id, label: "Smoke" }, { label: "Oak" }] },
    });

    expect(new Set(options.map((o) => o.id)).size).toBe(2);
    expect(renamed).toMatchObject({
      kind: "observation",
      config: { options: [{ id: vanilla.id, label: "Vanilla pod" }, { id: smoke.id, label: "Smoke" }, { label: "Oak" }] },
    });
  });

  it("are refused on the overall form", async () => {
    const { client, bottle } = await whiskyCollection();

    await expect(
      client.field.create({ levelId: bottle.id, name: "Nose", kind: "observation", form: "overall", config: { type: "text" } } as never),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await client.field.list({ levelId: bottle.id })).toEqual([]);
  });

  it("are refused with a type only Attributes have", async () => {
    const { client, bottle } = await whiskyCollection();

    await expect(
      client.field.create({ levelId: bottle.id, name: "ABV", kind: "observation", config: { type: "number" } } as never),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("can't take an Attribute's configuration, nor an Attribute an Observation's", async () => {
    const { client, bottle } = await whiskyCollection();
    const region = await client.field.create({ levelId: bottle.id, name: "Region", config: { type: "text" } });
    const nose = await client.field.create({ levelId: bottle.id, name: "Nose", kind: "observation", config: { type: "text" } });

    await expect(client.field.updateConfig({ id: nose.id, config: { type: "yesNo" } })).rejects.toMatchObject({
      code: "WRONG_KIND",
    });
    await expect(client.field.updateConfig({ id: region.id, config: { type: "scale", scale: oneToFive } })).rejects.toMatchObject({
      code: "WRONG_KIND",
    });
  });
});

describe("the Overall Rating", () => {
  it("takes only Rating fields on the overall form", async () => {
    const { client, bottle, item } = await whiskyCollection();
    const value = await client.field.create({ levelId: bottle.id, name: "Value", scale: oneToFive });
    const tonight = await client.field.create({ levelId: bottle.id, name: "Tonight", form: "session", scale: oneToFive });
    const complexity = await client.field.create({
      levelId: bottle.id,
      name: "Complexity",
      kind: "observation",
      config: { type: "scale", scale: oneToFive },
    });

    await client.rating.setOverall({ itemId: item.id, fields: { [value.id]: 4 } });
    for (const field of [tonight, complexity]) {
      await expect(client.rating.setOverall({ itemId: item.id, fields: { [field.id]: 4 } })).rejects.toMatchObject({
        code: "INVALID_FIELD",
      });
    }

    expect((await client.item.get({ id: item.id })).overallRating).toMatchObject({ fields: { [value.id]: 4 } });
  });
});
