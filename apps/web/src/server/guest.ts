import { guestNameKey } from "@repo/shared";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { authed } from "./orpc";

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

export const guest = {
  upsert: authed.guest.upsert.handler(async ({ input, context, errors }) => {
    const ownerId = context.user.id;
    const nameKey = guestNameKey(input.name);
    return prisma.$transaction(async (tx) => {
      await lockGuestsOf(tx, ownerId);

      // Another User's Guest reads the same as an id used for anything else.
      const existing = await tx.guest.findUnique({ where: { id: input.id }, select: { ownerId: true, name: true } });
      if (existing && existing.ownerId !== ownerId) throw errors.ID_CONFLICT();

      const namesake = await tx.guest.findUnique({
        where: { ownerId_nameKey: { ownerId, nameKey } },
        select: { id: true },
      });
      if (namesake && namesake.id !== input.id) throw errors.GUEST_NAME_TAKEN({ data: { guestId: namesake.id } });

      if (!existing) {
        return tx.guest.create({ data: { id: input.id, ownerId, name: input.name, nameKey }, select: guestSelect });
      }
      if (existing.name === input.name) return { id: input.id, name: existing.name };
      return tx.guest.update({ where: { id: input.id }, data: { name: input.name, nameKey }, select: guestSelect });
    });
  }),

  list: authed.guest.list.handler(async ({ context }) => {
    return prisma.guest.findMany({
      where: { ownerId: context.user.id },
      select: guestSelect,
      orderBy: [{ nameKey: "asc" }, { id: "asc" }],
    });
  }),
};
