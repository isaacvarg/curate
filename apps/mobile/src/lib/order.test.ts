import { describe, expect, it } from "vitest";
import { moveItem, orderAfterMove } from "./order";

describe("moveItem", () => {
  it("moves an entry one place and stays put at the ends", () => {
    expect(moveItem(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });
});

const fields = [
  { id: "a", kind: "attribute" },
  { id: "p", kind: "rating" },
  { id: "b", kind: "attribute" },
  { id: "q", kind: "rating" },
  { id: "r", kind: "rating" },
] as const;

describe("orderAfterMove", () => {
  it("moves a Rating field among the Rating fields and leaves Attributes in their slots", () => {
    expect(orderAfterMove(fields, "rating", 2, -1)).toEqual(["a", "p", "b", "r", "q"]);
    expect(orderAfterMove(fields, "rating", 0, 1)).toEqual(["a", "q", "b", "p", "r"]);
  });

  it("moves an Attribute among the Attributes", () => {
    expect(orderAfterMove(fields, "attribute", 0, 1)).toEqual(["b", "p", "a", "q", "r"]);
  });

  it("lists every Field exactly once, and stays put at either end", () => {
    expect(orderAfterMove(fields, "rating", 0, -1)).toEqual(["a", "p", "b", "q", "r"]);
    expect(orderAfterMove(fields, "rating", 2, 1)).toEqual(["a", "p", "b", "q", "r"]);
  });
});

// A Level with both forms: overall Rating fields (p, q), session Rating fields
// (s, t) and an Observation (o) between them.
const withSessionForm = [
  { id: "p", kind: "rating", form: "overall" },
  { id: "s", kind: "rating", form: "session" },
  { id: "o", kind: "observation", form: "session" },
  { id: "q", kind: "rating", form: "overall" },
  { id: "t", kind: "rating", form: "session" },
] as const;

describe("orderAfterMove with a Session form", () => {
  it("moves a session Rating field among the session Rating fields only", () => {
    expect(orderAfterMove(withSessionForm, "sessionRating", 0, 1)).toEqual(["p", "t", "o", "q", "s"]);
  });

  it("moves an overall Rating field among the overall Rating fields only", () => {
    expect(orderAfterMove(withSessionForm, "rating", 1, -1)).toEqual(["q", "s", "o", "p", "t"]);
  });

  it("keeps a lone Observation in its slot", () => {
    expect(orderAfterMove(withSessionForm, "observation", 0, 1)).toEqual(["p", "s", "o", "q", "t"]);
  });
});
