import { type Guest, guestNameKey } from "@repo/shared";
import { plural } from "./plural";

// The Participant picker's view of the User's Guest list: which Guests to
// offer for what's typed, and whether to offer creating a new one.

// The Guests whose name contains `query` (ignoring case), in list order, but
// none already taking part. With nothing typed, every one of them.
export function matchingGuests<T extends Guest>(guests: readonly T[], query: string, taking: ReadonlySet<string>): T[] {
  const key = guestNameKey(query);
  return guests.filter((guest) => !taking.has(guest.id) && guestNameKey(guest.name).includes(key));
}

// The name to create a new Guest with from what's typed, or null when there's
// nothing typed or a Guest already has that name (names are unique ignoring
// case, so that Guest is the one to pick).
export function newGuestName(guests: readonly Guest[], query: string): string | null {
  const name = query.trim();
  if (name === "") return null;
  const key = guestNameKey(name);
  return guests.some((guest) => guestNameKey(guest.name) === key) ? null : name;
}

// The Guest list with `guest` added, or replacing the one with its id, in the
// order guest.list gives (name ignoring case). For updating the cached list
// once a Guest is saved.
export function withGuest<T extends Guest>(guests: readonly T[] | undefined, guest: T): T[] {
  const key = (g: Guest) => guestNameKey(g.name);
  return [...(guests ?? []).filter((g) => g.id !== guest.id), guest].sort(
    (a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

function sessions(n: number) {
  return `${n} ${plural(n)("Session", "Sessions")}`;
}

// What the user reads before merging `source` into `target`. With
// `sharedSessionCount` (from GUESTS_SHARE_SESSIONS), it says what merging
// anyway gives up.
export function describeGuestMerge(source: string, target: string, sharedSessionCount: number | null): string {
  if (sharedSessionCount === null) {
    return `Every Session with ${source} will show ${target} instead, keeping what ${source} recorded. ${source} goes from your Guests.`;
  }
  return `${source} and ${target} are both in ${sessions(sharedSessionCount)}. Merging keeps ${target}'s values there and deletes ${source}'s. Every other Session with ${source} will show ${target} instead.`;
}

// What the user reads before deleting a Guest, or with `sessionCount` (from
// GUEST_IN_USE) why they can't.
export function describeGuestDelete(name: string, sessionCount: number | null): string {
  if (sessionCount === null) {
    return `${name} goes from your Guests. A Guest who is in any Session can't be deleted; merge them into another Guest instead.`;
  }
  return `${name} is in ${sessions(sessionCount)}, so they can't be deleted. Merge them into another Guest instead.`;
}
