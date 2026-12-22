import type { CollectionDeletePreview, FieldDeletePreview, ItemDeletePreview } from "@repo/shared";
import { countSessions } from "./plural";

function count(n: number, singular: string, plural: string) {
  return `${n} ${n === 1 ? singular : plural}`;
}

// The preview counts include every Collection Member's Overall Ratings, not
// just the caller's.
function ratings(n: number, suffix = "") {
  return `${count(n, "Overall Rating", "Overall Ratings")}${suffix}, including other members' ratings`;
}

// What the user reads before confirming a Collection delete.
export function describeCollectionDelete({ itemCount, overallRatingCount }: CollectionDeletePreview): string {
  if (itemCount === 0) return "This Collection has no Items, so nothing else is deleted.";
  const items = count(itemCount, "Item", "Items");
  if (overallRatingCount === 0) return `This also deletes ${items}.`;
  return `This also deletes ${items} and ${ratings(overallRatingCount)}.`;
}

// What the user reads before confirming an Item delete. With no children,
// the Sessions and ratings named are the Item's own ("of it").
export function describeItemDelete({ descendantCount, overallRatingCount, sessionCount }: ItemDeletePreview): string {
  if (sessionCount === 0) {
    if (descendantCount === 0) {
      if (overallRatingCount === 0) return "Nothing else is deleted with it.";
      return `This also deletes ${ratings(overallRatingCount, " of it")}.`;
    }
    const items = `${count(descendantCount, "Item", "Items")} inside it`;
    if (overallRatingCount === 0) return `This also deletes ${items}.`;
    return `This also deletes ${items} and ${ratings(overallRatingCount)}.`;
  }
  const parts = [
    ...(descendantCount > 0 ? [`${count(descendantCount, "Item", "Items")} inside it`] : []),
    countSessions(sessionCount),
    ...(overallRatingCount > 0 ? [count(overallRatingCount, "Overall Rating", "Overall Ratings")] : []),
  ];
  const others = overallRatingCount > 0 ? "Sessions and ratings" : "Sessions";
  return `This also deletes ${listed(parts)}${descendantCount === 0 ? " of it" : ""}, including other members' ${others}.`;
}

// "a", "a and b", "a, b and c".
function listed(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

// What the user reads before confirming the delete of an Attribute, a Rating
// field, an Observation, or one choice option. While other fields' conditions use it, it can't
// be deleted: they are named instead of the counts.
export function describeFieldDelete(
  { valueCount, dependentConditions }: FieldDeletePreview,
  what: "attribute" | "rating" | "observation" | "option",
): string {
  if (dependentConditions.length > 0) {
    return `Other fields' conditions use it, so it can't be deleted yet: ${dependentConditions.map((c) => c.description).join("; ")}. Change or clear those conditions first.`;
  }
  let text: string;
  if (what === "attribute") {
    text =
      valueCount === 0
        ? "No Item has a value for it, so nothing else is deleted."
        : `This also deletes its value on ${count(valueCount, "Item", "Items")}.`;
  } else if (what === "rating") {
    text =
      valueCount === 0
        ? "No Overall Rating has a value for it, so nothing else is deleted."
        : `This also deletes its value in ${count(valueCount, "Overall Rating", "Overall Ratings")}, including other members' ratings. Overall Ratings left with nothing in them are removed too.`;
  } else if (what === "observation") {
    // Nothing stores an Observation's values yet.
    text = "Nothing else is deleted.";
  } else {
    text =
      valueCount === 0
        ? "No Item uses this option, so nothing else changes."
        : `This clears the option from ${count(valueCount, "Item", "Items")}. Their other choices stay.`;
  }
  return text;
}
