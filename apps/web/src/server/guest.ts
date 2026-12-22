import { compareGuests, guestNameKey } from "@repo/shared";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { authed } from "./orpc";
import { rewriteParticipants, sessionsSharedBy } from "./participant-identity";

// Guests are owner-private: every lookup here is by the caller's ownerId, and
// no other module reads a Guest except through a Participant of the owner's
// own Session.

type Db = Prisma.TransactionClient;

const guestSelect = { id: true, name: true } as const;

// Serialises the owner's Guest writes until commit, so two upserts can't both
// pass the name check and then collide on the unique name.
async function lockGuestsOf(db: Db, ownerId: string) {
  await db.$queryRaw`select id from "user" where id = ${ownerId} for no key update`;
}

// The id of the owner's other Guest that already has this name (ignoring
// case), if any. Call under lockGuestsOf.
async function namesakeOf(db: Db, ownerId: string, guestId: string, name: string): Promise<string | null> {
  const namesake = await db.guest.findUnique({
    where: { ownerId_nameKey: { ownerId, nameKey: guestNameKey(name) } },
    select: { id: true },
  });
  return namesake && namesake.id !== guestId ? namesake.id : null;
}

// Gives the Guest its new name; one that's already the name changes nothing.
async function renameTo(db: Db, guest: { id: string; name: string }, name: string) {
  if (guest.name === name) return { id: guest.id, name };
  return db.guest.update({ where: { id: guest.id }, data: { name, nameKey: guestNameKey(name) }, select: guestSelect });
}

export const guest = {
  upsert: authed.guest.upsert.handler(async ({ input, context, errors }) => {
    const ownerId = context.user.id;
    return prisma.$transaction(async (tx) => {
      await lockGuestsOf(tx, ownerId);

      // A Guest merged away stays gone. Another User's reads as any other id.
      const merged = await tx.mergedGuest.findUnique({ where: { id: input.id }, select: { ownerId: true, targetId: true } });
      if (merged && merged.ownerId !== ownerId) throw errors.ID_CONFLICT();
      if (merged) throw errors.GUEST_MERGED({ data: { targetId: merged.targetId } });

      // Another User's Guest reads the same as an id used for anything else.
      const existing = await tx.guest.findUnique({ where: { id: input.id }, select: { ownerId: true, name: true } });
      if (existing && existing.ownerId !== ownerId) throw errors.ID_CONFLICT();

      const namesake = await namesakeOf(tx, ownerId, input.id, input.name);
      if (namesake) throw errors.GUEST_NAME_TAKEN({ data: { guestId: namesake } });

      if (!existing) {
        return tx.guest.create({
          data: { id: input.id, ownerId, name: input.name, nameKey: guestNameKey(input.name) },
          select: guestSelect,
        });
      }
      return renameTo(tx, { id: input.id, name: existing.name }, input.name);
    });
  }),

  rename: authed.guest.rename.handler(async ({ input, context, errors }) => {
    const ownerId = context.user.id;
    return prisma.$transaction(async (tx) => {
      await lockGuestsOf(tx, ownerId);
      const existing = await tx.guest.findFirst({ where: { id: input.id, ownerId }, select: guestSelect });
      if (!existing) throw errors.NOT_FOUND();

      const namesake = await namesakeOf(tx, ownerId, input.id, input.name);
      if (namesake) throw errors.GUEST_NAME_TAKEN({ data: { guestId: namesake } });

      return renameTo(tx, existing, input.name);
    });
  }),

  merge: authed.guest.merge.handler(async ({ input, context, errors }) => {
    const ownerId = context.user.id;
    return prisma.$transaction(async (tx) => {
      await lockGuestsOf(tx, ownerId);
      // For update, like delete: no session.save can name either Guest until
      // the merge commits, and one that names the source afterwards finds it
      // gone.
      const rows = await tx.$queryRaw<{ id: string; name: string }[]>`
        select id, name from guest
        where "ownerId" = ${ownerId} and id in (${input.sourceId}, ${input.targetId})
        order by id
        for update`;
      const target = rows.find((row) => row.id === input.targetId);
      if (rows.length !== 2 || !target) throw errors.NOT_FOUND();

      const source = { type: "guest", id: input.sourceId } as const;
      const into = { type: "guest", id: target.id } as const;
      if (!input.keepTargetValues) {
        const sessionIds = await sessionsSharedBy(tx, source, into);
        if (sessionIds.length > 0) throw errors.GUESTS_SHARE_SESSIONS({ data: { sessionIds } });
      }
      await rewriteParticipants(tx, source, into);
      // Remembered, with the Guests merged into the source before, as now the
      // target, so no queued write of them brings them back.
      await tx.mergedGuest.updateMany({ where: { targetId: input.sourceId }, data: { targetId: target.id } });
      await tx.mergedGuest.create({ data: { id: input.sourceId, ownerId, targetId: target.id } });
      await tx.guest.delete({ where: { id: input.sourceId } });
      return { id: target.id, name: target.name };
    });
  }),

  delete: authed.guest.delete.handler(async ({ input, context, errors }) => {
    const ownerId = context.user.id;
    await prisma.$transaction(async (tx) => {
      await lockGuestsOf(tx, ownerId);
      // For update: waits for any session.save naming the Guest (it holds the
      // row for share), and keeps new ones out until the delete commits.
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        select id from guest where id = ${input.id} and "ownerId" = ${ownerId} for update`;
      if (!row) return;

      const sessionCount = await tx.sessionParticipant.count({ where: { guestId: row.id } });
      if (sessionCount > 0) throw errors.GUEST_IN_USE({ data: { sessionCount } });
      await tx.guest.delete({ where: { id: row.id } });
    });
  }),

  list: authed.guest.list.handler(async ({ context }) => {
    const guests = await prisma.guest.findMany({ where: { ownerId: context.user.id }, select: guestSelect });
    return guests.sort(compareGuests);
  }),
};
