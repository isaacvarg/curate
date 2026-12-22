import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

async function signedIn() {
  return createTestClient({ user: await createTestUser() });
}

describe("guest.upsert", () => {
  it("creates a Guest with the phone's id, and guest.list shows it", async () => {
    const client = await signedIn();
    const id = randomUUID();

    const sam = await client.guest.upsert({ id, name: "Sam" });

    expect(sam).toEqual({ id, name: "Sam" });
    await expect(client.guest.list()).resolves.toEqual([{ id, name: "Sam" }]);
  });

  it("yields one Guest when the same upsert is replayed", async () => {
    const client = await signedIn();
    const upsert = { id: randomUUID(), name: "Sam" };

    await client.guest.upsert(upsert);
    await expect(client.guest.upsert(upsert)).resolves.toEqual(upsert);

    await expect(client.guest.list()).resolves.toEqual([upsert]);
  });

  it("refuses a second Guest whose name differs only in case, naming the one that has it", async () => {
    const client = await signedIn();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });

    await expect(client.guest.upsert({ id: randomUUID(), name: "  sAM " })).rejects.toMatchObject({
      code: "GUEST_NAME_TAKEN",
      defined: true,
      data: { guestId: sam.id },
    });
    await expect(client.guest.list()).resolves.toEqual([sam]);
  });

  it("renames the caller's own Guest, including a change of case only", async () => {
    const client = await signedIn();
    const id = randomUUID();
    await client.guest.upsert({ id, name: "Sam" });

    await expect(client.guest.upsert({ id, name: "SAM" })).resolves.toEqual({ id, name: "SAM" });
    await expect(client.guest.upsert({ id, name: "Sam K." })).resolves.toEqual({ id, name: "Sam K." });
    await expect(client.guest.list()).resolves.toEqual([{ id, name: "Sam K." }]);
  });
});

describe("guest.list", () => {
  it("orders by name ignoring case, character by character, as the phone does", async () => {
    const client = await signedIn();
    const joan = await client.guest.upsert({ id: randomUUID(), name: "Joan" });
    const joAnne = await client.guest.upsert({ id: randomUUID(), name: "jo-anne" });

    await expect(client.guest.list()).resolves.toEqual([joAnne, joan]);
  });
});

describe("Guests are private to their owner", () => {
  it("lists only the caller's own Guests, by name ignoring case", async () => {
    const mine = await signedIn();
    const theirs = await signedIn();
    const zoe = await mine.guest.upsert({ id: randomUUID(), name: "zoe" });
    const alex = await mine.guest.upsert({ id: randomUUID(), name: "Alex" });
    await theirs.guest.upsert({ id: randomUUID(), name: "Bea" });

    await expect(mine.guest.list()).resolves.toEqual([alex, zoe]);
  });

  it("lets two Users each have a Guest of the same name", async () => {
    const mine = await signedIn();
    const theirs = await signedIn();
    await theirs.guest.upsert({ id: randomUUID(), name: "Sam" });

    await expect(mine.guest.upsert({ id: randomUUID(), name: "Sam" })).resolves.toMatchObject({ name: "Sam" });
  });

  it("refuses an upsert with another User's Guest id with ID_CONFLICT, leaving it untouched", async () => {
    const mine = await signedIn();
    const theirs = await signedIn();
    const sam = await theirs.guest.upsert({ id: randomUUID(), name: "Sam" });

    await expect(mine.guest.upsert({ id: sam.id, name: "Mine now" })).rejects.toMatchObject({
      code: "ID_CONFLICT",
      defined: true,
    });
    await expect(theirs.guest.list()).resolves.toEqual([sam]);
    await expect(mine.guest.list()).resolves.toEqual([]);
  });

  it("needs a signed-in caller", async () => {
    const anonymous = createTestClient({ user: null });

    await expect(anonymous.guest.list()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
