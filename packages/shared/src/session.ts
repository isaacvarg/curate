import { z } from "zod";
import { participantPersonId, type SessionParticipantInput } from "./api/session";
import type { Field, FieldValue } from "./field";
import { validateFieldValue } from "./field";
import { visibleFields } from "./conditions";
import { ratingValueSchema } from "./rating-scale";
import { type SessionForm, sessionFormFields } from "./session-form";
import type { Verdict } from "./verdict";

// The rules a Session must meet before it's saved, shared by the phone (before
// it queues a save) and the server (before it writes one), so the two never
// disagree.

// What a Session is checked against: facts about its Item that the caller
// looks up first.
export type SessionContext = {
  // The Session's Item's direct children: the only Items it can mark as used.
  childItemIds: readonly string[];
  // The User logging the Session: in this slice, the only User who can take
  // part in it.
  loggerId: string;
  // Ids of the logger's own Guests (all of them, or at least those the
  // Session names): the only Guests who can take part.
  guestIds: readonly string[];
  // The Item's Level, whose Session form the Participants fill in.
  level: { overallVerdict: Verdict; sessionForm: SessionForm };
  // The Level's Fields, in order.
  fields: readonly Field[];
  // The Item's Attribute values, which decide which fields show.
  attributes: Readonly<Record<string, FieldValue | undefined>>;
};

export const sessionIssueSchema = z.discriminatedUnion("kind", [
  // Only a direct child of the Session's Item can be used alongside it.
  z.object({ kind: z.literal("usedItemNotChild"), itemId: z.string() }),
  // Each used Item is listed once.
  z.object({ kind: z.literal("usedItemRepeated"), itemId: z.string() }),
  // Two Participants sent with the same id.
  z.object({ kind: z.literal("participantIdRepeated"), participantId: z.string() }),
  // The same person listed again; names the later Participant.
  z.object({ kind: z.literal("participantRepeated"), participantId: z.string() }),
  // A User other than the logger, or a Guest that isn't one of the logger's
  // own (another User's, or none at all; the two read the same): in this
  // slice only the logger and their Guests can take part.
  z.object({ kind: z.literal("participantNotAllowed"), participantId: z.string() }),
  // A Verdict that isn't on the Session form's Verdict scale.
  z.object({ kind: z.literal("verdictOutOfScale"), participantId: z.string(), message: z.string() }),
  // A value for a field the Level's Session form doesn't ask: an Attribute,
  // a Rating field of the other form, or a field that doesn't exist.
  z.object({ kind: z.literal("fieldNotOnForm"), participantId: z.string(), fieldId: z.string() }),
  // A value for a field the Item's Attributes hide: it can't be entered while
  // it can't be seen.
  z.object({ kind: z.literal("fieldHidden"), participantId: z.string(), fieldId: z.string() }),
  // A value that doesn't fit its field's type or scale.
  z.object({ kind: z.literal("invalidValue"), participantId: z.string(), fieldId: z.string(), message: z.string() }),
]);

export type SessionIssue = z.infer<typeof sessionIssueSchema>;

// On success, the Participants as they should be stored: notes trimmed,
// values normalised (a Rating snapped to its step, text trimmed).
export type SessionValidation =
  | { success: true; participants: SessionParticipantInput[] }
  | { success: false; issues: SessionIssue[] };

export function validateSession(
  session: { usedItemIds: readonly string[]; participants: readonly SessionParticipantInput[] },
  context: SessionContext,
): SessionValidation {
  const issues: SessionIssue[] = [...usedItemIssues(session.usedItemIds, context)];
  const form = sessionFormFields(context.level, context.fields);
  const onForm = new Map<string, Field>([...form.ratingFields, ...form.observations].map((f) => [f.id, f]));

  const visible = new Set(
    visibleFields({ fields: context.fields, verdict: context.level.overallVerdict }, {
      attributes: context.attributes,
      ratings: {},
    }).map((f) => f.id),
  );
  const verdictSchema = ratingValueSchema(form.verdict.scale);

  const guestIds = new Set(context.guestIds);
  const allowed = (person: SessionParticipantInput["person"]) =>
    person.type === "user" ? person.userId === context.loggerId : guestIds.has(person.guestId);
  const participantIds = new Set<string>();
  const people = new Set<string>();
  const participants = session.participants.map((participant) => {
    const participantId = participant.id;
    if (participantIds.has(participantId)) issues.push({ kind: "participantIdRepeated", participantId });
    participantIds.add(participantId);
    const person = personKey(participant.person);
    if (people.has(person)) issues.push({ kind: "participantRepeated", participantId });
    else if (!allowed(participant.person)) issues.push({ kind: "participantNotAllowed", participantId });
    people.add(person);
    let verdict = participant.verdict;
    if (verdict !== null) {
      const checked = verdictSchema.safeParse(verdict);
      if (checked.success) verdict = checked.data;
      else issues.push({ kind: "verdictOutOfScale", participantId, message: checked.error.issues[0]?.message ?? "" });
    }
    const fields: SessionParticipantInput["fields"] = {};
    for (const [fieldId, value] of Object.entries(participant.fields)) {
      const field = onForm.get(fieldId);
      if (!field) {
        issues.push({ kind: "fieldNotOnForm", participantId, fieldId });
        continue;
      }
      if (!visible.has(fieldId)) {
        issues.push({ kind: "fieldHidden", participantId, fieldId });
        continue;
      }
      const checked = validateFieldValue(field, value);
      if (checked.success) fields[fieldId] = checked.value as SessionParticipantInput["fields"][string];
      else issues.push({ kind: "invalidValue", participantId, fieldId, message: checked.message });
    }
    return { ...participant, verdict, fields, notes: participant.notes.trim() };
  });

  return issues.length === 0 ? { success: true, participants } : { success: false, issues };
}

// One key per person, whatever the kind, for spotting repeats.
function personKey(person: SessionParticipantInput["person"]): string {
  return `${person.type}:${participantPersonId(person)}`;
}

function usedItemIssues(usedItemIds: readonly string[], context: SessionContext): SessionIssue[] {
  const children = new Set(context.childItemIds);
  const seen = new Set<string>();
  const issues: SessionIssue[] = [];
  for (const itemId of usedItemIds) {
    if (seen.has(itemId)) issues.push({ kind: "usedItemRepeated", itemId });
    else if (!children.has(itemId)) issues.push({ kind: "usedItemNotChild", itemId });
    seen.add(itemId);
  }
  return issues;
}
