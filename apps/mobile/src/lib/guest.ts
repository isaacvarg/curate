import { type Guest, guestNameKey } from "@repo/shared";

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
