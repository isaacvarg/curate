import { randomUUID } from "node:crypto";
import type { RatingScale, SessionParticipantInput, SessionSaveInput, User } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

const oneToFive: RatingScale = { kind: "numeric", min: 1, max: 5, step: 1 };

async function signedIn() {
  return createTestClient({ user: await createTestUser() });
}

// Board games: one Level with a Fun Rating field, Wingspan and Azul in it.
async function boardGames() {
  const user = await createTestUser();
  const client = createTestClient({ user });
  const collection = await client.collection.create({ name: "Board games", levels: ["Game"] });
  const [level] = collection.levels;
  if (!level) throw new Error("expected a Level");
  const fun = await client.field.create({ levelId: level.id, name: "Fun", scale: oneToFive });
  const wingspan = await client.item.create({ collectionId: collection.id, levelId: level.id, name: "Wingspan" });
  const azul = await client.item.create({ collectionId: collection.id, levelId: level.id, name: "Azul" });
  return { user, client, fun, wingspan, azul };
}

function me(user: User, overrides: Partial<SessionParticipantInput> = {}): SessionParticipantInput {
  return { id: randomUUID(), person: { type: "user", userId: user.id }, verdict: null, fields: {}, notes: "", ...overrides };
}

function guest(guestId: string, overrides: Partial<SessionParticipantInput> = {}): SessionParticipantInput {
  return { id: randomUUID(), person: { type: "guest", guestId }, verdict: null, fields: {}, notes: "", ...overrides };
}

function sessionInput(itemId: string, participants: SessionParticipantInput[]): SessionSaveInput {
  return {
    id: randomUUID(),
    itemId,
    occurredOn: "2026-12-19",
    occurredAt: "19:30",
    notes: "",
    usedItemIds: [],
    participants,
  };
}

describe("guest.rename", () => {
  it("renames the caller's Guest, including a change of case only", async () => {
    const client = await signedIn();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });

    await expect(client.guest.rename({ id: sam.id, name: "SAM" })).resolves.toEqual({ id: sam.id, name: "SAM" });
    await expect(client.guest.rename({ id: sam.id, name: "  Sam K. " })).resolves.toEqual({ id: sam.id, name: "Sam K." });
    await expect(client.guest.list()).resolves.toEqual([{ id: sam.id, name: "Sam K." }]);
  });

  it("refuses a name another of the caller's Guests has, ignoring case, naming that Guest", async () => {
    const client = await signedIn();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const bea = await client.guest.upsert({ id: randomUUID(), name: "Bea" });

    await expect(client.guest.rename({ id: bea.id, name: "sAM" })).rejects.toMatchObject({
      code: "GUEST_NAME_TAKEN",
      defined: true,
      data: { guestId: sam.id },
    });
    await expect(client.guest.list()).resolves.toEqual([bea, sam]);
  });

  it("treats another User's Guest as missing, leaving it untouched", async () => {
    const mine = await signedIn();
    const theirs = await signedIn();
    const sam = await theirs.guest.upsert({ id: randomUUID(), name: "Sam" });

    await expect(mine.guest.rename({ id: sam.id, name: "Mine now" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
    await expect(mine.guest.rename({ id: randomUUID(), name: "Nobody" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(theirs.guest.list()).resolves.toEqual([sam]);
  });
});

describe("guest.delete", () => {
  it("deletes a Guest who is in no Session", async () => {
    const client = await signedIn();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const bea = await client.guest.upsert({ id: randomUUID(), name: "Bea" });

    await client.guest.delete({ id: sam.id });

    await expect(client.guest.list()).resolves.toEqual([bea]);
  });

  it("refuses while the Guest is in any Session, saying in how many, and keeps them", async () => {
    const { user, client, wingspan, azul } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const played = sessionInput(wingspan.id, [me(user), guest(sam.id, { verdict: 4 })]);
    await client.session.save(played);
    await client.session.save(sessionInput(azul.id, [guest(sam.id)]));

    await expect(client.guest.delete({ id: sam.id })).rejects.toMatchObject({
      code: "GUEST_IN_USE",
      defined: true,
      data: { sessionCount: 2 },
    });
    await expect(client.guest.list()).resolves.toEqual([sam]);
    expect((await client.session.get({ id: played.id })).participants[1]).toMatchObject({
      person: { type: "guest", id: sam.id, name: "Sam" },
      verdict: 4,
    });
  });

  it("can delete the Guest once their Sessions are gone", async () => {
    const { client, wingspan } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const played = sessionInput(wingspan.id, [guest(sam.id)]);
    await client.session.save(played);
    await client.session.delete({ id: played.id });

    await client.guest.delete({ id: sam.id });

    await expect(client.guest.list()).resolves.toEqual([]);
  });

  it("leaves another User's Guest alone, as if it didn't exist", async () => {
    const mine = await signedIn();
    const theirs = await signedIn();
    const sam = await theirs.guest.upsert({ id: randomUUID(), name: "Sam" });

    await mine.guest.delete({ id: sam.id });
    await mine.guest.delete({ id: randomUUID() });

    await expect(theirs.guest.list()).resolves.toEqual([sam]);
  });
});

describe("guest.merge", () => {
  it("makes every Participant of the source the target, keeping their values, and removes the source", async () => {
    const { user, client, fun, wingspan, azul } = await boardGames();
    const sammy = await client.guest.upsert({ id: randomUUID(), name: "Sammy" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const asSammy = guest(sammy.id, { verdict: 4, fields: { [fun.id]: 5 }, notes: "Loved the eggs" });
    const first = sessionInput(wingspan.id, [me(user), asSammy]);
    const second = sessionInput(azul.id, [guest(sam.id, { verdict: 3 })]);
    await client.session.save(first);
    await client.session.save(second);

    await expect(client.guest.merge({ sourceId: sammy.id, targetId: sam.id })).resolves.toEqual(sam);

    await expect(client.guest.list()).resolves.toEqual([sam]);
    const rewritten = await client.session.get({ id: first.id });
    expect(rewritten.participants[1]).toEqual({
      id: asSammy.id,
      person: { type: "guest", id: sam.id, name: "Sam" },
      verdict: 4,
      fields: { [fun.id]: 5 },
      notes: "Loved the eggs",
    });
    // The phone's copy of a rewritten Session is out of date.
    expect(rewritten.revision).toBe(2);
    expect((await client.session.get({ id: second.id })).participants).toMatchObject([
      { person: { type: "guest", id: sam.id }, verdict: 3 },
    ]);
  });

  it("refuses to merge two Guests who share a Session, naming those Sessions and changing nothing", async () => {
    const { user, client, wingspan, azul } = await boardGames();
    const sammy = await client.guest.upsert({ id: randomUUID(), name: "Sammy" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const together = sessionInput(wingspan.id, [me(user), guest(sammy.id, { verdict: 2 }), guest(sam.id, { verdict: 5 })]);
    const apart = sessionInput(azul.id, [guest(sammy.id)]);
    await client.session.save(together);
    await client.session.save(apart);

    await expect(client.guest.merge({ sourceId: sammy.id, targetId: sam.id })).rejects.toMatchObject({
      code: "GUESTS_SHARE_SESSIONS",
      defined: true,
      data: { sessionIds: [together.id] },
    });

    await expect(client.guest.list()).resolves.toEqual([sam, sammy]);
    expect((await client.session.get({ id: together.id })).participants).toHaveLength(3);
    expect((await client.session.get({ id: apart.id })).participants).toMatchObject([{ person: { id: sammy.id } }]);
  });

  it("merges two Guests who share a Session when told to keep the target's values there", async () => {
    const { user, client, fun, wingspan, azul } = await boardGames();
    const sammy = await client.guest.upsert({ id: randomUUID(), name: "Sammy" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const asSam = guest(sam.id, { verdict: 5, fields: { [fun.id]: 4 }, notes: "Sam's own" });
    const together = sessionInput(wingspan.id, [me(user), guest(sammy.id, { verdict: 2 }), asSam]);
    const apart = sessionInput(azul.id, [guest(sammy.id, { verdict: 1 })]);
    await client.session.save(together);
    await client.session.save(apart);

    await client.guest.merge({ sourceId: sammy.id, targetId: sam.id, keepTargetValues: true });

    await expect(client.guest.list()).resolves.toEqual([sam]);
    const kept = await client.session.get({ id: together.id });
    expect(kept.participants).toEqual([
      expect.objectContaining({ person: { type: "user", id: user.id, name: user.name } }),
      { id: asSam.id, person: { type: "guest", id: sam.id, name: "Sam" }, verdict: 5, fields: { [fun.id]: 4 }, notes: "Sam's own" },
    ]);
    expect(kept.revision).toBe(2);
    expect((await client.session.get({ id: apart.id })).participants).toMatchObject([
      { person: { type: "guest", id: sam.id }, verdict: 1 },
    ]);
  });

  it("treats another User's Guest, on either side, as missing", async () => {
    const mine = await signedIn();
    const theirs = await signedIn();
    const sam = await mine.guest.upsert({ id: randomUUID(), name: "Sam" });
    const their = await theirs.guest.upsert({ id: randomUUID(), name: "Bea" });

    await expect(mine.guest.merge({ sourceId: their.id, targetId: sam.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
    await expect(mine.guest.merge({ sourceId: sam.id, targetId: their.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(mine.guest.list()).resolves.toEqual([sam]);
    await expect(theirs.guest.list()).resolves.toEqual([their]);
  });

  it("won't merge a Guest into itself", async () => {
    const client = await signedIn();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });

    await expect(client.guest.merge({ sourceId: sam.id, targetId: sam.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(client.guest.list()).resolves.toEqual([sam]);
  });

  it("leaves a later save naming the merged-away Guest refused", async () => {
    const { client, wingspan } = await boardGames();
    const sammy = await client.guest.upsert({ id: randomUUID(), name: "Sammy" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    await client.guest.merge({ sourceId: sammy.id, targetId: sam.id });
    const stale = guest(sammy.id);

    await expect(client.session.save(sessionInput(wingspan.id, [stale]))).rejects.toMatchObject({
      code: "INVALID_SESSION",
      data: { issues: [{ kind: "participantNotAllowed", participantId: stale.id }] },
    });
  });
});

describe("guest.upsert of a Guest merged away", () => {
  it("refuses to bring the merged Guest back, naming the Guest they were merged into", async () => {
    const client = await signedIn();
    const sammy = await client.guest.upsert({ id: randomUUID(), name: "Sammy" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    await client.guest.merge({ sourceId: sammy.id, targetId: sam.id });

    // A rename of Sammy queued on the phone before the merge, replayed after it.
    await expect(client.guest.upsert({ id: sammy.id, name: "Sammy B" })).rejects.toMatchObject({
      code: "GUEST_MERGED",
      defined: true,
      data: { targetId: sam.id },
    });
    await expect(client.guest.list()).resolves.toEqual([sam]);
  });

  it("names the Guest they ended up in when the target was merged on in turn", async () => {
    const client = await signedIn();
    const sammy = await client.guest.upsert({ id: randomUUID(), name: "Sammy" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const samK = await client.guest.upsert({ id: randomUUID(), name: "Sam K." });
    await client.guest.merge({ sourceId: sammy.id, targetId: sam.id });
    await client.guest.merge({ sourceId: sam.id, targetId: samK.id });

    await expect(client.guest.upsert({ id: sammy.id, name: "Sammy" })).rejects.toMatchObject({
      code: "GUEST_MERGED",
      data: { targetId: samK.id },
    });
  });

  it("reads as an id conflict for another User, revealing nothing", async () => {
    const client = await signedIn();
    const sammy = await client.guest.upsert({ id: randomUUID(), name: "Sammy" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    await client.guest.merge({ sourceId: sammy.id, targetId: sam.id });
    const stranger = await signedIn();

    await expect(stranger.guest.upsert({ id: sammy.id, name: "Sammy" })).rejects.toMatchObject({ code: "ID_CONFLICT" });
  });
});
