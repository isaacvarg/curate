import { z } from "zod";

// The rules a Session must meet before it's saved, shared by the phone (before
// it queues a save) and the server (before it writes one), so the two never
// disagree.

// What a Session is checked against: facts about its Item that the caller
// looks up first.
export type SessionContext = {
  // The Session's Item's direct children: the only Items it can mark as used.
  childItemIds: readonly string[];
};

export const sessionIssueSchema = z.discriminatedUnion("kind", [
  // Only a direct child of the Session's Item can be used alongside it.
  z.object({ kind: z.literal("usedItemNotChild"), itemId: z.string() }),
  // Each used Item is listed once.
  z.object({ kind: z.literal("usedItemRepeated"), itemId: z.string() }),
]);

export type SessionIssue = z.infer<typeof sessionIssueSchema>;

export type SessionValidation = { success: true } | { success: false; issues: SessionIssue[] };

export function validateSession(session: { usedItemIds: readonly string[] }, context: SessionContext): SessionValidation {
  const children = new Set(context.childItemIds);
  const seen = new Set<string>();
  const issues: SessionIssue[] = [];
  for (const itemId of session.usedItemIds) {
    if (seen.has(itemId)) issues.push({ kind: "usedItemRepeated", itemId });
    else if (!children.has(itemId)) issues.push({ kind: "usedItemNotChild", itemId });
    seen.add(itemId);
  }
  return issues.length === 0 ? { success: true } : { success: false, issues };
}
