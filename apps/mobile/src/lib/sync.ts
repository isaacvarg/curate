// Writes made on the phone that wait in the outbox until the server has them,
// and how they show meanwhile: Session saves and deletes, new Guests and
// quickly added Items, made with or without a connection. Each write is checked on the phone first, shows at
// once on top of what the server last sent ("pending" until acknowledged),
// and is sent in order when the phone is online.
import { ORPCError } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import {
  type BreadcrumbEntry,
  compareSessions,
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
  isConnectionFailure,
  type ParticipantPerson,
  type ParticipantPersonInput,
  participantPersonId,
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
import { guestIdsIn } from "./session";
import {
  type EntryStatus,
  type Mutation,
  type OutboxStorage,
  openOutbox,
  PermanentRejection,
  type RejectionDetails,
  type RetryPolicy,
} from "./outbox";

// A new Item as queued: what's sent, and the ancestors to show it under
// until the server has it.
export interface ItemCreation {
  create: ItemCreateInput & { id: string };
  breadcrumb: BreadcrumbEntry[];
}

// A Session save as queued: what's sent, and the Session as the phone shows
// it until the server sends its own.
export interface SessionSave {
  save: SessionSaveInput;
  shown: Session;
}

// What each kind of queued write carries.
export type SyncInput =
  | { kind: "session.save"; input: SessionSave }
  | { kind: "session.delete"; input: { id: string } }
  | { kind: "item.create"; input: ItemCreation }
  | { kind: "guest.upsert"; input: { guest: GuestUpsertInput } };

export type SyncMutation = Mutation<SyncInput>;

type SessionSaveMutation = Mutation<Extract<SyncInput, { kind: "session.save" }>>;

// One write not yet acknowledged, in the order it was made. A refused one
// has the server's `reason` to show and its typed error's `details`.
export interface Change {
  id: number;
  mutation: SyncMutation;
  status: EntryStatus;
  reason?: string;
  details?: RejectionDetails;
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
// the Level's fields (undefined here); and it's unrated, with no `valueInput`.
export type ShownItem = Omit<Item, "fields" | "valueInput"> & {
  fields?: Field[];
  valueInput?: Item["valueInput"];
  sync?: EntryStatus;
};

// A Guest as shown: the server's, or one made on the phone that the server
// doesn't have yet.
export type ShownGuest = Guest & { sync?: EntryStatus };

// Whether the phone is online, and a way to hear when that changes. TanStack
// Query's onlineManager is one.
export interface NetworkStatus {
  isOnline(): boolean;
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

  async function send(mutation: SyncMutation) {
    if (mutation.kind === "session.save") {
      const saved = await client.session.save(mutation.input.save);
      void acknowledged(mutation.recordId, saved);
    } else if (mutation.kind === "session.delete") {
      await client.session.delete({ id: mutation.recordId });
      void acknowledged(mutation.recordId, undefined);
    } else if (mutation.kind === "item.create") {
      const { create } = mutation.input;
      const item = await client.item.create(create);
      void itemAcknowledged(create, item);
    } else {
      const guest = await client.guest.upsert(mutation.input.guest);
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
          const details = error instanceof ORPCError && error.defined ? { code: error.code, data: error.data } : undefined;
          throw new PermanentRejection(errorMessage(error, { fallback: failedTo[mutation.kind] }), details);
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
        refs: refsOf(save),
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
    // Checks the new Item (a name, and where it goes) and, if it passes, adds
    // it. Online, it goes straight to the server, and a refusal comes back as
    // the message to show. Offline (or once the connection turns out to be
    // down), or under a parent still waiting to sync, its create is queued
    // behind any queued write of the parent, and it shows at once under
    // `breadcrumb`.
    async createItem(
      create: ItemCreateInput & { id: string },
      { breadcrumb }: { breadcrumb: BreadcrumbEntry[] },
    ): Promise<{ success: true } | { success: false; message: string }> {
      const checked = itemCreateInputSchema.safeParse(create);
      if (!checked.success) return { success: false, message: checked.error.issues[0]?.message ?? failedTo["item.create"] };
      const parsed = { ...checked.data, id: create.id };
      const parentWaits = changes.some((c) => c.mutation.recordId === parsed.parentId);
      if (network.isOnline() && !parentWaits) {
        try {
          const item = await client.item.create(parsed);
          void itemAcknowledged(parsed, item);
          return { success: true };
        } catch (error) {
          if (!isConnectionFailure(error)) return { success: false, message: itemCreateError(error) };
        }
      }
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
    // Sends change `id` again, as it is or, for a new Guest or Item, under a
    // new `name`, which is checked first. Whatever waited on it is released.
    async retry(id: number, edit?: { name: string }): Promise<{ success: true } | { success: false; message: string }> {
      const change = changes.find((c) => c.id === id);
      if (!change) return { success: true };
      const renamed = edit ? renamedTo(change.mutation, edit.name) : { success: true as const, mutation: change.mutation };
      if (!renamed.success) return renamed;
      const replace = [{ id, mutation: renamed.mutation }];
      if (edit) {
        for (const c of changes) {
          if (c.id === id || !(c.mutation.refs ?? []).includes(change.mutation.recordId)) continue;
          replace.push({ id: c.id, mutation: renamingIn(c.mutation, change.mutation.recordId, edit.name.trim()) });
        }
      }
      await outbox.revise({ replace });
      void outbox.flush();
      return { success: true };
    },
    // Drops change `id`, with what `discardEffects` says goes with it or
    // changes, and sends whatever that releases.
    async discard(id: number): Promise<void> {
      await outbox.revise(discardPlan(changes, id));
      void outbox.flush();
    },
    // For a refused Guest the User already has another Guest in place of
    // (`existingGuestOf`: one with its name, or the one it was merged into):
    // drops the refused Guest and has that one take part instead in the
    // Sessions that waited on it, then sends them.
    async switchToExistingGuest(id: number): Promise<void> {
      const change = changes.find((c) => c.id === id);
      const existing = change && existingGuestOf(change);
      if (!change || !existing) return;
      const guestId = change.mutation.recordId;
      const discard = changes.filter((c) => c.mutation.recordId === guestId).map((c) => c.id);
      const replace = changes
        .flatMap(({ id: entryId, mutation }) =>
          mutation.kind === "session.save" && (mutation.refs ?? []).includes(guestId)
            ? [{ id: entryId, mutation: withGuestSwapped(mutation, guestId, existing) }]
            : [],
        );
      await outbox.revise({ discard, replace });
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

// Why the server refused an Item added online, to show by the name field.
function itemCreateError(error: unknown): string {
  if (error instanceof ORPCError && error.defined && error.code === "INVALID_STRUCTURE") {
    return "This Item can't go here. Go back and try again.";
  }
  return errorMessage(error, { fallback: failedTo["item.create"], badRequest: "Give it a name." });
}

// The records a Session save needs to exist: its Item, used Items and Guests.
// A Guest's write is queued under its id.
function refsOf(save: SessionSaveInput): string[] {
  return [save.itemId, ...save.usedItemIds, ...guestIdsIn(save)];
}

// Whether a Participant (as sent or as shown) is Guest `id`.
function isGuest(person: ParticipantPersonInput | ParticipantPerson, id: string): boolean {
  return person.type === "guest" && participantPersonId(person) === id;
}

// The Item whose history a `session.listForItem` query holds, from its key.
function historyItemId(queryKey: QueryKey): string | undefined {
  const options = queryKey[1] as { input?: { itemId?: unknown } } | undefined;
  return typeof options?.input?.itemId === "string" ? options.input.itemId : undefined;
}

// Whether `a` is listed before `b` in a history, newest first, in the one
// order of Sessions the server shares.
function isNewer(a: Session, b: Session): boolean {
  return compareSessions(a, b) > 0;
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
      shown = withSession(shown, itemId, { ...mutation.input.shown, sync: status });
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
      shown = { session: { ...mutation.input.shown, sync: status }, deleted: false };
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
    const { create } = mutation.input;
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
  if (!change || change.mutation.kind !== "item.create") return item;
  const { create, breadcrumb } = change.mutation.input;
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
    shown = withGuest(shown, { ...mutation.input.guest, sync: status });
  }
  return shown;
}

// How many changes are waiting to be sent (including those held behind one
// the server refused), and how many the server refused.
export function syncCounts(changes: readonly Change[]): { waiting: number; needsAttention: number } {
  const needsAttention = changes.filter((c) => c.status === "needs-attention").length;
  return { waiting: changes.length - needsAttention, needsAttention };
}

// The Guest the User already has in place of a refused Guest, when that is
// why the server refused it: another of their Guests has the name
// (GUEST_NAME_TAKEN), or this Guest was merged into another (GUEST_MERGED).
export function existingGuestOf(change: Change): string | undefined {
  if (change.mutation.kind !== "guest.upsert" || !change.details) return undefined;
  const data = change.details.data as { guestId?: unknown; targetId?: unknown } | undefined;
  const guestId =
    change.details.code === "GUEST_NAME_TAKEN"
      ? data?.guestId
      : change.details.code === "GUEST_MERGED"
        ? data?.targetId
        : undefined;
  return typeof guestId === "string" ? guestId : undefined;
}

// The changes on hold behind change `id`: those that write or need a record
// it writes, and so on down.
export function waitingOn(changes: readonly Change[], id: number): Change[] {
  const at = changes.findIndex((c) => c.id === id);
  if (at === -1) return [];
  const blocked = new Set([changes[at]!.mutation.recordId]);
  return changes.slice(at + 1).filter(({ mutation, status }) => {
    if (status !== "held" || ![mutation.recordId, ...(mutation.refs ?? [])].some((r) => blocked.has(r))) return false;
    blocked.add(mutation.recordId);
    return true;
  });
}

// What else discarding change `id` does, in queue order. A new Guest or Item
// will then never exist, so the changes that only make sense with it go too
// (a Session of the Item, an Item under it, another write of it) and the
// Sessions it merely takes part in, or was used in, go on without it.
export function discardEffects(changes: readonly Change[], id: number): { discarded: Change[]; edited: Change[] } {
  const { discard, replace } = discardPlan(changes, id);
  const edited = new Set(replace.map((r) => r.id));
  return {
    discarded: changes.filter((c) => c.id !== id && discard.includes(c.id)),
    edited: changes.filter((c) => edited.has(c.id)),
  };
}

function discardPlan(changes: readonly Change[], id: number) {
  const target = changes.find((c) => c.id === id);
  const discard = new Set<number>();
  const edits = new Map<number, SyncMutation>();
  const gone = target ? [target] : [];
  if (target) discard.add(target.id);
  for (let next = gone.shift(); next; next = gone.shift()) {
    const { kind, recordId } = next.mutation;
    if (kind !== "guest.upsert" && kind !== "item.create") continue;
    for (const c of changes) {
      if (discard.has(c.id)) continue;
      const mutation = edits.get(c.id) ?? c.mutation;
      if (needs(mutation, recordId)) {
        discard.add(c.id);
        edits.delete(c.id);
        gone.push(c);
      } else if (mutation.kind === "session.save" && (mutation.refs ?? []).includes(recordId)) {
        edits.set(c.id, withoutRecord(mutation, recordId));
      }
    }
  }
  return {
    discard: [...discard],
    replace: [...edits].map(([entryId, mutation]) => ({ id: entryId, mutation })),
  };
}

// Whether `mutation` makes no sense without record `id`: another write of it,
// an Item under it, or a Session of it.
function needs(mutation: SyncMutation, id: string): boolean {
  if (mutation.recordId === id) return true;
  if (mutation.kind === "item.create") return mutation.input.create.parentId === id;
  if (mutation.kind === "session.save") return mutation.input.save.itemId === id;
  return false;
}

// A Session save changed by `edit` (on what's sent and what's shown), still
// waiting on the records it then refers to.
function editedSave(mutation: SessionSaveMutation, edit: (input: SessionSave) => SessionSave): SessionSaveMutation {
  const input = edit(mutation.input);
  return { ...mutation, refs: refsOf(input.save), input };
}

// A Session save without Guest or used Item `id`.
function withoutRecord(mutation: SessionSaveMutation, id: string): SessionSaveMutation {
  return editedSave(mutation, ({ save, shown }) => ({
    save: {
      ...save,
      usedItemIds: save.usedItemIds.filter((i) => i !== id),
      participants: save.participants.filter((p) => !isGuest(p.person, id)),
    },
    shown: {
      ...shown,
      usedItems: shown.usedItems.filter((i) => i.id !== id),
      participants: shown.participants.filter((p) => !isGuest(p.person, id)),
    },
  }));
}

// A Session save with Guest `to` taking part in place of Guest `from`. Where
// `to` already takes part, they stay as they are and `from` just goes, as a
// Guest merge keeping the target's values does.
function withGuestSwapped(mutation: SessionSaveMutation, from: string, to: string): SessionSaveMutation {
  if (mutation.input.save.participants.some((p) => isGuest(p.person, to))) return withoutRecord(mutation, from);
  return editedSave(mutation, ({ save, shown }) => ({
    save: {
      ...save,
      participants: save.participants.map((p) =>
        isGuest(p.person, from) ? { ...p, person: { type: "guest", guestId: to } } : p,
      ),
    },
    shown: {
      ...shown,
      participants: shown.participants.map((p) => (isGuest(p.person, from) ? { ...p, person: { ...p.person, id: to } } : p)),
    },
  }));
}

// A new Guest's or Item's write under a new name, checked as when it was made.
function renamedTo(
  mutation: SyncMutation,
  name: string,
): { success: true; mutation: SyncMutation } | { success: false; message: string } {
  if (mutation.kind === "guest.upsert") {
    const checked = guestUpsertInputSchema.safeParse({ ...mutation.input.guest, name });
    if (!checked.success) return { success: false, message: "Give them a name." };
    return { success: true, mutation: { ...mutation, input: { guest: checked.data } } };
  }
  if (mutation.kind === "item.create") {
    const { create, breadcrumb } = mutation.input;
    const checked = itemCreateInputSchema.safeParse({ ...create, name });
    if (!checked.success) return { success: false, message: checked.error.issues[0]?.message ?? failedTo["item.create"] };
    return { success: true, mutation: { ...mutation, input: { create: { ...checked.data, id: create.id }, breadcrumb } } };
  }
  return { success: true, mutation };
}

// A change that refers to Guest or Item `id`, showing it under its new name.
function renamingIn(mutation: SyncMutation, id: string, name: string): SyncMutation {
  if (mutation.kind !== "session.save") return mutation;
  return editedSave(mutation, ({ save, shown }) => ({
    save,
    shown: {
      ...shown,
      item: shown.item.id === id ? { ...shown.item, name } : shown.item,
      usedItems: shown.usedItems.map((i) => (i.id === id ? { ...i, name } : i)),
      participants: shown.participants.map((p) => (isGuest(p.person, id) ? { ...p, person: { ...p.person, name } } : p)),
    },
  }));
}
