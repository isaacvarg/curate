import { describe, expect, it } from "vitest";
import { countSessions, plural } from "./plural";

describe("plural", () => {
  it("picks the singular only at exactly one", () => {
    expect(plural(1)("Item has", "Items have")).toBe("Item has");
    expect(plural(0)("Item has", "Items have")).toBe("Items have");
    expect(plural(2)("Item has", "Items have")).toBe("Items have");
  });
});

describe("countSessions", () => {
  it("counts Sessions, singular only at one", () => {
    expect(countSessions(1)).toBe("1 Session");
    expect(countSessions(0)).toBe("0 Sessions");
    expect(countSessions(3)).toBe("3 Sessions");
  });
});
