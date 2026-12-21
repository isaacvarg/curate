// Writes made on the phone that wait in the outbox until the server has them,
// and how they show meanwhile: Session saves and deletes, new Guests and
// quickly added Items, made with or without a connection. Each write is checked on the phone first, shows at
// once on top of what the server last sent ("pending" until acknowledged),
// and is sent in order when the phone is online.
import type { ContractRouterClient } from "@orpc/contract";
import {
  type BreadcrumbEntry,
  type Contract,
  type Field,
  type Guest,
  type GuestUpsertInput,
  guestUpsertInputSchema,
  type Item,
  type ItemCreateInput,
  itemCreateInputSchema,
  type ItemListEntry,
  type ItemSummary,
  type Session,
  type SessionContext,
  type SessionIssue,
  type SessionSaveInput,
  validateSession,
} from "@repo/shared";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { errorMessage, rejectionKind } from "./errors";
import { withGuest } from "./guest";
import {
  type EntryStatus,
  type Mutation,
  type OutboxStorage,
  openOutbox,
  PermanentRejection,
  type RetryPolicy,
} from "./outbox";

// A new Item as queued: what's sent, and the ancestors to show it under
// until the server has it.
export interface ItemCreation {
  create: ItemCreateInput & { id: string };
  breadcrumb: BreadcrumbEntry[];
}

// What a queued write carries. A save keeps the Session as the phone shows
// it until the server sends its own.
export type SyncInput =
  | { save: SessionSaveInput; shown: Session }
  | { id: string }
  | ItemCreation
  | { guest: GuestUpsertInput };

// One write not yet acknowledged, in the order it was made.
export interface Change {
  mutation: Mutation<SyncInput>;
  status: EntryStatus;
  reason?: string;
}

// A Session as shown: the server's, or the phone's version of it while a
// change to it waits (`sync` says how it's going).
export type ShownSession = Session & { sync?: EntryStatus };

// An Item in a list as shown: the server's, or one created on the phone that
// the server doesn't have yet (`sync` says how it's going).
export type ShownItemSummary = ItemListEntry & { sync?: EntryStatus };

// An Item as shown: the server's, or one created on the phone that the
// server doesn't have yet. That one has no Attributes, so its `fields` are
// the Level's that show with none set, left for the screen to work out from
// the Level's fields (undefined here).
export type ShownItem = Omit<Item, "fields"> & { fields?: Field[]; sync?: EntryStatus };

// A Guest as shown: the server's, or one made on the phone that the server
// doesn't have yet.
export type ShownGuest = Guest & { sync?: EntryStatus };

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

  // Puts the Item the server made into the list it was added to, where the
  // phone showed it (unrated, so with no value until the refetch), then
  // refetches the lists and counts it changes.
  async function itemAcknowledged(create: ItemCreateInput, item: ItemSummary) {
    const listKey = orpc.item.list.queryKey({ input: { collectionId: create.collectionId, parentId: create.parentId } });
    queryClient.setQueryData<ItemListEntry[]>(listKey, (list) => list && withItem(list, { ...item, value: null }));
    await queryClient.invalidateQueries({ queryKey: orpc.item.key() });
  }

  async function send(mutation: Mutation<SyncInput>) {
    if (mutation.kind === "session.save") {
      const saved = await client.session.save((mutation.input as { save: SessionSaveInput }).save);
      void acknowledged(mutation.recordId, saved);
    } else if (mutation.kind === "session.delete") {
      await client.session.delete({ id: mutation.recordId });
      void acknowledged(mutation.recordId, undefined);
    } else if (mutation.kind === "item.create") {
      const { create } = mutation.input as ItemCreation;
      const item = await client.item.create(create);
      void itemAcknowledged(create, item);
    } else if (mutation.kind === "guest.upsert") {
      const guest = await client.guest.upsert((mutation.input as { guest: GuestUpsertInput }).guest);
      // Only a list loaded before holds every Guest; a partial one would hide the rest.
      queryClient.setQueryData<Guest[]>(orpc.guest.list.queryKey(), (list) => list && withGuest(list, guest));
      void queryClient.invalidateQueries({ queryKey: orpc.guest.key() });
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
    // Checks the new Item (a name, and where it goes) and, if it passes,
    // queues its create and shows it at once under `breadcrumb`. It waits
    // behind any queued create of its parent.
    async createItem(
      create: ItemCreateInput & { id: string },
      { breadcrumb }: { breadcrumb: BreadcrumbEntry[] },
    ): Promise<{ success: true } | { success: false; message: string }> {
      const checked = itemCreateInputSchema.safeParse(create);
      if (!checked.success) return { success: false, message: checked.error.issues[0]?.message ?? failedTo["item.create"] };
      const parsed = { ...checked.data, id: create.id };
      await outbox.enqueue({
        kind: "item.create",
        recordId: create.id,
        refs: parsed.parentId === undefined ? [] : [parsed.parentId],
        input: { create: parsed, breadcrumb },
      });
      void outbox.flush();
      return { success: true };
    },
    // Checks the Guest's name and, if it passes, queues the Guest under its
    // phone-generated id, so a Session taking them part waits behind it.
    async upsertGuest(guest: GuestUpsertInput): Promise<{ success: true } | { success: false; message: string }> {
      const checked = guestUpsertInputSchema.safeParse(guest);
      if (!checked.success) return { success: false, message: failedTo["guest.upsert"] };
      await outbox.enqueue({ kind: "guest.upsert", recordId: checked.data.id, input: { guest: checked.data } });
      void outbox.flush();
      return { success: true };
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

// `list` with `item` in it: in its place if it's there, else last (Items
// list in creation order unless sorted otherwise).
function withItem<T extends ItemListEntry>(list: readonly T[], item: T): T[] {
  return list.some((i) => i.id === item.id) ? list.map((i) => (i.id === item.id ? item : i)) : [...list, item];
}

// The Items under `parentId` in a Collection (its top Level when there's no
// parent) as the server last sent them, followed by those created on the
// phone that it doesn't have yet.
export function itemsShown(
  collectionId: string,
  parentId: string | undefined,
  list: readonly ItemListEntry[],
  changes: readonly Change[],
): ShownItemSummary[] {
  let shown: ShownItemSummary[] = [...list];
  for (const { mutation, status } of changes) {
    if (mutation.kind !== "item.create") continue;
    const { create } = mutation.input as ItemCreation;
    if (create.collectionId !== collectionId || create.parentId !== parentId) continue;
    shown = withItem(shown, { ...summaryOf(create), sync: status });
  }
  return shown;
}

// Item `id` as the server last sent it (undefined if not loaded), or, while
// its create waits, as created on the phone: unrated, with nothing logged and
// no children the server has.
export function itemShown(id: string, item: Item | undefined, changes: readonly Change[]): ShownItem | undefined {
  const change = changes.find((c) => c.mutation.kind === "item.create" && c.mutation.recordId === id);
  if (!change) return item;
  const { create, breadcrumb } = change.mutation.input as ItemCreation;
  return {
    ...summaryOf(create),
    overallRating: null,
    collectionId: create.collectionId,
    breadcrumb,
    sessionCount: 0,
    lastSessionOn: null,
    childCount: 0,
    attributes: {},
    sync: change.status,
  };
}

// How a new Item shows in lists before the server has it: unrated, so with
// no value.
function summaryOf(create: ItemCreation["create"]): ItemListEntry {
  return {
    id: create.id,
    name: create.name,
    levelId: create.levelId,
    parentId: create.parentId ?? null,
    overallRating: null,
    value: null,
  };
}

// The User's Guests as the server last sent them, with those made on the
// phone that it doesn't have yet, in the list's order (name ignoring case).
export function guestsShown(list: readonly Guest[], changes: readonly Change[]): ShownGuest[] {
  let shown: ShownGuest[] = [...list];
  for (const { mutation, status } of changes) {
    if (mutation.kind !== "guest.upsert") continue;
    shown = withGuest(shown, { ...(mutation.input as { guest: GuestUpsertInput }).guest, sync: status });
  }
  return shown;
}

// How many changes are waiting to be sent (including those held behind one
// the server refused), and how many the server refused.
export function syncCounts(changes: readonly Change[]): { waiting: number; needsAttention: number } {
  const needsAttention = changes.filter((c) => c.status === "needs-attention").length;
  return { waiting: changes.length - needsAttention, needsAttention };
}
