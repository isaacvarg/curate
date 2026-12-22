import {
  childAverageShare,
  type ItemValue,
  type ItemValueInput,
  type ItemValueInputs,
  type ItemValueSession,
  itemValue,
  type RatingValue,
  sessionVerdictOf,
} from "@repo/shared";
import type { Prisma } from "@/generated/prisma/client";
import { toLevel } from "./level";
import { verdictOf } from "./rating";
import { fromDateColumn, fromTimeColumn } from "./session";

type Db = Prisma.TransactionClient;

type Node = { levelId: string; childIds: string[] };

// The values of Items in one Collection for the viewing User, by the
// Collection's Item value source, worked out with the shared `itemValue` from
// the stored ratings. Items missing from the Collection are left out.
export async function itemValuesOf(
  db: Db,
  collectionId: string,
  itemIds: string[],
  viewerId: string,
): Promise<Map<string, ItemValue | null>> {
  const values = new Map<string, ItemValue | null>();
  if (itemIds.length === 0) return values;
  const { source, found, inputOf } = await loadInputs(db, collectionId, itemIds, viewerId);
  for (const id of found) values.set(id, itemValue(source, inputOf(id)));
  return values;
}

// What one Item's value is worked out from (item.get's `valueInput`), with
// its children's values already worked out, so the phone can work the value
// out again with the Sessions it holds that the server doesn't have yet.
export async function itemValueInputsOf(
  db: Db,
  collectionId: string,
  itemId: string,
  viewerId: string,
): Promise<ItemValueInputs> {
  const { source, inputOf, childIdsOf } = await loadInputs(db, collectionId, [itemId], viewerId);
  const { children, ...input } = inputOf(itemId);
  return {
    source,
    ...input,
    // Only the average of child Items reads them.
    children:
      source === "childAverage" && children !== null
        ? childIdsOf(itemId).map((id) => ({ value: childAverageShare(inputOf(id)) }))
        : null,
  };
}

// Reads, per Item: the viewer's own Overall Verdict, and the Participant
// Verdicts of the Item's own Sessions (everyone's: the shared function picks
// the viewer's where the source wants only those). Sessions where an Item
// was only used aren't read, since no value counts them. For childAverage,
// the same for every descendant, one Level per query. `found` are the
// requested Items in the Collection.
async function loadInputs(db: Db, collectionId: string, itemIds: string[], viewerId: string) {
  const collection = await db.collection.findUniqueOrThrow({
    where: { id: collectionId },
    select: { itemValueSource: true, levels: { orderBy: { position: "asc" } } },
  });
  const source = collection.itemValueSource;
  const levels = new Map(collection.levels.map((row) => [row.id, toLevel(row)]));
  const deepestLevelId = collection.levels.at(-1)?.id;

  const roots = await db.item.findMany({ where: { id: { in: itemIds }, collectionId }, select: { id: true, levelId: true } });
  const nodes = new Map<string, Node>(roots.map((row) => [row.id, { levelId: row.levelId, childIds: [] }]));
  if (source === "childAverage") {
    let parentIds = roots.map((row) => row.id);
    while (parentIds.length > 0) {
      const children = await db.item.findMany({
        where: { parentId: { in: parentIds } },
        select: { id: true, levelId: true, parentId: true },
      });
      for (const child of children) {
        nodes.set(child.id, { levelId: child.levelId, childIds: [] });
        if (child.parentId !== null) nodes.get(child.parentId)?.childIds.push(child.id);
      }
      parentIds = children.map((child) => child.id);
    }
  }
  const ids = [...nodes.keys()];

  const overall = new Map<string, RatingValue | null>();
  for (const row of await db.overallRating.findMany({
    where: { itemId: { in: ids }, userId: viewerId },
    select: { itemId: true, verdictNumber: true, verdictLabel: true },
  })) {
    overall.set(row.itemId, verdictOf(row));
  }

  const sessions = new Map<string, ItemValueSession[]>();
  if (source !== "overall") {
    const rows = await db.session.findMany({
      where: { itemId: { in: ids } },
      select: {
        id: true,
        itemId: true,
        occurredOn: true,
        occurredAt: true,
        createdAt: true,
        participants: {
          where: { OR: [{ verdictNumber: { not: null } }, { verdictLabel: { not: null } }] },
          select: { userId: true, verdictNumber: true, verdictLabel: true },
          orderBy: { position: "asc" },
        },
      },
    });
    for (const row of rows) {
      const list = sessions.get(row.itemId) ?? [];
      list.push({
        id: row.id,
        used: false,
        occurredOn: fromDateColumn(row.occurredOn),
        occurredAt: row.occurredAt && fromTimeColumn(row.occurredAt),
        loggedAt: row.createdAt.toISOString(),
        verdicts: row.participants.map((p) => ({
          mine: p.userId === viewerId,
          // Only Participants with a Verdict are read.
          verdict: verdictOf(p) as RatingValue,
        })),
      });
      sessions.set(row.itemId, list);
    }
  }

  function inputOf(id: string): ItemValueInput {
    const node = nodes.get(id) as Node;
    const level = levels.get(node.levelId);
    if (!level) throw new Error(`Item ${id} is at a Level outside its Collection.`);
    return {
      verdictScale: level.overallVerdict.scale,
      sessionVerdictScale: sessionVerdictOf(level).scale,
      overallVerdict: overall.get(id) ?? null,
      sessions: sessions.get(id) ?? [],
      children: node.levelId === deepestLevelId ? null : node.childIds.map(inputOf),
    };
  }

  return { source, found: roots.map((row) => row.id), inputOf, childIdsOf: (id: string) => nodes.get(id)?.childIds ?? [] };
}
