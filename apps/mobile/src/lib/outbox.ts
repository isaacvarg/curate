// The outbox holds writes made on the phone until the server acknowledges
// them, so logging works with no connection. It sends them in the order they
// were made, retries transient failures with exponential backoff, and parks a
// permanently rejected one as "needs attention" while holding back whatever
// depends on it. Its state survives restarts through the injected storage.
//
// Replays are safe because every mutation carries the phone-generated ids of
// the records it writes: an entry is removed only once the server has
// acknowledged it, so a send cut off by a crash is sent again.

export type MutationKind = "session.save" | "session.delete" | "guest.upsert" | "item.create";

// What a mutation does: its kind, and the input the transport sends for it.
// Give a union of these, one per kind, so code that checks `kind` knows the
// input's type.
export interface MutationBody {
  kind: MutationKind;
  input: unknown;
}

export type Mutation<Body extends MutationBody = MutationBody> = Body & {
  // The phone-generated id of the record this writes (the Session, Guest or Item).
  recordId: string;
  // Ids of other records this needs to exist, such as a Session's new Guests
  // and Item. It waits behind any queued write of them, and is held if one is parked.
  refs?: readonly string[];
};

// Sends one mutation and resolves once the server has acknowledged it. It
// rejects with a PermanentRejection when the server refused it for good
// (validation, not found, forbidden); any other rejection counts as transient
// (network, 5xx, rate limit) and is retried.
export interface Transport<Body extends MutationBody = MutationBody> {
  send(mutation: Mutation<Body>): Promise<void>;
}

// Where the outbox keeps its state, as one string.
export interface OutboxStorage {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

// What the server said about a refusal beyond its message: its typed error's
// code and data, such as the Guest who already has a name.
export interface RejectionDetails {
  code: string;
  data?: unknown;
}

// The message is the reason shown to the user. `details` are kept with the
// parked entry, so the user can be offered a fix.
export class PermanentRejection extends Error {
  constructor(
    message: string,
    readonly details?: RejectionDetails,
  ) {
    super(message);
  }
}

// pending: waiting to be sent. needs-attention: the server rejected it, see
// `reason`. held: waiting on a record that a parked entry writes.
export type EntryStatus = "pending" | "held" | "needs-attention";

export interface OutboxEntry<Body extends MutationBody = MutationBody> {
  id: number;
  mutation: Mutation<Body>;
  status: EntryStatus;
  reason?: string;
  details?: RejectionDetails;
}

interface StoredEntry<Body extends MutationBody> {
  id: number;
  mutation: Mutation<Body>;
  rejection?: string;
  details?: RejectionDetails;
}

// Each entry's status, in queue order. An entry is held when a record it
// writes or refers to is written by an earlier parked or held entry.
function withStatus<Body extends MutationBody>(entries: readonly StoredEntry<Body>[]): OutboxEntry<Body>[] {
  const blocked = new Set<string>();
  return entries.map(({ id, mutation, rejection, details }) => {
    if (rejection !== undefined) {
      blocked.add(mutation.recordId);
      return details === undefined
        ? { id, mutation, status: "needs-attention", reason: rejection }
        : { id, mutation, status: "needs-attention", reason: rejection, details };
    }
    if ([mutation.recordId, ...(mutation.refs ?? [])].some((r) => blocked.has(r))) {
      blocked.add(mutation.recordId);
      return { id, mutation, status: "held" };
    }
    return { id, mutation, status: "pending" };
  });
}

// Storage that lasts as long as the object does.
export function memoryStorage(): OutboxStorage {
  let value: string | null = null;
  return {
    async read() {
      return value;
    },
    async write(next) {
      value = next;
    },
  };
}

// The first retry waits baseDelayMs, and each one after waits twice as long,
// up to maxDelayMs.
export interface RetryPolicy {
  baseDelayMs: number;
  maxDelayMs: number;
}

const defaultRetry: RetryPolicy = { baseDelayMs: 1000, maxDelayMs: 5 * 60_000 };

interface StoredState<Body extends MutationBody> {
  nextId: number;
  entries: StoredEntry<Body>[];
}

export async function openOutbox<Body extends MutationBody>({
  transport,
  storage,
  retry = defaultRetry,
}: {
  transport: Transport<Body>;
  storage: OutboxStorage;
  retry?: RetryPolicy;
}) {
  const stored = await storage.read();
  const state: StoredState<Body> = stored ? JSON.parse(stored) : { nextId: 1, entries: [] };
  let { entries, nextId } = state;
  let writing = Promise.resolve();
  let running: Promise<void> | undefined;
  // Set when flush is asked for during a run: a send failing then may have
  // started before the connection came back, so it's tried again at once.
  let flushAgain = false;
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const listeners = new Set<() => void>();

  // Every change to the entries goes through here, so subscribers hear of it.
  function setEntries(next: StoredEntry<Body>[]) {
    entries = next;
    for (const listener of listeners) listener();
  }

  // Writes go out one at a time, so the last one stored is the latest state.
  function persist(): Promise<void> {
    const value = JSON.stringify({ nextId, entries } satisfies StoredState<Body>);
    const write = () => storage.write(value);
    writing = writing.then(write, write);
    return writing;
  }

  function scheduleRetry() {
    if (closed) return;
    const delay = Math.min(retry.baseDelayMs * 2 ** (failures - 1), retry.maxDelayMs);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void flush();
    }, delay);
  }

  async function run() {
    for (;;) {
      const entry = withStatus(entries).find((e) => e.status === "pending");
      if (!entry) return;
      try {
        await transport.send(entry.mutation);
      } catch (error) {
        if (error instanceof PermanentRejection) {
          const { message: rejection, details } = error;
          setEntries(entries.map((e) => (e.id === entry.id ? { ...e, rejection, ...(details && { details }) } : e)));
          await persist();
          continue;
        }
        failures++;
        if (flushAgain && !closed) {
          flushAgain = false;
          continue;
        }
        scheduleRetry();
        return;
      }
      failures = 0;
      setEntries(entries.filter((e) => e.id !== entry.id));
      await persist();
    }
  }

  // Sends what it can now. Call it when a connection may be available; a
  // scheduled retry happens at once instead. Resolves when nothing more can be
  // sent: the queue is empty, held or parked, or a retry is scheduled.
  function flush(): Promise<void> {
    if (running) flushAgain = true;
    else {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      running = run().finally(() => {
        running = undefined;
        flushAgain = false;
      });
    }
    return running;
  }

  return {
    // Adds a mutation and resolves once it is stored. It doesn't send it: call flush.
    async enqueue(mutation: Mutation<Body>) {
      // A Session save replaces the whole Session, so it supersedes any earlier
      // save of it not yet acknowledged. It goes last, behind whatever the new
      // version refers to.
      const superseded = (e: StoredEntry<Body>) =>
        mutation.kind === "session.save" &&
        e.mutation.kind === "session.save" &&
        e.mutation.recordId === mutation.recordId;
      setEntries([...entries.filter((e) => !superseded(e)), { id: nextId++, mutation }]);
      await persist();
    },
    flush,
    // Changes the queue in one step, once stored: the entries in `discard`
    // go, and each in `replace` takes its new mutation, keeping its place. A
    // replaced entry the server refused is tried again (call flush), and
    // whatever it held is released. Ids no longer queued are ignored.
    async revise({
      discard = [],
      replace = [],
    }: {
      discard?: readonly number[];
      replace?: readonly { id: number; mutation: Mutation<Body> }[];
    }) {
      const gone = new Set(discard);
      const edits = new Map(replace.map((r) => [r.id, r.mutation]));
      setEntries(
        entries.flatMap((e) => {
          if (gone.has(e.id)) return [];
          const mutation = edits.get(e.id);
          return mutation ? [{ id: e.id, mutation }] : [e];
        }),
      );
      await persist();
    },
    // Everything not yet acknowledged, in queue order.
    entries(): readonly OutboxEntry<Body>[] {
      return withStatus(entries);
    },
    // Calls `listener` after every change to the entries: one queued, sent or
    // parked. Returns a function that stops it.
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // Stops retrying. Call it before dropping the outbox.
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
    },
  };
}
