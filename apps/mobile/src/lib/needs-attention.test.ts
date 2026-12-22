import type { Session } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { describeChange, describeDiscard } from "./needs-attention";
import type { Change, SyncInput } from "./sync";

let nextId = 1;
function change(recordId: string, write: SyncInput): Change {
  return { id: nextId++, mutation: { ...write, recordId }, status: "needs-attention", reason: "Refused." };
}

const guest = (name: string) => change("g1", { kind: "guest.upsert", input: { guest: { id: "g1", name } } });
const item = (name: string, parents: string[] = []) =>
  change(name, {
    kind: "item.create",
    input: {
      create: { id: name, collectionId: "c", levelId: "l", name },
      breadcrumb: parents.map((p) => ({ id: p, name: p, levelId: "l" })),
    },
  });
function session(id: string, revision = 0): Change {
  const shown: Session = {
    id,
    item: { id: "wingspan", name: "Wingspan" },
    occurredOn: "2026-12-19",
    occurredAt: null,
    notes: "",
    usedItems: [],
    participants: [],
    revision,
    loggedAt: "2026-12-19T20:00:00.000Z",
  };
  const save = { id, itemId: "wingspan", occurredOn: "2026-12-19", occurredAt: null, notes: "", usedItemIds: [], participants: [] };
  return change(id, { kind: "session.save", input: { save, shown } });
}

describe("describeChange", () => {
  it("names what each kind of change writes", () => {
    expect(describeChange(guest("Sam"))).toEqual({ title: "New Guest Sam" });
    expect(describeChange(item("Basement Stout", ["Beers", "Cellar Brewing"]))).toEqual({
      title: "New Item Basement Stout",
      subtitle: "In Beers › Cellar Brewing",
    });
    expect(describeChange(item("Beers"))).toEqual({ title: "New Item Beers" });
    expect(describeChange(session("s1"))).toEqual({ title: "New Session of Wingspan", session: expect.anything() });
    expect(describeChange(session("s1", 2))).toEqual({ title: "Changes to a Session of Wingspan", session: expect.anything() });
    expect(describeChange(change("s1", { kind: "session.delete", input: { id: "s1" } }))).toEqual({ title: "Deleting a Session" });
  });
});

describe("describeDiscard", () => {
  it("says a discarded Guest won't be added, and what happens to the Sessions waiting on them", () => {
    expect(describeDiscard(guest("Sam"), { discarded: [], edited: [] })).toBe("Sam won't be added.");
    expect(describeDiscard(guest("Sam"), { discarded: [], edited: [session("s1"), session("s2")] })).toBe(
      "Sam won't be added. The 2 Sessions waiting on them will be saved without them.",
    );
  });

  it("says what goes with a discarded Item and what is kept without it", () => {
    expect(
      describeDiscard(item("Basement Stout"), {
        discarded: [item("Aged"), session("s1"), session("s2")],
        edited: [session("s3")],
      }),
    ).toBe(
      "Basement Stout won't be added, nor the 1 Item under it. The 2 Sessions of them will be discarded. " +
        "The 1 Session that used it will be saved without it.",
    );
  });

  it("says a discarded Session save is lost, and a discarded delete leaves the Session", () => {
    expect(describeDiscard(session("s1"), { discarded: [], edited: [] })).toBe("This Session won't be logged.");
    expect(describeDiscard(session("s1", 3), { discarded: [], edited: [] })).toBe(
      "Your changes to this Session will be lost. It stays as it was last synced.",
    );
    expect(describeDiscard(change("s1", { kind: "session.delete", input: { id: "s1" } }), { discarded: [], edited: [] })).toBe(
      "The Session won't be deleted.",
    );
  });
});
