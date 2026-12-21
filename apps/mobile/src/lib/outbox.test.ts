import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStorage, type Mutation, openOutbox, PermanentRejection } from "./outbox";

type Input = { name?: string; guestIds?: string[] };

// A stand-in for the server: it applies each mutation by its phone-generated
// id, the way the real API does, and can be told to fail.
function fakeServer() {
  const records = new Map<string, Input>();
  const applied: string[] = [];
  let failure: ((mutation: Mutation<Input>) => Error | undefined) | undefined;
  let killAfterNextApply = false;
  const attempts: number[] = [];

  const transport = {
    async send(mutation: Mutation<Input>) {
      attempts.push(Date.now());
      const error = failure?.(mutation);
      if (error) throw error;
      if (mutation.refs?.some((id) => !records.has(id))) throw new PermanentRejection("Not found.");
      if (mutation.kind === "session.delete") records.delete(mutation.recordId);
      else records.set(mutation.recordId, mutation.input);
      applied.push(`${mutation.kind} ${mutation.recordId}`);
      // The app is killed after the server applied it, before the reply arrives.
      if (killAfterNextApply) {
        killAfterNextApply = false;
        await new Promise(() => {});
      }
    },
  };

  return {
    transport,
    records,
    applied,
    attempts,
    failWith(rule: (mutation: Mutation<Input>) => Error | undefined) {
      failure = rule;
    },
    recover() {
      failure = undefined;
    },
    killAppAfterNextApply() {
      killAfterNextApply = true;
    },
  };
}

const offline = () => new TypeError("Network request failed");

function saveSession(id: string, input: Input = {}): Mutation<Input> {
  return { kind: "session.save", recordId: id, refs: input.guestIds, input };
}

function upsertGuest(id: string, name: string): Mutation<Input> {
  return { kind: "guest.upsert", recordId: id, input: { name } };
}

function createItem(id: string, name: string): Mutation<Input> {
  return { kind: "item.create", recordId: id, input: { name } };
}

describe("outbox", () => {
  it("sends mutations in the order they were made", async () => {
    const server = fakeServer();
    const outbox = await openOutbox({ transport: server.transport, storage: memoryStorage() });

    await outbox.enqueue(upsertGuest("g1", "Sam"));
    await outbox.enqueue(createItem("i1", "Wingspan"));
    await outbox.enqueue(saveSession("s1", { guestIds: ["g1"] }));
    await outbox.flush();

    expect(server.applied).toEqual(["guest.upsert g1", "item.create i1", "session.save s1"]);
    expect(outbox.entries()).toEqual([]);
  });

  describe("on a transient failure", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("retries after waits that double each time, keeping later mutations behind it", async () => {
      vi.useFakeTimers({ now: 0 });
      const server = fakeServer();
      let failures = 3;
      server.failWith(() => (failures-- > 0 ? offline() : undefined));
      const outbox = await openOutbox({
        transport: server.transport,
        storage: memoryStorage(),
        retry: { baseDelayMs: 1000, maxDelayMs: 60_000 },
      });

      await outbox.enqueue(createItem("i1", "Lager"));
      await outbox.enqueue(createItem("i2", "Stout"));
      await outbox.flush();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(server.attempts.slice(0, 4)).toEqual([0, 1000, 3000, 7000]);
      expect(server.applied).toEqual(["item.create i1", "item.create i2"]);
      expect(outbox.entries()).toEqual([]);
    });

    it("never waits longer than the longest delay", async () => {
      vi.useFakeTimers({ now: 0 });
      const server = fakeServer();
      let failures = 5;
      server.failWith(() => (failures-- > 0 ? offline() : undefined));
      const outbox = await openOutbox({
        transport: server.transport,
        storage: memoryStorage(),
        retry: { baseDelayMs: 1000, maxDelayMs: 2000 },
      });

      await outbox.enqueue(createItem("i1", "Lager"));
      await outbox.flush();
      await vi.advanceTimersByTimeAsync(20_000);

      expect(server.attempts).toEqual([0, 1000, 3000, 5000, 7000, 9000]);
    });

    it("tries again at once when asked to flush, without waiting out the delay", async () => {
      vi.useFakeTimers({ now: 0 });
      const server = fakeServer();
      server.failWith(offline);
      const outbox = await openOutbox({
        transport: server.transport,
        storage: memoryStorage(),
        retry: { baseDelayMs: 60_000, maxDelayMs: 60_000 },
      });
      await outbox.enqueue(createItem("i1", "Lager"));
      await outbox.flush();

      server.recover();
      await vi.advanceTimersByTimeAsync(5);
      await outbox.flush();

      expect(server.applied).toEqual(["item.create i1"]);
      outbox.close();
    });

    it("tries again at once when asked to flush while a send is failing", async () => {
      vi.useFakeTimers({ now: 0 });
      let attempts = 0;
      let dropConnection: () => void = () => {};
      const transport = {
        send: () => {
          attempts++;
          // The first send started offline; the connection is back by the second.
          if (attempts > 1) return Promise.resolve();
          return new Promise<void>((_, reject) => {
            dropConnection = () => reject(offline());
          });
        },
      };
      const outbox = await openOutbox({
        transport,
        storage: memoryStorage(),
        retry: { baseDelayMs: 60_000, maxDelayMs: 60_000 },
      });
      await outbox.enqueue(createItem("i1", "Lager"));
      void outbox.flush();

      // Back online while the first send is still failing.
      const reconnected = outbox.flush();
      dropConnection();
      await reconnected;

      expect(attempts).toBe(2);
      expect(outbox.entries()).toEqual([]);
      outbox.close();
    });

    it("stops retrying once closed", async () => {
      vi.useFakeTimers({ now: 0 });
      const server = fakeServer();
      server.failWith(offline);
      const outbox = await openOutbox({ transport: server.transport, storage: memoryStorage() });
      await outbox.enqueue(createItem("i1", "Lager"));
      await outbox.flush();

      outbox.close();
      server.recover();
      await vi.advanceTimersByTimeAsync(60 * 60_000);

      expect(server.applied).toEqual([]);
    });

    it("doesn't retry a send that fails after it was closed", async () => {
      vi.useFakeTimers({ now: 0 });
      let attempts = 0;
      let dropConnection: () => void = () => {};
      const transport = {
        send: () => {
          attempts++;
          return new Promise<void>((_, reject) => {
            dropConnection = () => reject(offline());
          });
        },
      };
      const outbox = await openOutbox({ transport, storage: memoryStorage() });
      await outbox.enqueue(createItem("i1", "Lager"));
      const flushing = outbox.flush();

      outbox.close();
      dropConnection();
      await flushing;
      await vi.advanceTimersByTimeAsync(60 * 60_000);

      expect(attempts).toBe(1);
    });
  });

  it("parks a rejected mutation, holds what depends on it and sends the rest", async () => {
    const server = fakeServer();
    server.failWith((m) =>
      m.recordId === "g1" ? new PermanentRejection("A Guest named Sam already exists.") : undefined,
    );
    const outbox = await openOutbox({ transport: server.transport, storage: memoryStorage() });

    await outbox.enqueue(upsertGuest("g1", "Sam"));
    await outbox.enqueue(saveSession("s1", { guestIds: ["g1"] }));
    await outbox.enqueue(createItem("i1", "Lager"));
    await outbox.enqueue(upsertGuest("g1", "Sammy"));
    await outbox.enqueue(saveSession("s2"));
    await outbox.flush();

    expect(server.applied).toEqual(["item.create i1", "session.save s2"]);
    expect(outbox.entries().map((e) => [e.mutation.kind, e.mutation.recordId, e.status, e.reason])).toEqual([
      ["guest.upsert", "g1", "needs-attention", "A Guest named Sam already exists."],
      ["session.save", "s1", "held", undefined],
      ["guest.upsert", "g1", "held", undefined],
    ]);
  });

  it("sends only the latest of repeated saves of a Session, after what it refers to", async () => {
    const server = fakeServer();
    const outbox = await openOutbox({ transport: server.transport, storage: memoryStorage() });

    await outbox.enqueue(saveSession("s1", { name: "first draft" }));
    await outbox.enqueue(upsertGuest("g1", "Sam"));
    await outbox.enqueue(saveSession("s1", { name: "final", guestIds: ["g1"] }));
    await outbox.flush();

    expect(server.applied).toEqual(["guest.upsert g1", "session.save s1"]);
    expect(server.records.get("s1")).toEqual({ name: "final", guestIds: ["g1"] });
  });

  it("keeps queued and parked mutations across a restart", async () => {
    const storage = memoryStorage();
    const server = fakeServer();
    server.failWith((m) => (m.recordId === "g1" ? new PermanentRejection("Name taken.") : offline()));
    const before = await openOutbox({ transport: server.transport, storage });
    await before.enqueue(upsertGuest("g1", "Sam"));
    await before.enqueue(createItem("i1", "Lager"));
    await before.flush();
    const queued = before.entries();
    before.close();

    server.recover();
    const after = await openOutbox({ transport: server.transport, storage });
    expect(after.entries()).toEqual(queued);

    await after.enqueue(createItem("i2", "Stout"));
    await after.flush();

    expect(server.applied).toEqual(["item.create i1", "item.create i2"]);
    expect(after.entries().map((e) => [e.mutation.recordId, e.status, e.reason])).toEqual([
      ["g1", "needs-attention", "Name taken."],
    ]);
  });

  it("replays a mutation the app was killed while sending, without doubling it", async () => {
    const storage = memoryStorage();
    const server = fakeServer();
    const killed = await openOutbox({ transport: server.transport, storage });
    await killed.enqueue(upsertGuest("g1", "Sam"));
    await killed.enqueue(saveSession("s1", { guestIds: ["g1"] }));
    server.killAppAfterNextApply();
    void killed.flush();
    await vi.waitFor(() => expect(server.applied).toEqual(["guest.upsert g1"]));

    const reopened = await openOutbox({ transport: server.transport, storage });
    await reopened.flush();

    expect(server.applied).toEqual(["guest.upsert g1", "guest.upsert g1", "session.save s1"]);
    expect(server.records).toEqual(
      new Map([
        ["g1", { name: "Sam" }],
        ["s1", { guestIds: ["g1"] }],
      ]),
    );
    expect(reopened.entries()).toEqual([]);
  });

  it("gives entries made after a restart ids of their own", async () => {
    const storage = memoryStorage();
    const before = await openOutbox({ transport: fakeServer().transport, storage });
    await before.enqueue(createItem("i1", "Lager"));
    before.close();

    const after = await openOutbox({ transport: fakeServer().transport, storage });
    await after.enqueue(createItem("i2", "Stout"));

    const ids = after.entries().map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
  });

  it("tells subscribers each time its entries change, until they unsubscribe", async () => {
    const server = fakeServer();
    const outbox = await openOutbox({ transport: server.transport, storage: memoryStorage() });
    const seen: string[][] = [];
    const unsubscribe = outbox.subscribe(() => seen.push(outbox.entries().map((e) => `${e.mutation.recordId} ${e.status}`)));

    await outbox.enqueue(upsertGuest("g1", "Sam"));
    server.failWith((m) => (m.recordId === "s1" ? new PermanentRejection("Item deleted.") : undefined));
    await outbox.enqueue(saveSession("s1"));
    await outbox.flush();
    unsubscribe();
    await outbox.enqueue(createItem("i1", "Lager"));

    expect(seen).toEqual([["g1 pending"], ["g1 pending", "s1 pending"], ["s1 pending"], ["s1 needs-attention"]]);
  });
});
