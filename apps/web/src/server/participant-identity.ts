import { Prisma } from "@/generated/prisma/client";

// Rewriting who a Participant is while keeping what they recorded: merging
// one Guest into another, and later a User claiming a Guest (spec #5). Both
// go through here, so the history-keeping rules live in one place.

type Db = Prisma.TransactionClient;

// Who a Participant is: exactly one of a User or a Guest.
export type Person = { type: "user"; id: string } | { type: "guest"; id: string };

function personWhere(person: Person) {
  return person.type === "user" ? { userId: person.id } : { guestId: person.id };
}

function personColumn(person: Person) {
  return Prisma.raw(person.type === "user" ? `"userId"` : `"guestId"`);
}

// The Sessions both people take part in, by id. Rewriting `from` into `to`
// there would put the same person in a Session twice.
export async function sessionsSharedBy(db: Db, from: Person, to: Person): Promise<string[]> {
  const rows = await db.session.findMany({
    where: { AND: [{ participants: { some: personWhere(from) } }, { participants: { some: personWhere(to) } }] },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return rows.map((row) => row.id);
}

// Makes every Participant who is `from` into `to`, keeping the Participant's
// id, Verdict, values and notes. In a Session where both take part, `to`'s
// Participant stays as it is and `from`'s goes with its values; callers that
// mustn't lose those check `sessionsSharedBy` first. Every Session changed
// goes up one revision, so phones holding an older copy start over from this
// one. Returns those Sessions' ids.
//
// The callers lock both people first, so no session.save adds or removes
// either of them meanwhile.
export async function rewriteParticipants(db: Db, from: Person, to: Person): Promise<string[]> {
  // The same lock session.save takes, in the same order (people, then the
  // Session), so a save of one of these Sessions runs wholly before or after.
  const sessions = await db.$queryRaw<{ id: string }[]>`
    select s.id from item_session s
    where exists (
      select 1 from session_participant p where p."sessionId" = s.id and p.${personColumn(from)} = ${from.id}
    )
    order by s.id
    for update of s`;
  if (sessions.length === 0) return [];
  const sessionIds = sessions.map((row) => row.id);

  const shared = await sessionsSharedBy(db, from, to);
  if (shared.length > 0) {
    await db.sessionParticipant.deleteMany({ where: { sessionId: { in: shared }, ...personWhere(from) } });
  }
  await db.sessionParticipant.updateMany({
    where: personWhere(from),
    data: to.type === "user" ? { userId: to.id, guestId: null } : { guestId: to.id, userId: null },
  });
  await db.session.updateMany({ where: { id: { in: sessionIds } }, data: { revision: { increment: 1 } } });
  return sessionIds;
}
