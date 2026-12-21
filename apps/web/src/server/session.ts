import { type Session, type SessionSaveInput, type SessionStats, validateSession } from "@repo/shared";
import { Prisma } from "@/generated/prisma/client";
import { findMemberItem, memberOf } from "./access";
import { prisma } from "./db";
import { authed } from "./orpc";

type Db = Prisma.TransactionClient;

// The day and time columns hold no time zone: a day is stored as that date at
// UTC midnight and a time on 1970-01-01 UTC, and read back the same way.
function toDateColumn(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

function fromDateColumn(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toTimeColumn(time: string): Date {
  return new Date(`1970-01-01T${time}:00Z`);
}

function fromTimeColumn(time: Date): string {
  return time.toISOString().slice(11, 16);
}

const sessionSelect = {
  id: true,
  item: { select: { id: true, name: true } },
  occurredOn: true,
  occurredAt: true,
  notes: true,
  revision: true,
  usedItems: {
    select: { item: { select: { id: true, name: true } } },
    // The order the Item's children are listed in.
    orderBy: [{ item: { sortKey: "asc" } }, { item: { id: "asc" } }],
  },
} satisfies Prisma.SessionSelect;

type SessionRow = Prisma.SessionGetPayload<{ select: typeof sessionSelect }>;

function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    item: row.item,
    occurredOn: fromDateColumn(row.occurredOn),
    occurredAt: row.occurredAt && fromTimeColumn(row.occurredAt),
    notes: row.notes,
    usedItems: row.usedItems.map((used) => used.item),
    revision: row.revision,
  };
}

// Whether the stored Session already is what the save asks for, so saving it
// again would change nothing.
function sameSession(row: SessionRow, input: SessionSaveInput): boolean {
  const stored = toSession(row);
  const usedIds = new Set(stored.usedItems.map((used) => used.id));
  return (
    stored.occurredOn === input.occurredOn &&
    stored.occurredAt === input.occurredAt &&
    stored.notes === input.notes &&
    usedIds.size === input.usedItemIds.length &&
    input.usedItemIds.every((id) => usedIds.has(id))
  );
}

// Locks the Session's row until commit, so two saves (or a save and a delete)
// of the same id run one after the other. Null when there's no such Session.
async function lockSession(db: Db, id: string) {
  const [row] = await db.$queryRaw<{ id: string; itemId: string; loggedById: string }[]>`
    select id, "itemId", "loggedById" from item_session where id = ${id} for update`;
  return row ?? null;
}

// Sessions visible to the User: those of Items in Collections they're a
// member of.
function visibleTo(userId: string) {
  return { item: { collection: memberOf(userId) } } satisfies Prisma.SessionWhereInput;
}

// Newest first: by day, then time (untimed last within a day), then when it
// was logged.
const newestFirst = [
  { occurredOn: "desc" },
  { occurredAt: { sort: "desc", nulls: "last" } },
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.SessionOrderByWithRelationInput[];

// How often each Item has been experienced: its own Sessions plus its
// parent's Sessions it was used in. Items with none are left out.
export async function sessionStatsOf(db: Db, itemIds: string[]): Promise<Map<string, SessionStats>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db.$queryRaw<{ itemId: string; sessionCount: number; lastSessionOn: string }[]>`
    select counted."itemId", count(*)::int as "sessionCount", max(counted."occurredOn")::text as "lastSessionOn"
    from (
      select s."itemId", s."occurredOn" from item_session s
      where s."itemId" in (${Prisma.join(itemIds)})
      union all
      select u."itemId", s."occurredOn" from session_used_item u
      join item_session s on s.id = u."sessionId"
      where u."itemId" in (${Prisma.join(itemIds)})
    ) counted
    group by counted."itemId"`;
  return new Map(rows.map(({ itemId, ...stats }) => [itemId, stats]));
}

export const noSessions: SessionStats = { sessionCount: 0, lastSessionOn: null };

export const session = {
  save: authed.session.save.handler(async ({ input, context, errors }) => {
    return prisma.$transaction(async (tx) => {
      const item = await findMemberItem(tx, input.itemId, context.user.id);
      if (!item) throw errors.NOT_FOUND();

      // Locked for share so item.delete (which locks for update) can't remove
      // a used child between this check and the write.
      const children = await tx.$queryRaw<{ id: string }[]>`
        select id from item where "parentId" = ${item.id} for share`;
      const checked = validateSession(input, { childItemIds: children.map((child) => child.id) });
      if (!checked.success) throw errors.INVALID_SESSION({ data: { issues: checked.issues } });

      const header = {
        occurredOn: toDateColumn(input.occurredOn),
        occurredAt: input.occurredAt === null ? null : toTimeColumn(input.occurredAt),
        notes: input.notes,
      };
      const usedRows = input.usedItemIds.map((itemId) => ({ sessionId: input.id, itemId, parentId: item.id }));

      let existing = await lockSession(tx, input.id);
      if (!existing) {
        // Skipping a duplicate, then locking, means a first save racing
        // another with the same id waits for it and continues as a replay.
        const { count } = await tx.session.createMany({
          data: [{ id: input.id, itemId: item.id, loggedById: context.user.id, ...header }],
          skipDuplicates: true,
        });
        if (count === 1) {
          await tx.sessionUsedItem.createMany({ data: usedRows });
          return toSession(await tx.session.findUniqueOrThrow({ where: { id: input.id }, select: sessionSelect }));
        }
        existing = await lockSession(tx, input.id);
        if (!existing) throw new Error("Session vanished while its row was locked");
      }

      // A Session never moves between Items or Users.
      if (existing.loggedById !== context.user.id || existing.itemId !== item.id) throw errors.SESSION_ID_TAKEN();

      const stored = await tx.session.findUniqueOrThrow({ where: { id: input.id }, select: sessionSelect });
      if (sameSession(stored, input)) return toSession(stored);

      await tx.sessionUsedItem.deleteMany({ where: { sessionId: input.id } });
      await tx.sessionUsedItem.createMany({ data: usedRows });
      const row = await tx.session.update({
        where: { id: input.id },
        data: { ...header, revision: { increment: 1 } },
        select: sessionSelect,
      });
      return toSession(row);
    });
  }),

  delete: authed.session.delete.handler(async ({ input, context }) => {
    // Only the logger's own, in a Collection they're still a member of.
    await prisma.session.deleteMany({
      where: { id: input.id, loggedById: context.user.id, ...visibleTo(context.user.id) },
    });
  }),

  get: authed.session.get.handler(async ({ input, context, errors }) => {
    const row = await prisma.session.findFirst({
      where: { id: input.id, ...visibleTo(context.user.id) },
      select: sessionSelect,
    });
    if (!row) throw errors.NOT_FOUND();
    return toSession(row);
  }),

  listForItem: authed.session.listForItem.handler(async ({ input, context, errors }) => {
    const item = await findMemberItem(prisma, input.itemId, context.user.id);
    if (!item) throw errors.NOT_FOUND();
    const rows = await prisma.session.findMany({
      where: { OR: [{ itemId: item.id }, { usedItems: { some: { itemId: item.id } } }] },
      select: sessionSelect,
      orderBy: newestFirst,
    });
    return rows.map(toSession);
  }),
};
