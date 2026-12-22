import { createORPCClient, ORPCError } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import {
  type Contract,
  defaultVerdict,
  type Guest,
  type ItemCreateInput,
  type ItemSummary,
  type Session,
  type SessionContext,
  type SessionSaveInput,
} from "@repo/shared";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStorage } from "./outbox";
import { createQueryClient } from "./query-cache";
import {
  type Change,
  discardEffects,
  existingGuestOf,
  guestsShown,
  itemShown,
  itemsShown,
  openSync,
  sessionShown,
  sessionsShown,
  syncCounts,
  waitingOn,
} from "./sync";

const wingspan = { id: "wingspan", name: "Wingspan" };

// Query keys only depend on the procedure, so these match the app's.
const orpc = createTanstackQueryUtils(createORPCClient<ContractRouterClient<Contract>>({ call: async () => undefined }));

// A stand-in for the server behind the phone's oRPC client. It keeps Sessions
// by their phone-generated id, as the real API does, so a replay overwrites
// rather than duplicates. With the network off, every call fails the way
// fetch does with no connection.
function fakeServer() {
  const sessions = new Map<string, Session>();
  const items = new Map<string, ItemSummary>();
  const guests = new Map<string, Guest>();
  const calls: string[] = [];
  const state = {
    online: true,
    reject: undefined as ((path: string, input: any) => Error | undefined) | undefined,
    // The app is killed after the server applies the next call, before the reply arrives.
    killAfterNextApply: false,
  };
  const handlers: Record<string, (input: any) => unknown> = {
    "session.save": (input: SessionSaveInput) => {
      const previous = sessions.get(input.id);
      const saved: Session = {
        id: input.id,
        item: wingspan,
        occurredOn: input.occurredOn,
        occurredAt: input.occurredAt,
        notes: input.notes,
        usedItems: input.usedItemIds.map((id) => ({ id, name: id })),
        participants: [],
        revision: (previous?.revision ?? 0) + 1,
        loggedAt: previous?.loggedAt ?? "2026-12-19T20:00:00.000Z",
      };
      sessions.set(input.id, saved);
      return saved;
    },
    "session.delete": (input: { id: string }) => {
      sessions.delete(input.id);
    },
    "item.create": (input: ItemCreateInput & { id: string }) => {
      const item: ItemSummary = {
        id: input.id,
        name: input.name,
        levelId: input.levelId,
        parentId: input.parentId ?? null,
        overallRating: null,
      };
      items.set(input.id, item);
      return item;
    },
    "guest.upsert": (input: Guest) => {
      guests.set(input.id, input);
      return input;
    },
  };
  const client: ContractRouterClient<Contract> = createORPCClient({
    async call(path: readonly string[], input: unknown) {
      const name = path.join(".");
      if (!state.online) throw new TypeError("Network request failed");
      const error = state.reject?.(name, input);
      if (error) throw error;
      calls.push(`${name} ${(input as { id: string }).id}`);
      const result = handlers[name]?.(input);
      if (state.killAfterNextApply) {
        state.killAfterNextApply = false;
        await new Promise(() => {});
      }
      return result;
    },
  });
  return { client, sessions, items, guests, calls, state };
}

// The phone's connection, as TanStack's onlineManager reports it: online
// unless set otherwise.
function fakeNetwork() {
  const listeners = new Set<(online: boolean) => void>();
  let current = true;
  return {
    isOnline: () => current,
    subscribe(listener: (online: boolean) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(online: boolean) {
      current = online;
      for (const listener of listeners) listener(online);
    },
  };
}

// The Item's Level asks for nothing but the Verdict, and the Item has no
// children: enough for a valid Session with no Participants.
const context: SessionContext = {
  childItemIds: [],
  loggerId: "me",
  level: { overallVerdict: defaultVerdict, sessionForm: { mode: "sameAsOverall" } },
  fields: [],
  attributes: {},
  guestIds: [],
};

function saveInput(id: string, change: Partial<SessionSaveInput> = {}): SessionSaveInput {
  return {
    id,
    itemId: wingspan.id,
    occurredOn: "2026-12-19",
    occurredAt: "19:30",
    notes: "",
    usedItemIds: [],
    participants: [],
    ...change,
  };
}

// What the editor shows for a save before the server has it.
function shownOf(save: SessionSaveInput, revision = 0): Session {
  return {
    id: save.id,
    item: wingspan,
    occurredOn: save.occurredOn,
    occurredAt: save.occurredAt,
    notes: save.notes,
    usedItems: save.usedItemIds.map((id) => ({ id, name: id })),
    participants: [],
    revision,
    loggedAt: "2026-12-19T20:00:00.000Z",
  };
}

const opened: { close(): void }[] = [];

async function open(server: ReturnType<typeof fakeServer>, storage = memoryStorage(), network = fakeNetwork()) {
  const queryClient = createQueryClient();
  const sync = await openSync({
    client: server.client,
    storage,
    queryClient,
    network,
    // Long enough that no test sees a retry it didn't ask for.
    retry: { baseDelayMs: 60_000, maxDelayMs: 60_000 },
  });
  opened.push(sync);
  return { sync, queryClient, network };
}

afterEach(() => {
  for (const sync of opened.splice(0)) sync.close();
});

describe("Session sync", () => {
  it("shows a Session logged with no connection at once in its Item's history, marked pending", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);

    const save = saveInput("s1");
    const result = await sync.saveSession(save, { shown: shownOf(save), context });

    expect(result).toEqual({ success: true });
    expect(sessionsShown(wingspan.id, [], sync.changes())).toEqual([{ ...shownOf(save), sync: "pending" }]);
    expect(server.sessions.size).toBe(0);
  });

  it("rejects a Session that breaks the shared rules on the phone, without queuing it", async () => {
    const server = fakeServer();
    const { sync } = await open(server);

    // A used Item that isn't a child, and the logger listed twice.
    const save = saveInput("s1", {
      usedItemIds: ["catan"],
      participants: [
        { id: "00000000-0000-4000-8000-000000000001", person: { type: "user", userId: "me" }, verdict: null, fields: {}, notes: "" },
        { id: "00000000-0000-4000-8000-000000000002", person: { type: "user", userId: "me" }, verdict: null, fields: {}, notes: "" },
      ],
    });
    const result = await sync.saveSession(save, { shown: shownOf(save), context });

    expect(result).toEqual({
      success: false,
      issues: [
        { kind: "usedItemNotChild", itemId: "catan" },
        { kind: "participantRepeated", participantId: "00000000-0000-4000-8000-000000000002" },
      ],
    });
    expect(sync.changes()).toEqual([]);
    await sync.flush();
    expect(server.calls).toEqual([]);
  });

  it("sends what was queued, in order, once the phone is back online, and keeps showing it after", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync, queryClient, network } = await open(server);
    // The history as last loaded, before going offline.
    const historyKey = orpc.session.listForItem.queryKey({ input: { itemId: wingspan.id } });
    queryClient.setQueryData(historyKey, []);

    const first = saveInput("s1", { occurredOn: "2026-12-18" });
    const second = saveInput("s2", { occurredOn: "2026-12-19" });
    await sync.saveSession(first, { shown: shownOf(first), context });
    await sync.saveSession(second, { shown: shownOf(second), context });
    // A second edit of the first before reconnecting replaces the queued one.
    const edited = { ...first, notes: "Rematch" };
    await sync.saveSession(edited, { shown: shownOf(edited), context });
    expect(sync.changes().map((c) => c.status)).toEqual(["pending", "pending"]);

    server.state.online = true;
    network.set(true);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));

    expect(server.calls).toEqual(["session.save s2", "session.save s1"]);
    expect([...server.sessions.values()].map((s) => [s.id, s.notes])).toEqual([
      ["s2", ""],
      ["s1", "Rematch"],
    ]);
    // The history shows the server's Sessions, newest first, with no badge.
    const history = sessionsShown(wingspan.id, queryClient.getQueryData(historyKey) ?? [], sync.changes());
    expect(history.map((s) => [s.id, s.sync, s.revision])).toEqual([
      ["s2", undefined, 1],
      ["s1", undefined, 1],
    ]);
  });

  it("edits and deletes a synced Session with no connection, showing each change at once", async () => {
    const server = fakeServer();
    const { sync, queryClient, network } = await open(server);
    const historyKey = orpc.session.listForItem.queryKey({ input: { itemId: wingspan.id } });
    const sessionKey = orpc.session.get.queryKey({ input: { id: "s1" } });
    const logged = saveInput("s1");
    const kept = saveInput("s2", { occurredOn: "2026-12-01" });
    for (const save of [logged, kept]) await sync.saveSession(save, { shown: shownOf(save), context });
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));
    queryClient.setQueryData(historyKey, [server.sessions.get("s1")!, server.sessions.get("s2")!]);
    queryClient.setQueryData(sessionKey, server.sessions.get("s1"));

    server.state.online = false;
    const edited = { ...logged, notes: "Rematch" };
    await sync.saveSession(edited, { shown: shownOf(edited, 1), context });
    expect(sessionShown("s1", queryClient.getQueryData(sessionKey), sync.changes())).toEqual({
      session: { ...shownOf(edited, 1), sync: "pending" },
      deleted: false,
    });

    await sync.deleteSession("s1");
    expect(sessionShown("s1", queryClient.getQueryData(sessionKey), sync.changes())).toEqual({
      session: undefined,
      deleted: true,
    });
    expect(sessionsShown(wingspan.id, queryClient.getQueryData(historyKey) ?? [], sync.changes()).map((s) => s.id)).toEqual(["s2"]);

    server.state.online = true;
    network.set(true);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));
    expect([...server.sessions.keys()]).toEqual(["s2"]);
    expect(sessionShown("s1", queryClient.getQueryData(sessionKey), sync.changes()).session).toBeUndefined();
    expect(sessionsShown(wingspan.id, queryClient.getQueryData(historyKey) ?? [], sync.changes()).map((s) => s.id)).toEqual(["s2"]);
  });

  it("keeps queued changes, and shows them as pending, after the app restarts", async () => {
    const server = fakeServer();
    server.state.online = false;
    const storage = memoryStorage();
    const before = await open(server, storage);
    const save = saveInput("s1");
    await before.sync.saveSession(save, { shown: shownOf(save), context });
    before.sync.close();

    const after = await open(server, storage);

    expect(sessionsShown(wingspan.id, [], after.sync.changes())).toEqual([{ ...shownOf(save), sync: "pending" }]);
    server.state.online = true;
    await after.sync.flush();
    expect([...server.sessions.keys()]).toEqual(["s1"]);
    expect(after.sync.changes()).toEqual([]);
  });

  it("finishes a sync the app was killed in the middle of, without logging anything twice", async () => {
    const server = fakeServer();
    server.state.online = false;
    const storage = memoryStorage();
    const killed = await open(server, storage);
    const first = saveInput("s1");
    const second = saveInput("s2");
    for (const save of [first, second]) await killed.sync.saveSession(save, { shown: shownOf(save), context });

    server.state.online = true;
    server.state.killAfterNextApply = true;
    void killed.sync.flush();
    await vi.waitFor(() => expect(server.calls).toEqual(["session.save s1"]));
    killed.sync.close();

    // Opening it again on launch sends what's left by itself.
    const reopened = await open(server, storage);
    await vi.waitFor(() => expect(reopened.sync.changes()).toEqual([]));

    expect(server.calls).toEqual(["session.save s1", "session.save s1", "session.save s2"]);
    expect([...server.sessions.keys()]).toEqual(["s1", "s2"]);
    expect(reopened.sync.changes()).toEqual([]);
  });

  it("marks a change the server refuses as needing attention, and sends the rest", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    const refused = saveInput("s1");
    const fine = saveInput("s2");
    for (const save of [refused, fine]) await sync.saveSession(save, { shown: shownOf(save), context });

    server.state.online = true;
    server.state.reject = (path, input) =>
      path === "session.save" && input.id === "s1"
        ? new ORPCError("NOT_FOUND", { defined: true, status: 404, message: "Item not found." })
        : undefined;
    await sync.flush();

    expect(sync.changes()).toEqual([expect.objectContaining({ status: "needs-attention", reason: "Item not found." })]);
    expect([...server.sessions.keys()]).toEqual(["s2"]);
    expect(sessionsShown(wingspan.id, [], sync.changes())).toEqual([{ ...shownOf(refused), sync: "needs-attention" }]);
  });

  it("queues a Session with a Guest Participant behind any queued write of that Guest", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);

    const save = saveInput("s1", {
      participants: [
        { id: "00000000-0000-4000-8000-000000000001", person: { type: "guest", guestId: "sam" }, verdict: null, fields: {}, notes: "" },
      ],
    });
    const result = await sync.saveSession(save, { shown: shownOf(save), context: { ...context, guestIds: ["sam"] } });

    expect(result).toEqual({ success: true });
    // A Guest upsert is queued under the Guest's id, so the save waits on it
    // (and is held if it's parked).
    expect(sync.changes()[0]?.mutation.refs).toContain("sam");
  });

  it("keeps a change pending while the server fails for a while", async () => {
    const server = fakeServer();
    const { sync } = await open(server);
    server.state.reject = () => new ORPCError("SERVICE_UNAVAILABLE", { status: 503 });

    const save = saveInput("s1");
    await sync.saveSession(save, { shown: shownOf(save), context });
    await sync.flush();

    expect(sync.changes().map((c) => c.status)).toEqual(["pending"]);
  });

  it("places a waiting Session in each history it belongs to, newest first, untimed last within a day", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    const withChild = { ...context, childItemIds: ["expansion"] };
    const synced = (id: string, occurredOn: string, occurredAt: string | null): Session =>
      shownOf(saveInput(id, { occurredOn, occurredAt }), 1);
    const history = [synced("a", "2026-12-20", null), synced("b", "2026-12-19", "20:00"), synced("c", "2026-12-19", null)];

    const used = saveInput("new", { occurredOn: "2026-12-19", occurredAt: "18:00", usedItemIds: ["expansion"] });
    await sync.saveSession(used, { shown: shownOf(used), context: withChild });

    expect(sessionsShown(wingspan.id, history, sync.changes()).map((s) => s.id)).toEqual(["a", "b", "new", "c"]);
    expect(sessionsShown("expansion", [], sync.changes()).map((s) => s.id)).toEqual(["new"]);

    // Editing it to leave the expansion out takes it out of the expansion's history.
    const unused = { ...used, usedItemIds: [] };
    await sync.saveSession(unused, { shown: shownOf(unused), context: withChild });
    expect(sessionsShown("expansion", [], sync.changes())).toEqual([]);
  });

  it("keeps an edited Session among others at the same day and time in the order they were logged", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    const synced = (id: string, loggedAt: string): Session => ({
      ...shownOf(saveInput(id, { occurredOn: "2026-12-19", occurredAt: null }), 1),
      loggedAt,
    });
    const history = [synced("c", "2026-12-19T22:00:00.000Z"), synced("b", "2026-12-19T21:00:00.000Z"), synced("a", "2026-12-19T20:00:00.000Z")];

    const edit = saveInput("b", { occurredOn: "2026-12-19", occurredAt: null, notes: "Edited" });
    await sync.saveSession(edit, { shown: { ...shownOf(edit, 1), loggedAt: "2026-12-19T21:00:00.000Z" }, context });

    expect(sessionsShown(wingspan.id, history, sync.changes()).map((s) => s.id)).toEqual(["c", "b", "a"]);
  });

  it("counts the changes waiting to sync, and those needing attention", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    expect(syncCounts(sync.changes())).toEqual({ waiting: 0, needsAttention: 0 });

    const first = saveInput("s1");
    const second = saveInput("s2");
    for (const save of [first, second, { ...first, notes: "Again" }]) {
      await sync.saveSession(save, { shown: shownOf(save), context });
    }
    await sync.deleteSession("s3");
    // Two saves of s1 count once: only the latest is sent.
    expect(syncCounts(sync.changes())).toEqual({ waiting: 3, needsAttention: 0 });

    server.state.online = true;
    server.state.reject = (path, input) =>
      input.id === "s2" ? new ORPCError("NOT_FOUND", { defined: true, status: 404, message: "Item not found." }) : undefined;
    await sync.flush();
    expect(syncCounts(sync.changes())).toEqual({ waiting: 0, needsAttention: 1 });
  });
});


// Phone-generated ids, as the app makes them.
const ids = {
  stout: "00000000-0000-4000-8000-0000000000a1",
  porter: "00000000-0000-4000-8000-0000000000a2",
  sam: "00000000-0000-4000-8000-0000000000b1",
  kim: "00000000-0000-4000-8000-0000000000b2",
};

// A beer under a brewery in a beer Collection.
const cellar = { id: "cellar", name: "Cellar Brewing", levelId: "breweries" };
function beerInput(id: string, name: string): ItemCreateInput & { id: string } {
  return { id, collectionId: "beers", levelId: "beer", parentId: cellar.id, name };
}

describe("Items and Guests created on the phone", () => {
  it("shows an Item created with no connection at once in its list, marked pending, and sends it once", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync, queryClient, network } = await open(server);
    const listKey = orpc.item.list.queryKey({ input: { collectionId: "beers", parentId: cellar.id } });
    queryClient.setQueryData(listKey, []);

    const result = await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] });

    expect(result).toEqual({ success: true });
    // A new Item is unrated, so it has no value yet.
    const stout = { id: ids.stout, name: "Basement Stout", levelId: "beer", parentId: cellar.id, overallRating: null, value: null };
    expect(itemsShown("beers", cellar.id, queryClient.getQueryData(listKey) ?? [], sync.changes())).toEqual([
      { ...stout, sync: "pending" },
    ]);
    // Only in the list it was added to.
    expect(itemsShown("beers", undefined, [], sync.changes())).toEqual([]);

    server.state.online = true;
    network.set(true);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));
    await sync.flush();

    expect(server.calls).toEqual([`item.create ${ids.stout}`]);
    // The list keeps showing it, now as the server has it.
    expect(itemsShown("beers", cellar.id, queryClient.getQueryData(listKey) ?? [], sync.changes())).toEqual([stout]);
  });

  it("adds a Guest created with no connection to a Session, and sends the Guest, then the Session, once each", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync, queryClient, network } = await open(server);
    const guestsKey = orpc.guest.list.queryKey();
    queryClient.setQueryData(guestsKey, [{ id: ids.kim, name: "Kim" }]);

    expect(await sync.upsertGuest({ id: ids.sam, name: " Sam " })).toEqual({ success: true });
    const guests = guestsShown(queryClient.getQueryData(guestsKey) ?? [], sync.changes());
    expect(guests).toEqual([{ id: ids.kim, name: "Kim" }, { id: ids.sam, name: "Sam", sync: "pending" }]);

    const save = saveInput("s1", { participants: [guestTakingPart(ids.sam)] });
    const result = await sync.saveSession(save, {
      shown: shownOf(save),
      context: { ...context, guestIds: guests.map((guest) => guest.id) },
    });
    expect(result).toEqual({ success: true });

    server.state.online = true;
    network.set(true);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));
    await sync.flush();

    expect(server.calls).toEqual([`guest.upsert ${ids.sam}`, "session.save s1"]);
    expect(guestsShown(queryClient.getQueryData(guestsKey) ?? [], sync.changes())).toEqual([
      { id: ids.kim, name: "Kim" },
      { id: ids.sam, name: "Sam" },
    ]);
  });

  it("opens an Item created with no connection before the server has it, unrated and with nothing logged", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);

    await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] });

    expect(itemShown(ids.stout, undefined, sync.changes())).toEqual({
      id: ids.stout,
      name: "Basement Stout",
      collectionId: "beers",
      levelId: "beer",
      parentId: cellar.id,
      breadcrumb: [cellar],
      overallRating: null,
      value: null,
      sessionCount: 0,
      lastSessionOn: null,
      childCount: 0,
      attributes: {},
      sync: "pending",
    });
    expect(itemShown(ids.porter, undefined, sync.changes())).toBeUndefined();
  });

  it("adds an Item straight to the server when online, without queuing it", async () => {
    const server = fakeServer();
    const { sync, queryClient } = await open(server);
    const listKey = orpc.item.list.queryKey({ input: { collectionId: "beers", parentId: cellar.id } });
    queryClient.setQueryData(listKey, []);

    expect(await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] })).toEqual({ success: true });

    expect(server.calls).toEqual([`item.create ${ids.stout}`]);
    expect(sync.changes()).toEqual([]);
    expect(queryClient.getQueryData(listKey)).toEqual([
      { id: ids.stout, name: "Basement Stout", levelId: "beer", parentId: cellar.id, overallRating: null, value: null },
    ]);
  });

  it("says why the server refused an Item added online, without queuing it", async () => {
    const server = fakeServer();
    const { sync } = await open(server);
    server.state.reject = (path) =>
      path === "item.create"
        ? new ORPCError("INVALID_STRUCTURE", { defined: true, status: 422, message: "An Item here needs a parent." })
        : undefined;

    expect(await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] })).toEqual({
      success: false,
      message: "This Item can't go here. Go back and try again.",
    });
    expect(sync.changes()).toEqual([]);

    server.state.reject = () => new ORPCError("SERVICE_UNAVAILABLE", { status: 503 });
    expect(await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] })).toEqual({
      success: false,
      message: "Couldn't add the Item. Try again.",
    });
    expect(sync.changes()).toEqual([]);
  });

  it("queues an Item added while the connection is down, even if the phone thought it was online", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);

    expect(await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] })).toEqual({ success: true });

    expect(sync.changes().map((c) => [c.mutation.recordId, c.status])).toEqual([[ids.stout, "pending"]]);
  });

  it("queues an Item under one still waiting to sync, behind it, even when online", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync, network } = await open(server);
    network.set(false);
    await sync.createItem({ ...beerInput(ids.stout, "Cellar"), parentId: undefined, levelId: "brewery" }, { breadcrumb: [] });
    server.state.reject = (path) => (path === "item.create" ? new ORPCError("SERVICE_UNAVAILABLE", { status: 503 }) : undefined);
    server.state.online = true;
    network.set(true);
    await sync.flush();

    await sync.createItem({ ...beerInput(ids.porter, "Porter"), parentId: ids.stout }, { breadcrumb: [] });

    expect(sync.changes().map((c) => c.mutation.recordId)).toEqual([ids.stout, ids.porter]);
    server.state.reject = undefined;
    await sync.flush();
    expect(server.calls).toEqual([`item.create ${ids.stout}`, `item.create ${ids.porter}`]);
  });

  it("refuses a new Item with no name on the phone, without queuing it", async () => {
    const server = fakeServer();
    const { sync } = await open(server);

    const result = await sync.createItem(beerInput(ids.stout, "  "), { breadcrumb: [cellar] });

    expect(result).toEqual({ success: false, message: "Enter a name." });
    expect(sync.changes()).toEqual([]);
  });

  it("sends a Session of an Item created on the phone only once the server has the Item", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync, network } = await open(server);
    network.set(false);

    await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] });
    const save = saveInput("s1", { itemId: ids.stout });
    await sync.saveSession(save, { shown: shownOf(save), context });
    server.state.online = true;
    server.state.reject = (path) =>
      path === "item.create" ? new ORPCError("SERVICE_UNAVAILABLE", { status: 503 }) : undefined;
    await sync.flush();

    expect(server.calls).toEqual([]);
    expect(sync.changes().map((c) => c.status)).toEqual(["pending", "pending"]);

    server.state.reject = undefined;
    await sync.flush();
    expect(server.calls).toEqual([`item.create ${ids.stout}`, "session.save s1"]);
    expect(sync.changes()).toEqual([]);
  });

  it("holds a Session whose new Guest the server refuses, flags both, and sends the rest", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    server.state.reject = (path, input) =>
      path === "guest.upsert" && input.id === ids.sam
        ? new ORPCError("GUEST_NAME_TAKEN", {
            defined: true,
            status: 409,
            message: "You already have a Guest called Sam.",
            data: { guestId: "another-sam" },
          })
        : undefined;

    await sync.upsertGuest({ id: ids.sam, name: "Sam" });
    const withSam = saveInput("s1", { participants: [guestTakingPart(ids.sam)] });
    await sync.saveSession(withSam, { shown: shownOf(withSam), context: { ...context, guestIds: [ids.sam] } });
    await sync.upsertGuest({ id: ids.kim, name: "Kim" });
    const alone = saveInput("s2");
    await sync.saveSession(alone, { shown: shownOf(alone), context });

    server.state.online = true;
    await sync.flush();

    expect(server.calls).toEqual([`guest.upsert ${ids.kim}`, "session.save s2"]);
    expect(sync.changes().map((c) => [c.mutation.recordId, c.status, c.reason])).toEqual([
      [ids.sam, "needs-attention", "You already have a Guest called Sam."],
      ["s1", "held", undefined],
    ]);
    expect(guestsShown([], sync.changes())).toEqual([{ id: ids.sam, name: "Sam", sync: "needs-attention" }]);
    expect(sessionsShown(wingspan.id, [], sync.changes())).toEqual([{ ...shownOf(withSam), sync: "held" }]);
  });

  it("holds a Session of an Item the server refuses, flags both, and sends the rest", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    server.state.reject = (path, input) =>
      path === "item.create" && input.id === ids.stout
        ? new ORPCError("INVALID_STRUCTURE", { defined: true, status: 400, message: "This Item can't go there." })
        : undefined;

    await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] });
    const ofStout = saveInput("s1", { itemId: ids.stout });
    await sync.saveSession(ofStout, { shown: shownOf(ofStout), context });
    await sync.createItem(beerInput(ids.porter, "Porch Porter"), { breadcrumb: [cellar] });
    const ofPorter = saveInput("s2", { itemId: ids.porter });
    await sync.saveSession(ofPorter, { shown: shownOf(ofPorter), context });

    server.state.online = true;
    await sync.flush();

    expect(server.calls).toEqual([`item.create ${ids.porter}`, "session.save s2"]);
    expect(sync.changes().map((c) => [c.mutation.recordId, c.status, c.reason])).toEqual([
      [ids.stout, "needs-attention", "This Item can't go there."],
      ["s1", "held", undefined],
    ]);
    expect(itemsShown("beers", cellar.id, [], sync.changes()).map((i) => [i.id, i.sync])).toEqual([
      [ids.stout, "needs-attention"],
    ]);
  });
});

describe("Changes that need attention", () => {
  const nameTaken = () =>
    new ORPCError("GUEST_NAME_TAKEN", {
      defined: true,
      status: 409,
      message: "You already have a Guest called Sam.",
      data: { guestId: "another-sam" },
    });

  // Sam is a new Guest whose name the server says is taken; s1 has Sam take
  // part, s2 doesn't.
  async function samTaken() {
    const server = fakeServer();
    server.state.online = false;
    const opened = await open(server);
    server.state.reject = (path, input) => (path === "guest.upsert" && input.name === "Sam" ? nameTaken() : undefined);
    await opened.sync.upsertGuest({ id: ids.sam, name: "Sam" });
    const withSam = saveInput("s1", { participants: [guestTakingPart(ids.sam)] });
    await opened.sync.saveSession(withSam, {
      shown: { ...shownOf(withSam), participants: [shownGuest(ids.sam, "Sam")] },
      context: { ...context, guestIds: [ids.sam] },
    });
    const alone = saveInput("s2");
    await opened.sync.saveSession(alone, { shown: shownOf(alone), context });
    server.state.online = true;
    await opened.sync.flush();
    server.calls.length = 0;
    const guest = opened.sync.changes()[0]!;
    return { server, ...opened, guest };
  }

  const recordIds = (changes: readonly Change[]) => changes.map((c) => c.mutation.recordId);

  it("shows a refused change with the reason and what else the typed error said", async () => {
    const { sync, guest } = await samTaken();

    expect(guest).toMatchObject({
      status: "needs-attention",
      reason: "You already have a Guest called Sam.",
      details: { code: "GUEST_NAME_TAKEN", data: { guestId: "another-sam" } },
    });
    expect(sync.changes().map((c) => [c.mutation.recordId, c.status])).toEqual([
      [ids.sam, "needs-attention"],
      ["s1", "held"],
    ]);
  });

  it("lists the changes waiting on a refused one", async () => {
    const { sync, guest } = await samTaken();

    expect(recordIds(waitingOn(sync.changes(), guest.id))).toEqual(["s1"]);
  });

  it("sends a refused Guest again under a new name, then the Sessions that waited on it", async () => {
    const { server, sync, guest } = await samTaken();
    server.state.online = false;

    expect(await sync.retry(guest.id, { name: "Sam B" })).toEqual({ success: true });
    // The Session shows the new name while it waits.
    expect(sessionsShown(wingspan.id, [], sync.changes())[0]?.participants).toEqual([shownGuest(ids.sam, "Sam B")]);
    server.state.online = true;
    await sync.flush();
    expect(sync.changes()).toEqual([]);

    expect(server.calls).toEqual([`guest.upsert ${ids.sam}`, "session.save s1"]);
    expect(server.guests.get(ids.sam)).toEqual({ id: ids.sam, name: "Sam B" });
  });

  it("refuses a blank new name on the phone, leaving the change as it was", async () => {
    const { server, sync, guest } = await samTaken();

    expect(await sync.retry(guest.id, { name: "  " })).toEqual({ success: false, message: "Give them a name." });

    expect(sync.changes()[0]).toEqual(guest);
    expect(server.calls).toEqual([]);
  });

  it("tries a refused change again as it is, and parks it again if the server still refuses it", async () => {
    const { server, sync, guest } = await samTaken();

    await sync.retry(guest.id);
    await sync.flush();
    expect(sync.changes().map((c) => [c.mutation.recordId, c.status])).toEqual([
      [ids.sam, "needs-attention"],
      ["s1", "held"],
    ]);

    server.state.reject = undefined;
    await sync.retry(sync.changes()[0]!.id);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));
    expect(server.calls).toEqual([`guest.upsert ${ids.sam}`, "session.save s1"]);
  });

  it("gives the Sessions waiting on a Guest whose name was taken to the Guest who has it", async () => {
    const { server, sync, guest } = await samTaken();

    await sync.switchToExistingGuest(guest.id);
    expect(sessionsShown(wingspan.id, [], sync.changes())[0]?.participants).toEqual([shownGuest("another-sam", "Sam")]);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));

    expect(server.calls).toEqual(["session.save s1"]);
    expect(server.guests.has(ids.sam)).toBe(false);
  });

  it("offers the Guest a refused Guest was merged into, and gives them the Sessions waiting on it", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    server.state.reject = (path) =>
      path === "guest.upsert"
        ? new ORPCError("GUEST_MERGED", {
            defined: true,
            status: 409,
            message: "This Guest was merged into another of your Guests.",
            data: { targetId: "sam-k" },
          })
        : undefined;
    // Sammy renamed on the phone while another device merged them into Sam K.
    await sync.upsertGuest({ id: ids.sam, name: "Sammy B" });
    const withSammy = saveInput("s1", { participants: [guestTakingPart(ids.sam)] });
    await sync.saveSession(withSammy, {
      shown: { ...shownOf(withSammy), participants: [shownGuest(ids.sam, "Sammy B")] },
      context: { ...context, guestIds: [ids.sam] },
    });
    server.state.online = true;
    await sync.flush();
    server.calls.length = 0;
    const [refused] = sync.changes();

    expect(existingGuestOf(refused!)).toBe("sam-k");
    await sync.switchToExistingGuest(refused!.id);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));
    expect(server.calls).toEqual(["session.save s1"]);
    expect(server.guests.has(ids.sam)).toBe(false);
  });

  it("keeps the Guest who has the name, and their values, in a waiting Session that already has them", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    server.state.reject = (path, input) => (path === "guest.upsert" && input.name === "Sam" ? nameTaken() : undefined);
    await sync.upsertGuest({ id: ids.sam, name: "Sam" });
    const newSam = { ...guestTakingPart(ids.sam), id: "00000000-0000-4000-8000-000000000011", verdict: 2 };
    const existingSam = { ...guestTakingPart("another-sam"), id: "00000000-0000-4000-8000-000000000012", verdict: 5, notes: "Won" };
    const both = saveInput("s1", { participants: [newSam, existingSam] });
    const shownPerson = (id: string) => ({ type: "guest" as const, id, name: "Sam" });
    await sync.saveSession(both, {
      shown: {
        ...shownOf(both),
        participants: [
          { ...newSam, person: shownPerson(ids.sam) },
          { ...existingSam, person: shownPerson("another-sam") },
        ],
      },
      context: { ...context, guestIds: [ids.sam, "another-sam"] },
    });
    server.state.online = true;
    await sync.flush();
    server.calls.length = 0;

    await sync.switchToExistingGuest(sync.changes()[0]!.id);

    expect(sessionsShown(wingspan.id, [], sync.changes())[0]?.participants).toEqual([
      { ...existingSam, person: shownPerson("another-sam") },
    ]);
    const [save] = sync.changes();
    expect(save?.mutation.kind === "session.save" && save.mutation.input.save.participants).toEqual([existingSam]);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));
    expect(server.calls).toEqual(["session.save s1"]);
  });

  it("says what discarding a refused Guest does to the Sessions waiting on it, then takes the Guest out of them", async () => {
    const { server, sync, guest } = await samTaken();

    const effects = discardEffects(sync.changes(), guest.id);
    expect(recordIds(effects.discarded)).toEqual([]);
    expect(recordIds(effects.edited)).toEqual(["s1"]);

    await sync.discard(guest.id);
    expect(sessionsShown(wingspan.id, [], sync.changes())[0]?.participants).toEqual([]);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));

    expect(server.calls).toEqual(["session.save s1"]);
    expect(server.guests.has(ids.sam)).toBe(false);
  });

  it("discards a refused Item with its Sessions and the Items under it, and takes it out of Sessions that only used it", async () => {
    const server = fakeServer();
    server.state.online = false;
    const { sync } = await open(server);
    server.state.reject = (path, input) =>
      path === "item.create" && input.id === ids.stout
        ? new ORPCError("INVALID_STRUCTURE", { defined: true, status: 400, message: "This Item can't go there." })
        : undefined;
    // The Stout is one of the Items a Session can use.
    const save = async (input: SessionSaveInput) =>
      sync.saveSession(input, { shown: shownOf(input), context: { ...context, childItemIds: [ids.stout] } });

    await sync.createItem(beerInput(ids.stout, "Basement Stout"), { breadcrumb: [cellar] });
    await sync.createItem({ ...beerInput(ids.porter, "Stout, aged"), parentId: ids.stout }, { breadcrumb: [cellar] });
    await save(saveInput("of-stout", { itemId: ids.stout }));
    await save(saveInput("of-aged", { itemId: ids.porter }));
    await save(saveInput("using-stout", { usedItemIds: [ids.stout] }));
    server.state.online = true;
    await sync.flush();
    server.calls.length = 0;
    const stout = sync.changes()[0]!;

    const effects = discardEffects(sync.changes(), stout.id);
    expect(recordIds(effects.discarded)).toEqual([ids.porter, "of-stout", "of-aged"]);
    expect(recordIds(effects.edited)).toEqual(["using-stout"]);

    await sync.discard(stout.id);
    await vi.waitFor(() => expect(sync.changes()).toEqual([]));

    expect(server.calls).toEqual(["session.save using-stout"]);
    expect(server.sessions.get("using-stout")?.usedItems).toEqual([]);
  });

  it("drops a refused Session save at once when discarded, and the server's version shows again", async () => {
    const server = fakeServer();
    const { sync } = await open(server);
    const first = saveInput("s1", { notes: "first" });
    await sync.saveSession(first, { shown: shownOf(first), context });
    await sync.flush();
    const synced = server.sessions.get("s1")!;
    server.state.reject = () => new ORPCError("NOT_FOUND", { defined: true, status: 404, message: "Item not found." });
    const edit = saveInput("s1", { notes: "edited" });
    await sync.saveSession(edit, { shown: shownOf(edit, 1), context });
    await sync.flush();

    await sync.discard(sync.changes()[0]!.id);

    expect(sync.changes()).toEqual([]);
    expect(sessionsShown(wingspan.id, [synced], sync.changes())).toEqual([synced]);
  });
});

// A Guest as a Session shows them, before the server has the Session.
function shownGuest(id: string, name: string) {
  return { ...guestTakingPart(id), person: { type: "guest" as const, id, name } };
}

// A Guest Participant with nothing recorded yet.
function guestTakingPart(guestId: string) {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    person: { type: "guest" as const, guestId },
    verdict: null,
    fields: {},
    notes: "",
  };
}
