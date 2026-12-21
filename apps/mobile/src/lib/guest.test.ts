import { describe, expect, it } from "vitest";
import { matchingGuests, newGuestName, withGuest } from "./guest";

const ana = { id: "ana", name: "Ana" };
const bea = { id: "bea", name: "Bea" };
const sam = { id: "sam", name: "Sam" };
const samK = { id: "samk", name: "Sam K." };
const guests = [ana, bea, sam, samK];

describe("matchingGuests", () => {
  it("lists every Guest not yet taking part when nothing is typed", () => {
    expect(matchingGuests(guests, "  ", new Set(["bea"]))).toEqual([ana, sam, samK]);
  });

  it("finds Guests whose name contains what's typed, ignoring case", () => {
    expect(matchingGuests(guests, "SAM", new Set())).toEqual([sam, samK]);
    expect(matchingGuests(guests, " k.", new Set())).toEqual([samK]);
  });

  it("leaves out Guests already taking part", () => {
    expect(matchingGuests(guests, "sam", new Set(["sam"]))).toEqual([samK]);
  });
});

describe("newGuestName", () => {
  it("offers what's typed, trimmed, as a new Guest", () => {
    expect(newGuestName(guests, "  Jo ")).toBe("Jo");
  });

  it("offers nothing when nothing is typed", () => {
    expect(newGuestName(guests, "   ")).toBeNull();
  });

  it("offers nothing when a Guest already has that name, ignoring case", () => {
    expect(newGuestName(guests, "sam k.")).toBeNull();
  });

  it("still offers a name that only starts like an existing one", () => {
    expect(newGuestName(guests, "Sa")).toBe("Sa");
  });
});

describe("withGuest", () => {
  it("adds a new Guest in name order, ignoring case", () => {
    expect(withGuest([ana, sam], { id: "bo", name: "bo" })).toEqual([ana, { id: "bo", name: "bo" }, sam]);
  });

  it("replaces a Guest with the same id, such as after a rename", () => {
    expect(withGuest([ana, sam], { id: "sam", name: "Aaron" })).toEqual([{ id: "sam", name: "Aaron" }, ana]);
  });

  it("starts a list when there was none", () => {
    expect(withGuest(undefined, sam)).toEqual([sam]);
  });
});
