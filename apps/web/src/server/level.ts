import {
  defaultVerdict,
  type Level,
  sameRatingScale,
  type RatingScale,
  ratingScaleSchema,
  type SessionForm,
} from "@repo/shared";
import type { Prisma } from "@/generated/prisma/client";
import { findMemberCollection, findMemberLevel } from "./access";
import { prisma } from "./db";
import { authed } from "./orpc";

type LevelRow = Pick<
  Prisma.LevelGetPayload<object>,
  | "id"
  | "name"
  | "position"
  | "overallVerdictName"
  | "overallVerdictScale"
  | "sessionFormMode"
  | "sessionVerdictName"
  | "sessionVerdictScale"
>;

// A stored Level's Overall Verdict scale (a Json column), checked on read.
export function overallVerdictScaleOf(level: Pick<LevelRow, "overallVerdictScale">): RatingScale {
  return ratingScaleSchema.parse(level.overallVerdictScale);
}

export function toLevel(level: LevelRow): Level {
  return {
    id: level.id,
    name: level.name,
    position: level.position,
    overallVerdict: { name: level.overallVerdictName, scale: overallVerdictScaleOf(level) },
    sessionForm: sessionFormOf(level),
  };
}

// The stored Session Verdict is kept while the Level is "sameAsOverall", so a
// switch back to "own" finds it again; it is only shown in "own" mode.
function sessionFormOf(level: Pick<LevelRow, "sessionFormMode" | "sessionVerdictName" | "sessionVerdictScale">): SessionForm {
  if (level.sessionFormMode === "sameAsOverall") return { mode: "sameAsOverall" };
  if (level.sessionVerdictName === null) throw new Error("A Level with its own Session form has no Session Verdict.");
  return {
    mode: "own",
    verdict: { name: level.sessionVerdictName, scale: ratingScaleSchema.parse(level.sessionVerdictScale) },
  };
}

// Participants with a Verdict in Sessions at the Level: on the Session
// Verdict's scale in "own" mode, else on the Overall Verdict's.
function participantVerdictCount(tx: Prisma.TransactionClient, levelId: string) {
  return tx.sessionParticipant.count({
    where: {
      session: { item: { levelId } },
      OR: [{ verdictNumber: { not: null } }, { verdictLabel: { not: null } }],
    },
  });
}

// Sessions at the Level where any Participant recorded a Verdict or a field
// value. Notes alone don't count: they aren't on the Session form.
function sessionsWithParticipantValues(tx: Prisma.TransactionClient, levelId: string) {
  return tx.session.count({
    where: {
      item: { levelId },
      participants: {
        some: { OR: [{ verdictNumber: { not: null } }, { verdictLabel: { not: null } }, { values: { some: {} } }] },
      },
    },
  });
}

// Every new Level starts with the default Overall Verdict.
export const defaultOverallVerdictData = {
  overallVerdictName: defaultVerdict.name,
  overallVerdictScale: defaultVerdict.scale,
} satisfies Pick<Prisma.LevelUncheckedCreateInput, "overallVerdictName" | "overallVerdictScale">;

// Locks the Collection's row for the rest of the transaction, so two changes
// to its Levels can't both read the same deepest Level. Returns false when
// the Collection is missing or the User isn't a member.
export async function lockCollection(tx: Prisma.TransactionClient, collectionId: string, userId: string) {
  const collection = await findMemberCollection(tx, collectionId, userId);
  if (!collection) return false;
  await tx.$queryRaw`select id from collection where id = ${collection.id} for update`;
  return true;
}

// Locks a Level's row so its Overall Verdict scale can't change underneath a
// rating, nor a rating appear while the scale is being changed. "share" is
// for writers of ratings (many may hold it at once); "update" is for scale
// changes. Callers must have checked membership already.
export async function lockLevelVerdict(tx: Prisma.TransactionClient, levelId: string, mode: "share" | "update") {
  if (mode === "share") {
    await tx.$queryRaw`select id from level where id = ${levelId} for share`;
  } else {
    await tx.$queryRaw`select id from level where id = ${levelId} for update`;
  }
}

// For writers of an Item's values (Attributes and ratings): the share lock on
// the Level row also conflicts with field.setCondition's Level lock, so
// visibility is judged against conditions that can't change before commit.
// Take it before any Field lock, as everywhere that reads conditions.
export async function lockLevelForValueWrite(tx: Prisma.TransactionClient, levelId: string) {
  await lockLevelVerdict(tx, levelId, "share");
}

// Finds the caller's Level and locks its row for update, as before any change
// to its Verdicts or Session form: writers of ratings (rating.setOverall,
// session.save) take a share lock on the same row before reading the scale,
// so no rating can land between a count and the change. Null when it's
// missing or the caller isn't a member.
async function findAndLockLevel(tx: Prisma.TransactionClient, id: string, userId: string) {
  const found = await findMemberLevel(tx, id, userId);
  if (!found) return null;
  await lockLevelVerdict(tx, found.id, "update");
  return tx.level.findUniqueOrThrow({ where: { id: found.id } });
}

// Renames one of a locked Level's Verdicts and changes its scale. Resending
// the current scale (say, alongside a rename) isn't a change; a change is
// refused once anything is rated on the scale (`ratingCount`), since it would
// reinterpret those ratings. `columns` says where that Verdict is stored.
async function saveVerdict(
  tx: Prisma.TransactionClient,
  levelId: string,
  input: { name?: string; scale?: RatingScale },
  {
    currentScale,
    ratingCount,
    columns,
    scaleLocked,
  }: {
    currentScale: RatingScale;
    ratingCount: () => Promise<number>;
    columns: (name: string | undefined, scale: RatingScale | undefined) => Prisma.LevelUpdateInput;
    scaleLocked: (ratingCount: number) => Error;
  },
): Promise<Level> {
  const scaleChanges = input.scale !== undefined && !sameRatingScale(currentScale, input.scale);
  if (scaleChanges) {
    const count = await ratingCount();
    if (count > 0) throw scaleLocked(count);
  }
  const row = await tx.level.update({ where: { id: levelId }, data: columns(input.name, scaleChanges ? input.scale : undefined) });
  return toLevel(row);
}

export const level = {
  rename: authed.level.rename.handler(async ({ input, context, errors }) => {
    const found = await findMemberLevel(prisma, input.id, context.user.id);
    if (!found) throw errors.NOT_FOUND();
    return toLevel(await prisma.level.update({ where: { id: found.id }, data: { name: input.name } }));
  }),

  updateVerdict: authed.level.updateVerdict.handler(async ({ input, context, errors }) => {
    return prisma.$transaction(async (tx) => {
      const found = await findAndLockLevel(tx, input.id, context.user.id);
      if (!found) throw errors.NOT_FOUND();
      return saveVerdict(tx, found.id, input, {
        currentScale: overallVerdictScaleOf(found),
        // Only Overall Ratings with a Verdict: one with Rating field values
        // alone has nothing on this scale. In the "sameAsOverall" form the
        // Participants' Verdicts are on it too.
        async ratingCount() {
          const overallCount = await tx.overallRating.count({
            where: { item: { levelId: found.id }, OR: [{ verdictNumber: { not: null } }, { verdictLabel: { not: null } }] },
          });
          const sessionCount = found.sessionFormMode === "sameAsOverall" ? await participantVerdictCount(tx, found.id) : 0;
          return overallCount + sessionCount;
        },
        columns: (name, scale) => ({ overallVerdictName: name, overallVerdictScale: scale }),
        scaleLocked: (ratingCount) => errors.SCALE_LOCKED({ data: { ratingCount } }),
      });
    });
  }),

  setSessionFormMode: authed.level.setSessionFormMode.handler(async ({ input, context, errors }) => {
    return prisma.$transaction(async (tx) => {
      // The same row lock as a Verdict scale change: session.save takes it
      // for share first, so no Participant value lands between the count
      // below and the switch.
      const current = await findAndLockLevel(tx, input.id, context.user.id);
      if (!current) throw errors.NOT_FOUND();
      // Once Participants have values, switching would reinterpret them.
      if (input.mode !== current.sessionFormMode) {
        const sessionCount = await sessionsWithParticipantValues(tx, current.id);
        if (sessionCount > 0) throw errors.SESSION_FORM_LOCKED({ data: { sessionCount } });
      }
      // The first time it gets its own form, the Session Verdict starts as a
      // copy of the Overall Verdict.
      const firstOwn = input.mode === "own" && current.sessionVerdictName === null;
      const row = await tx.level.update({
        where: { id: current.id },
        data: {
          sessionFormMode: input.mode,
          ...(firstOwn
            ? { sessionVerdictName: current.overallVerdictName, sessionVerdictScale: overallVerdictScaleOf(current) }
            : {}),
        },
      });
      return toLevel(row);
    });
  }),

  updateSessionVerdict: authed.level.updateSessionVerdict.handler(async ({ input, context, errors }) => {
    return prisma.$transaction(async (tx) => {
      const found = await findAndLockLevel(tx, input.id, context.user.id);
      if (!found) throw errors.NOT_FOUND();
      const form = sessionFormOf(found);
      if (form.mode !== "own") throw errors.SAME_AS_OVERALL();
      return saveVerdict(tx, found.id, input, {
        currentScale: form.verdict.scale,
        ratingCount: () => participantVerdictCount(tx, found.id),
        columns: (name, scale) => ({ sessionVerdictName: name, sessionVerdictScale: scale }),
        scaleLocked: (ratingCount) => errors.SCALE_LOCKED({ data: { ratingCount } }),
      });
    });
  }),

  appendDeepest: authed.level.appendDeepest.handler(async ({ input, context, errors }) => {
    return prisma.$transaction(async (tx) => {
      if (!(await lockCollection(tx, input.collectionId, context.user.id))) throw errors.NOT_FOUND();
      const deepest = await tx.level.findFirst({
        where: { collectionId: input.collectionId },
        orderBy: { position: "desc" },
        select: { position: true },
      });
      const row = await tx.level.create({
        data: {
          collectionId: input.collectionId,
          name: input.name,
          position: (deepest?.position ?? -1) + 1,
          ...defaultOverallVerdictData,
        },
      });
      return toLevel(row);
    });
  }),

  removeDeepest: authed.level.removeDeepest.handler(async ({ input, context, errors }) => {
    await prisma.$transaction(async (tx) => {
      if (!(await lockCollection(tx, input.collectionId, context.user.id))) throw errors.NOT_FOUND();
      const deepest = await tx.level.findFirstOrThrow({
        where: { collectionId: input.collectionId },
        orderBy: { position: "desc" },
        select: { id: true, position: true, _count: { select: { items: true } } },
      });
      if (deepest.position === 0) throw errors.ONLY_LEVEL();
      // The Item foreign key also refuses this delete; checking first gives
      // the caller a typed error with the count. item.create takes the same
      // Collection lock, so no Item can land between this count and the delete.
      if (deepest._count.items > 0) throw errors.LEVEL_HAS_ITEMS({ data: { itemCount: deepest._count.items } });
      await tx.level.delete({ where: { id: deepest.id } });
    });
  }),
};
