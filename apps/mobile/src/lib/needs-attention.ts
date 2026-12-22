// What the needs-attention screen says about a change the server refused:
// what it writes, and what discarding it does.
import type { GuestUpsertInput, Session } from "@repo/shared";
import { plural } from "./plural";
import type { Change, ItemCreation } from "./sync";

const sessions = (n: number) => `${n} ${plural(n)("Session", "Sessions")}`;

// What a change writes, as a row title. A Session save also gives the
// Session as the phone shows it, for its date.
export function describeChange(change: Change): { title: string; subtitle?: string; session?: Session } {
  const { kind, input } = change.mutation;
  if (kind === "guest.upsert") return { title: `New Guest ${(input as { guest: GuestUpsertInput }).guest.name}` };
  if (kind === "item.create") {
    const { create, breadcrumb } = input as ItemCreation;
    const title = `New Item ${create.name}`;
    return breadcrumb.length > 0 ? { title, subtitle: `In ${breadcrumb.map((b) => b.name).join(" › ")}` } : { title };
  }
  if (kind === "session.save") {
    const { shown } = input as { shown: Session };
    const what = isNew(shown) ? "New Session of" : "Changes to a Session of";
    return { title: `${what} ${shown.item.name}`, session: shown };
  }
  return { title: "Deleting a Session" };
}

// What the user reads before discarding `change`, given what goes with it
// and what goes on without it (`discardEffects`).
export function describeDiscard(change: Change, { discarded, edited }: { discarded: readonly Change[]; edited: readonly Change[] }): string {
  const { kind, input } = change.mutation;
  if (kind === "guest.upsert") {
    const { name } = (input as { guest: GuestUpsertInput }).guest;
    const parts = [`${name} won't be added.`];
    if (edited.length > 0) parts.push(`The ${sessions(edited.length)} waiting on them will be saved without them.`);
    return parts.join(" ");
  }
  if (kind === "item.create") {
    const { name } = (input as ItemCreation).create;
    const items = discarded.filter((c) => c.mutation.kind === "item.create").length;
    const ofThem = discarded.filter((c) => c.mutation.kind === "session.save").length;
    const parts = [
      items > 0 ? `${name} won't be added, nor the ${items} ${plural(items)("Item", "Items")} under it.` : `${name} won't be added.`,
    ];
    if (ofThem > 0) parts.push(`The ${sessions(ofThem)} of ${items > 0 ? "them" : "it"} will be discarded.`);
    if (edited.length > 0) parts.push(`The ${sessions(edited.length)} that used it will be saved without it.`);
    return parts.join(" ");
  }
  if (kind === "session.save") {
    return isNew((input as { shown: Session }).shown)
      ? "This Session won't be logged."
      : "Your changes to this Session will be lost. It stays as it was last synced.";
  }
  return "The Session won't be deleted.";
}

// A Session the server has never had: the phone shows it at revision 0.
function isNew(session: Session): boolean {
  return session.revision === 0;
}
