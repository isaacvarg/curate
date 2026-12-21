import { describe, expect, it } from "vitest";
import { validateSession } from "./session";

// Wingspan's direct children: two expansions.
const wingspan = { childItemIds: ["european", "oceania"] };

describe("validateSession: used Items", () => {
  it("accepts a Session that used no Items", () => {
    expect(validateSession({ usedItemIds: [] }, wingspan)).toEqual({ success: true });
  });

  it("accepts direct child Items of the Session's Item", () => {
    expect(validateSession({ usedItemIds: ["european", "oceania"] }, wingspan)).toEqual({ success: true });
  });

  it("rejects an Item that isn't a direct child, naming it", () => {
    expect(validateSession({ usedItemIds: ["european", "catan-seafarers"] }, wingspan)).toEqual({
      success: false,
      issues: [{ kind: "usedItemNotChild", itemId: "catan-seafarers" }],
    });
  });

  it("rejects the same Item used twice", () => {
    expect(validateSession({ usedItemIds: ["european", "european"] }, wingspan)).toEqual({
      success: false,
      issues: [{ kind: "usedItemRepeated", itemId: "european" }],
    });
  });

  it("rejects every used Item of an Item with no children", () => {
    expect(validateSession({ usedItemIds: ["european"] }, { childItemIds: [] })).toEqual({
      success: false,
      issues: [{ kind: "usedItemNotChild", itemId: "european" }],
    });
  });
});
