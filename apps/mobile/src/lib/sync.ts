// Writes made on the phone that wait in the outbox until the server has them,
// and how they show meanwhile: Session saves and deletes, logged with or
// without a connection. Each write is checked on the phone first, shows at
// once on top of what the server last sent ("pending" until acknowledged),
// and is sent in order when the phone is online.
import type { ContractRouterClient } from "@orpc/contract";
import {
  type Contract,
  type Session,
  type SessionContext,
  type SessionIssue,
  type SessionSaveInput,
  validateSession,
} from "@repo/shared";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { errorMessage, rejectionKind } from "./errors";
import {
  type EntryStatus,
  type Mutation,
  type OutboxStorage,
  openOutbox,
  PermanentRejection,
  type RetryPolicy,
} from "./outbox";

// What a queued write carries. A save keeps the Session as the phone shows
// it until the server sends its own.
export type SyncInput = { save: SessionSaveInput; shown: Session } | { id: string };

// One write not yet acknowledged, in the order it was made.
export interface Change {
  mutation: Mutation<SyncInput>;
  status: EntryStatus;
  reason?: string;
}

// A Session as shown: the server's, or the phone's version of it while a
// change to it waits (`sync` says how it's going).
export type ShownSession = Session & { sync?: EntryStatus };

// Whether the phone is online, and a way to hear when that changes. TanStack
// Query's onlineManager is one.
export interface NetworkStatus {
  subscribe(listener: (online: boolean) => void): () => void;
}

// What a refused change says when the server gave no reason of its own.
const failedTo: Record<Mutation["kind"], string> = {
  "session.save": "Couldn't save the Session.",
  "session.delete": "Couldn't delete the Session.",
  "guest.upsert": "Couldn't save the Guest.",
  "item.create": "Couldn't add the Item.",
};

export async function openSync({
  client,
  storage,
  queryClient,
  network,
  retry,
}: {
  client: ContractRouterClient<Contract>;
  storage: OutboxStorage;
  queryClient: QueryClient;
  network: NetworkStatus;
  retry?: RetryPolicy;
}) {
  const orpc = createTanstackQueryUtils(client);

  // Puts what the server acknowledged into the cache right away, so the
  // change doesn't vanish between the ack and the refetch, then refetches
  // every history and count it may change.
  async function acknowledged(id: string, saved: Session | undefined) {
    if (saved) queryClient.setQueryData(orpc.session.get.queryKey({ input: { id } }), saved);
    else queryClient.removeQueries({ queryKey: orpc.session.get.key({ input: { id } }) });
    for (const query of queryClient.getQueryCache().findAll({ queryKey: orpc.session.listForItem.key() })) {
      const itemId = historyItemId(query.queryKey);
      if (itemId === undefined) continue;
      queryClient.setQueryData<Session[]>(query.queryKey, (list) => {
        if (!list) return list;
        return saved ? withSession(list, itemId, saved) : list.filter((s) => s.id !== id);
      });
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.session.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.item.key() }),
    ]);
  }

  async function send(mutation: Mutation<SyncInput>) {
    if (mutation.kind === "session.save") {
      const saved = await client.session.save((mutation.input as { save: SessionSaveInput }).save);
      void acknowledged(mutation.recordId, saved);
    } else if (mutation.kind === "session.delete") {
      await client.session.delete({ id: mutation.recordId });
      void acknowledged(mutation.recordId, undefined);
    }
  }

  const outbox = await openOutbox<SyncInput>({
    storage,
    retry,
    transport: {
      // Errors the server sends for good (validation, not found, forbidden)
      // park the change with the reason to show; any other is tried again.
      async send(mutation) {
        try {
          await send(mutation);
        } catch (error) {
          if (rejectionKind(error) === "transient") throw error;
          throw new PermanentRejection(errorMessage(error, { fallback: failedTo[mutation.kind] }));
        }
      },
    },
  });

  let changes: readonly Change[] = outbox.entries();
  const listeners = new Set<() => void>();
  const unsubscribeOutbox = outbox.subscribe(() => {
    changes = outbox.entries();
    for (const listener of listeners) listener();
  });
  // Sends on launch, and again whenever the phone comes back online.
  const unsubscribeNetwork = network.subscribe((online) => {
    if (online) void outbox.flush();
  });
  void outbox.flush();

  return {
    // Checks the Session with the shared rules and, if it passes, queues its
    // save and shows `shown` at once. Nothing invalid is ever queued.
    async saveSession(
      save: SessionSaveInput,
      { shown, context }: { shown: Session; context: SessionContext },
    ): Promise<{ success: true } | { success: false; issues: SessionIssue[] }> {
      const checked = validateSession(save, context);
      if (!checked.success) return checked;
      await outbox.enqueue({
        kind: "session.save",
        recordId: save.id,
        // Its Item, used Items and Guests: it waits behind any queued write of
        // them, and is held if one is parked.
        refs: [save.itemId, ...save.usedItemIds, ...guestIdsOf(save)],
        input: { save, shown },
      });
      void outbox.flush();
      return { success: true };
    },
    // Queues the Session's delete and hides it at once. Deleting one already
    // gone succeeds, so a replay is safe.
    async deleteSession(id: string): Promise<void> {
      await outbox.enqueue({ kind: "session.delete", recordId: id, input: { id } });
      void outbox.flush();
    },
    // Writes not yet acknowledged, in order. The same array until they change.
    changes(): readonly Change[] {
      return changes;
    },
    // Calls `listener` whenever `changes()` changes. Returns a function that stops it.
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    flush: () => outbox.flush(),
    // Stops sending. Call it before dropping this, such as on signing out.
    close() {
      unsubscribeOutbox();
      unsubscribeNetwork();
      outbox.close();
    },
  };
}

export type Sync = Awaited<ReturnType<typeof openSync>>;

// The Guests taking part in the Session. A Guest's write is queued under its id.
function guestIdsOf(save: SessionSaveInput): string[] {
  return save.participants.flatMap((p) => (p.person.type === "guest" ? [p.person.guestId] : []));
}

// The Item whose history a `session.listForItem` query holds, from its key.
function historyItemId(queryKey: QueryKey): string | undefined {
  const options = queryKey[1] as { input?: { itemId?: unknown } } | undefined;
  return typeof options?.input?.itemId === "string" ? options.input.itemId : undefined;
}

// Whether `a` is listed before `b` in a history: newest day first, then
// latest time, with untimed Sessions last within a day.
function isNewer(a: Session, b: Session): boolean {
  if (a.occurredOn !== b.occurredOn) return a.occurredOn > b.occurredOn;
  if (a.occurredAt === b.occurredAt) return false;
  if (a.occurredAt === null) return false;
  if (b.occurredAt === null) return true;
  return a.occurredAt > b.occurredAt;
}

// Whether a Session shows in `itemId`'s history: it's a Session of it, or it
// used it.
function inHistoryOf(session: Session, itemId: string): boolean {
  return session.item.id === itemId || session.usedItems.some((used) => used.id === itemId);
}

// `list` (an Item's history, newest first) with `session` in it as now, or out
// of it when it no longer belongs there.
function withSession<T extends Session>(list: readonly T[], itemId: string, session: T): T[] {
  const rest = list.filter((s) => s.id !== session.id);
  if (!inHistoryOf(session, itemId)) return rest;
  const at = rest.findIndex((s) => !isNewer(s, session));
  return at === -1 ? [...rest, session] : [...rest.slice(0, at), session, ...rest.slice(at)];
}

// `itemId`'s history as the server last sent it, with the changes still
// waiting applied on top.
export function sessionsShown(
  itemId: string,
  list: readonly Session[],
  changes: readonly Change[],
): ShownSession[] {
  let shown: ShownSession[] = [...list];
  for (const { mutation, status } of changes) {
    if (mutation.kind === "session.save") {
      const { shown: session } = mutation.input as { shown: Session };
      shown = withSession(shown, itemId, { ...session, sync: status });
    } else if (mutation.kind === "session.delete") {
      shown = shown.filter((s) => s.id !== mutation.recordId);
    }
  }
  return shown;
}

// Session `id` as the server last sent it (undefined if not loaded), with the
// changes still waiting applied on top. `deleted` when a waiting delete hides it.
export function sessionShown(
  id: string,
  session: Session | undefined,
  changes: readonly Change[],
): { session: ShownSession | undefined; deleted: boolean } {
  let shown: { session: ShownSession | undefined; deleted: boolean } = { session, deleted: false };
  for (const { mutation, status } of changes) {
    if (mutation.recordId !== id) continue;
    if (mutation.kind === "session.save") {
      shown = { session: { ...(mutation.input as { shown: Session }).shown, sync: status }, deleted: false };
    } else if (mutation.kind === "session.delete") {
      shown = { session: undefined, deleted: true };
    }
  }
  return shown;
}

// How many changes are waiting to be sent (including those held behind one
// the server refused), and how many the server refused.
export function syncCounts(changes: readonly Change[]): { waiting: number; needsAttention: number } {
  const needsAttention = changes.filter((c) => c.status === "needs-attention").length;
  return { waiting: changes.length - needsAttention, needsAttention };
}
