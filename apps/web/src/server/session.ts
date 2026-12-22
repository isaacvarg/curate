import {
  compareSessions,
  participantPersonId,
  type Session,
  type SessionParticipant,
  type SessionParticipantInput,
  type SessionSaveInput,
  type SessionStats,
  validateSession,
  visibleFields,
} from "@repo/shared";
import { Prisma } from "@/generated/prisma/client";
import { findMemberCollection, findMemberItem, memberOf } from "./access";
import { prisma } from "./db";
import { attributeValuesOf, expressionLevelOf } from "./field";
import { lockLevelForValueWrite, toLevel } from "./level";
import { authed } from "./orpc";

type Db = Prisma.TransactionClient;

// The day and time columns hold no time zone: a day is stored as that date at
// UTC midnight and a time on 1970-01-01 UTC, and read back the same way.
function toDateColumn(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function fromDateColumn(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toTimeColumn(time: string): Date {
  return new Date(`1970-01-01T${time}:00Z`);
}

export function fromTimeColumn(time: Date): string {
  return time.toISOString().slice(11, 16);
}

const participantSelect = {
  id: true,
  user: { select: { id: true, name: true } },
  guest: { select: { id: true, name: true } },
  verdictNumber: true,
  verdictLabel: true,
  notes: true,
  values: { select: { fieldId: true, value: true }, orderBy: { fieldId: "asc" } },
} satisfies Prisma.SessionParticipantSelect;

type ParticipantRow = Prisma.SessionParticipantGetPayload<{ select: typeof participantSelect }>;

function toPerson(row: Pick<ParticipantRow, "user" | "guest">): SessionParticipant["person"] {
  // Exactly one is set (session_participant_person_check).
  if (row.user) return { type: "user", ...row.user };
  if (row.guest) return { type: "guest", ...row.guest };
  throw new Error("A Participant is neither a User nor a Guest.");
}

function toParticipant(row: ParticipantRow): SessionParticipant {
  return {
    id: row.id,
    person: toPerson(row),
    // At most one is set (session_participant_verdict_check).
    verdict: row.verdictLabel ?? row.verdictNumber,
    fields: Object.fromEntries(row.values.map((v) => [v.fieldId, v.value as SessionParticipant["fields"][string]])),
    notes: row.notes,
  };
}

const sessionSelect = {
  id: true,
  item: { select: { id: true, name: true } },
  occurredOn: true,
  occurredAt: true,
  notes: true,
  revision: true,
  createdAt: true,
  usedItems: {
    select: { item: { select: { id: true, name: true } } },
    // The order the Item's children are listed in.
    orderBy: [{ item: { sortKey: "asc" } }, { item: { id: "asc" } }],
  },
  participants: { select: participantSelect, orderBy: { position: "asc" } },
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
    participants: row.participants.map(toParticipant),
    revision: row.revision,
    loggedAt: row.createdAt.toISOString(),
  };
}

// A Participant as the save would store it: one comparable form for both the
// incoming save and the stored row. Values are keyed in Field id order.
function participantState(p: SessionParticipantInput | SessionParticipant) {
  const personId = "id" in p.person ? p.person.id : participantPersonId(p.person);
  const fields = Object.keys(p.fields)
    .sort()
    .map((fieldId) => [fieldId, p.fields[fieldId]]);
  return JSON.stringify([p.id, p.person.type, personId, p.verdict, p.notes, fields]);
}

// Whether the stored Session already is what the save asks for, so saving it
// again would change nothing. `participants` are the save's, as they would be
// stored.
function sameSession(row: SessionRow, input: SessionSaveInput, participants: SessionParticipantInput[]): boolean {
  const stored = toSession(row);
  const usedIds = new Set(stored.usedItems.map((used) => used.id));
  return (
    stored.occurredOn === input.occurredOn &&
    stored.occurredAt === input.occurredAt &&
    stored.notes === input.notes &&
    usedIds.size === input.usedItemIds.length &&
    input.usedItemIds.every((id) => usedIds.has(id)) &&
    stored.participants.length === participants.length &&
    stored.participants.every((p, i) => participantState(p) === participantState(participants[i] as SessionParticipantInput))
  );
}

// Stored values of fields the Item's Attributes now hide are kept by every
// save: the phone can't see them to send them back. They stay with the same
// Participant (same id, same person).
function keepHiddenValues(
  participants: SessionParticipantInput[],
  stored: SessionParticipant[],
  visibleIds: ReadonlySet<string>,
): SessionParticipantInput[] {
  const byId = new Map(stored.map((p) => [p.id, p]));
  return participants.map((p) => {
    const before = byId.get(p.id);
    const samePerson = before && before.person.type === p.person.type && before.person.id === participantPersonId(p.person);
    if (!before || !samePerson) return p;
    const hidden = Object.entries(before.fields).filter(([fieldId]) => !visibleIds.has(fieldId));
    return hidden.length === 0 ? p : { ...p, fields: { ...p.fields, ...Object.fromEntries(hidden) } };
  });
}

// Replaces every Participant of the Session, with their values.
async function writeParticipants(db: Db, sessionId: string, participants: SessionParticipantInput[]) {
  await db.sessionParticipant.deleteMany({ where: { sessionId } });
  await db.sessionParticipant.createMany({
    data: participants.map((p, position) => ({
      id: p.id,
      sessionId,
      userId: p.person.type === "user" ? p.person.userId : null,
      guestId: p.person.type === "guest" ? p.person.guestId : null,
      position,
      verdictNumber: typeof p.verdict === "number" ? p.verdict : null,
      verdictLabel: typeof p.verdict === "string" ? p.verdict : null,
      notes: p.notes,
    })),
  });
  await db.sessionParticipantValue.createMany({
    data: participants.flatMap((p) =>
      Object.entries(p.fields).map(([fieldId, value]) => ({ participantId: p.id, fieldId, value })),
    ),
  });
}

// Which of the Guests the Participants name are the caller's own, locked for
// share until commit so a Guest can't be deleted or merged away between the
// check and the write.
async function lockOwnGuests(db: Db, ownerId: string, participants: SessionParticipantInput[]): Promise<string[]> {
  const named = participants.flatMap((p) => (p.person.type === "guest" ? [p.person.guestId] : []));
  if (named.length === 0) return [];
  const rows = await db.$queryRaw<{ id: string }[]>`
    select id from guest where "ownerId" = ${ownerId} and id in (${Prisma.join(named)}) for share`;
  return rows.map((row) => row.id);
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

// Newest first, in the one order of Sessions the phone shares.
function newestFirst(a: Session, b: Session): number {
  return compareSessions(b, a);
}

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

      // Held until commit, so the Session form (its mode, its Verdict's
      // scale, which fields show) can't change between the checks below and
      // the write, nor a lock on it count Participant values without these.
      await lockLevelForValueWrite(tx, item.levelId);
      // Likewise each Field's scale or configuration (field.updateScale and
      // field.updateConfig lock the row for update).
      await tx.$queryRaw`select id from field where "levelId" = ${item.levelId} for share`;

      // Locked for share so item.delete (which locks for update) can't remove
      // a used child between this check and the write.
      const children = await tx.$queryRaw<{ id: string }[]>`
        select id from item where "parentId" = ${item.id} for share`;
      const levelRow = await tx.level.findUniqueOrThrow({ where: { id: item.levelId } });
      const expressionLevel = await expressionLevelOf(tx, item.levelId);
      const attributes = await attributeValuesOf(tx, item.id);
      const checked = validateSession(input, {
        childItemIds: children.map((child) => child.id),
        loggerId: context.user.id,
        guestIds: await lockOwnGuests(tx, context.user.id, input.participants),
        level: toLevel(levelRow),
        fields: expressionLevel.fields,
        attributes,
      });
      if (!checked.success) throw errors.INVALID_SESSION({ data: { issues: checked.issues } });

      // A Participant id belongs to one Session for good.
      const participantIds = checked.participants.map((p) => p.id);
      if (participantIds.length > 0) {
        const elsewhere = await tx.sessionParticipant.count({
          where: { id: { in: participantIds }, sessionId: { not: input.id } },
        });
        if (elsewhere > 0) throw errors.ID_CONFLICT();
      }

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
          await writeParticipants(tx, input.id, checked.participants);
          return toSession(await tx.session.findUniqueOrThrow({ where: { id: input.id }, select: sessionSelect }));
        }
        existing = await lockSession(tx, input.id);
        if (!existing) throw new Error("Session vanished while its row was locked");
      }

      // A Session never moves between Items or Users.
      if (existing.loggedById !== context.user.id || existing.itemId !== item.id) throw errors.ID_CONFLICT();

      const stored = await tx.session.findUniqueOrThrow({ where: { id: input.id }, select: sessionSelect });
      const visibleIds = new Set(visibleFields(expressionLevel, { attributes, ratings: {} }).map((f) => f.id));
      const participants = keepHiddenValues(checked.participants, toSession(stored).participants, visibleIds);
      if (sameSession(stored, input, participants)) return toSession(stored);

      await tx.sessionUsedItem.deleteMany({ where: { sessionId: input.id } });
      await tx.sessionUsedItem.createMany({ data: usedRows });
      await writeParticipants(tx, input.id, participants);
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
    });
    return rows.map(toSession).sort(newestFirst);
  }),

  defaultParticipants: authed.session.defaultParticipants.handler(async ({ input, context, errors }) => {
    const collection = await findMemberCollection(prisma, input.collectionId, context.user.id);
    if (!collection) throw errors.NOT_FOUND();
    // The caller's own Sessions only: anyone else's would name their Guests.
    const where = { loggedById: context.user.id, item: { collectionId: collection.id } };
    // The most recent is on the latest day: order that day's in the shared order.
    const latestDay = await prisma.session.findFirst({ where, select: { occurredOn: true }, orderBy: { occurredOn: "desc" } });
    if (!latestDay) return null;
    const sameDay = await prisma.session.findMany({ where: { ...where, occurredOn: latestDay.occurredOn }, select: sessionSelect });
    const [latest] = sameDay.map(toSession).sort(newestFirst);
    return latest ? latest.participants.map((p) => p.person) : null;
  }),
};
