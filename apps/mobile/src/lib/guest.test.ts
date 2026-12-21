import { describe, expect, it } from "vitest";
import { describeGuestDelete, describeGuestMerge, matchingGuests, newGuestName, withGuest } from "./guest";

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

describe("describeGuestMerge", () => {
  it("says the source's Sessions become the target's and the source goes", () => {
    expect(describeGuestMerge("Sammy", "Sam", null)).toBe(
      "Every Session with Sammy will show Sam instead, keeping what Sammy recorded. Sammy goes from your Guests.",
    );
  });

  it("says where both took part only the target's values are kept", () => {
    expect(describeGuestMerge("Sammy", "Sam", 1)).toBe(
      "Sammy and Sam are both in 1 Session. Merging keeps Sam's values there and deletes Sammy's. Every other Session with Sammy will show Sam instead.",
    );
    expect(describeGuestMerge("Sammy", "Sam", 3)).toMatch(/^Sammy and Sam are both in 3 Sessions\./);
  });
});

describe("describeGuestDelete", () => {
  it("asks before removing a Guest, noting that one in Sessions stays", () => {
    expect(describeGuestDelete("Sam", null)).toBe(
      "Sam goes from your Guests. A Guest who is in any Session can't be deleted; merge them into another Guest instead.",
    );
  });

  it("says how many Sessions keep the Guest from being deleted", () => {
    expect(describeGuestDelete("Sam", 1)).toBe("Sam is in 1 Session, so they can't be deleted. Merge them into another Guest instead.");
    expect(describeGuestDelete("Sam", 4)).toBe("Sam is in 4 Sessions, so they can't be deleted. Merge them into another Guest instead.");
  });
});
