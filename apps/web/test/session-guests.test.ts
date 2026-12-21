import { randomUUID } from "node:crypto";
import type { RatingScale, SessionParticipantInput, SessionSaveInput, User } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { createTestClient, createTestUser } from "./harness";

const oneToFive: RatingScale = { kind: "numeric", min: 1, max: 5, step: 1 };

// Board games: one Level with a Fun session-form Rating field (the form is
// "same as Overall", so it's an overall Rating field) and Wingspan in it.
async function boardGames() {
  const user = await createTestUser();
  const client = createTestClient({ user });
  const collection = await client.collection.create({ name: "Board games", levels: ["Game"] });
  const [level] = collection.levels;
  if (!level) throw new Error("expected a Level");
  const fun = await client.field.create({ levelId: level.id, name: "Fun", scale: oneToFive });
  const wingspan = await client.item.create({ collectionId: collection.id, levelId: level.id, name: "Wingspan" });
  return { user, client, collection, levelId: level.id, fun, wingspan };
}

function me(user: User, overrides: Partial<SessionParticipantInput> = {}): SessionParticipantInput {
  return { id: randomUUID(), person: { type: "user", userId: user.id }, verdict: null, fields: {}, notes: "", ...overrides };
}

function guest(guestId: string, overrides: Partial<SessionParticipantInput> = {}): SessionParticipantInput {
  return { id: randomUUID(), person: { type: "guest", guestId }, verdict: null, fields: {}, notes: "", ...overrides };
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

describe("session.save with Guests", () => {
  it("saves any number of Guests as Participants, each with their own values", async () => {
    const { user, client, fun, wingspan } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const bea = await client.guest.upsert({ id: randomUUID(), name: "Bea" });
    const participants = [
      me(user, { verdict: 4, fields: { [fun.id]: 5 } }),
      guest(sam.id, { verdict: 2, fields: { [fun.id]: 3 }, notes: "Too long for Sam" }),
      guest(bea.id),
    ];
    const input = sessionInput(wingspan.id, { participants });

    const saved = await client.session.save(input);

    const expected = [
      { id: participants[0]?.id, person: { type: "user", id: user.id, name: user.name }, verdict: 4, fields: { [fun.id]: 5 }, notes: "" },
      {
        id: participants[1]?.id,
        person: { type: "guest", id: sam.id, name: "Sam" },
        verdict: 2,
        fields: { [fun.id]: 3 },
        notes: "Too long for Sam",
      },
      { id: participants[2]?.id, person: { type: "guest", id: bea.id, name: "Bea" }, verdict: null, fields: {}, notes: "" },
    ];
    expect(saved.participants).toEqual(expected);
    expect((await client.session.get({ id: input.id })).participants).toEqual(expected);
  });

  it("rejects the same Guest twice in one Session, saving nothing", async () => {
    const { client, wingspan } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const again = guest(sam.id);
    const input = sessionInput(wingspan.id, { participants: [guest(sam.id), again] });

    await expect(client.session.save(input)).rejects.toMatchObject({
      code: "INVALID_SESSION",
      defined: true,
      data: { issues: [{ kind: "participantRepeated", participantId: again.id }] },
    });
    await expect(client.session.get({ id: input.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses another User's Guest the same as one that doesn't exist", async () => {
    const { client, wingspan } = await boardGames();
    const theirs = createTestClient({ user: await createTestUser() });
    const theirSam = await theirs.guest.upsert({ id: randomUUID(), name: "Sam" });
    const borrowed = guest(theirSam.id);
    const missing = guest(randomUUID());

    await expect(
      client.session.save(sessionInput(wingspan.id, { participants: [borrowed, missing] })),
    ).rejects.toMatchObject({
      code: "INVALID_SESSION",
      data: {
        issues: [
          { kind: "participantNotAllowed", participantId: borrowed.id },
          { kind: "participantNotAllowed", participantId: missing.id },
        ],
      },
    });
  });

  it("keeps the revision when a save with Guests is replayed", async () => {
    const { client, fun, wingspan } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const input = sessionInput(wingspan.id, { participants: [guest(sam.id, { verdict: 3, fields: { [fun.id]: 4 } })] });

    const first = await client.session.save(input);
    const replay = await client.session.save(input);

    expect(replay).toEqual(first);
    expect(replay.revision).toBe(1);
  });

  it("swaps one Guest for another under the same Participant id", async () => {
    const { client, wingspan } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const bea = await client.guest.upsert({ id: randomUUID(), name: "Bea" });
    const participant = guest(sam.id, { notes: "Won" });
    const input = sessionInput(wingspan.id, { participants: [participant] });
    await client.session.save(input);

    const saved = await client.session.save({
      ...input,
      participants: [{ ...participant, person: { type: "guest", guestId: bea.id } }],
    });

    expect(saved.participants).toEqual([
      { id: participant.id, person: { type: "guest", id: bea.id, name: "Bea" }, verdict: null, fields: {}, notes: "Won" },
    ]);
    expect(saved.revision).toBe(2);
  });

  it("reads a Guest's current name after a rename", async () => {
    const { client, wingspan } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const input = sessionInput(wingspan.id, { participants: [guest(sam.id)] });
    await client.session.save(input);

    await client.guest.upsert({ id: sam.id, name: "Sam K." });

    await expect(client.session.get({ id: input.id })).resolves.toMatchObject({
      participants: [{ person: { type: "guest", id: sam.id, name: "Sam K." } }],
    });
  });
});

describe("session.defaultParticipants", () => {
  it("is null before the caller has logged a Session in the Collection", async () => {
    const { client, collection } = await boardGames();

    await expect(client.session.defaultParticipants({ collectionId: collection.id })).resolves.toBeNull();
  });

  it("gives the people of the caller's most recent Session in the Collection, in their order", async () => {
    const { user, client, collection, levelId, wingspan } = await boardGames();
    const azul = await client.item.create({ collectionId: collection.id, levelId, name: "Azul" });
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const bea = await client.guest.upsert({ id: randomUUID(), name: "Bea" });
    const ana = await client.guest.upsert({ id: randomUUID(), name: "Ana" });
    // Newest by day, then time (untimed last within a day): the Azul game at 21:00.
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-18", occurredAt: "23:00", participants: [guest(ana.id)] }));
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-19", occurredAt: null, participants: [guest(bea.id)] }));
    await client.session.save(
      sessionInput(azul.id, { occurredOn: "2026-12-19", occurredAt: "21:00", participants: [guest(sam.id), me(user), guest(bea.id)] }),
    );
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-19", occurredAt: "20:00", participants: [guest(ana.id)] }));

    await expect(client.session.defaultParticipants({ collectionId: collection.id })).resolves.toEqual([
      { type: "guest", id: sam.id, name: "Sam" },
      { type: "user", id: user.id, name: user.name },
      { type: "guest", id: bea.id, name: "Bea" },
    ]);
  });

  it("breaks a tie on day and time by the Session logged last", async () => {
    const { client, collection, wingspan } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    const bea = await client.guest.upsert({ id: randomUUID(), name: "Bea" });
    await client.session.save(sessionInput(wingspan.id, { participants: [guest(sam.id)] }));
    await client.session.save(sessionInput(wingspan.id, { participants: [guest(bea.id)] }));

    await expect(client.session.defaultParticipants({ collectionId: collection.id })).resolves.toEqual([
      { type: "guest", id: bea.id, name: "Bea" },
    ]);
  });

  it("is empty when the most recent Session had nobody taking part", async () => {
    const { user, client, collection, wingspan } = await boardGames();
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-18", participants: [me(user)] }));
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-19", participants: [] }));

    await expect(client.session.defaultParticipants({ collectionId: collection.id })).resolves.toEqual([]);
  });

  it("only looks at Sessions in that Collection", async () => {
    const { client, collection, wingspan } = await boardGames();
    const sam = await client.guest.upsert({ id: randomUUID(), name: "Sam" });
    await client.session.save(sessionInput(wingspan.id, { occurredOn: "2026-12-01", participants: [guest(sam.id)] }));
    const whiskies = await client.collection.create({ name: "Whiskies", levels: ["Whisky"] });
    const [whisky] = whiskies.levels;
    if (!whisky) throw new Error("expected a Level");
    const talisker = await client.item.create({ collectionId: whiskies.id, levelId: whisky.id, name: "Talisker 10" });
    await client.session.save(sessionInput(talisker.id, { occurredOn: "2026-12-19", participants: [] }));

    await expect(client.session.defaultParticipants({ collectionId: collection.id })).resolves.toEqual([
      { type: "guest", id: sam.id, name: "Sam" },
    ]);
  });

  it("reads another User's Collection as missing", async () => {
    const { collection } = await boardGames();
    const stranger = createTestClient({ user: await createTestUser() });

    await expect(stranger.session.defaultParticipants({ collectionId: collection.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
  });
});
