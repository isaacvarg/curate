import type { Field } from "@repo/shared";

// `list` with the entry at `index` moved one place up (-1) or down (1); a
// move off either end changes nothing.
export function moveItem<T>(list: readonly T[], index: number, direction: 1 | -1): T[] {
  const target = index + direction;
  if (target < 0 || target >= list.length) return [...list];
  const next = [...list];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved as T);
  return next;
}

// The lists a Level's Fields are shown and reordered in: Attributes, overall
// Rating fields ("rating"), session Rating fields and Observations.
export type FieldGroup = "attribute" | "rating" | "sessionRating" | "observation";

export function fieldGroupOf(field: Pick<Field, "kind" | "form">): FieldGroup {
  return field.kind === "rating" && field.form === "session" ? "sessionRating" : field.kind;
}

// The ids of all of a Level's Fields after moving one of `group` one place up
// or down among the Fields of that group. field.reorder wants every Field at
// the Level, so the other groups' Fields keep their slots.
export function orderAfterMove(
  all: readonly Pick<Field, "id" | "kind" | "form">[],
  group: FieldGroup,
  index: number,
  direction: 1 | -1,
): string[] {
  const inGroup = (f: Pick<Field, "kind" | "form">) => fieldGroupOf(f) === group;
  const moved = moveItem(all.filter(inGroup), index, direction).map((f) => f.id);
  return all.map((f) => (inGroup(f) ? (moved.shift() as string) : f.id));
}
