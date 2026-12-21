import type { Session, SessionIssue, SessionParticipantInput, SessionSaveInput } from "@repo/shared";
import { formatIsoDate } from "./attribute";
import { plural } from "./plural";

// A Session as the editor holds it: everything a save sends but its ids.
export type SessionDraft = Omit<SessionSaveInput, "id" | "itemId">;

// The picker's local time as "HH:MM".
export function formatSessionTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// "HH:MM" on the given local day, for the time picker, or null for no time.
export function parseSessionTime(time: string | null, day: Date): Date | null {
  if (time === null) return null;
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes);
}

// The User logging the Session, and the id (made on the phone) they take part
// under.
export type Logger = { participantId: string; userId: string };

// The logger taking part, with nothing recorded yet.
export function loggerParticipant(logger: Logger): SessionParticipantInput {
  return { id: logger.participantId, person: { type: "user", userId: logger.userId }, verdict: null, fields: {}, notes: "" };
}

// A new Session happens today, now, on the phone's clock, with the logger
// taking part, so live logging is one tap.
export function newSessionDraft(now: Date, logger: Logger): SessionDraft {
  return {
    occurredOn: formatIsoDate(now),
    occurredAt: formatSessionTime(now),
    notes: "",
    usedItemIds: [],
    participants: [loggerParticipant(logger)],
  };
}

export function sessionDraftOf(session: Session): SessionDraft {
  return {
    occurredOn: session.occurredOn,
    occurredAt: session.occurredAt,
    notes: session.notes,
    usedItemIds: session.usedItems.map((item) => item.id),
    participants: session.participants.map((p) => ({
      id: p.id,
      person: { type: "user", userId: p.person.id },
      verdict: p.verdict,
      fields: p.fields,
      notes: p.notes,
    })),
  };
}

type ParticipantValue = SessionParticipantInput["fields"][string];

// Sets one of a Participant's field values. Clearing it (null), blank text or
// no options picked leaves the field out: it has no value.
export function setParticipantValue(
  participant: SessionParticipantInput,
  fieldId: string,
  value: ParticipantValue | null,
): SessionParticipantInput {
  const { [fieldId]: _previous, ...rest } = participant.fields;
  const empty = value === null || (typeof value === "string" && value.trim() === "") || (Array.isArray(value) && value.length === 0);
  return { ...participant, fields: empty ? rest : { ...rest, [fieldId]: value } };
}

// The whole Session to save: every save sends all of it (spec #5), except the
// values of fields the Item hides now (not in `visibleFieldIds`). The editor
// can't show those, and the server keeps them as they were.
export function toSessionSave(
  id: string,
  itemId: string,
  draft: SessionDraft,
  visibleFieldIds: ReadonlySet<string>,
): SessionSaveInput {
  const participants = draft.participants.map((p) => ({
    ...p,
    fields: Object.fromEntries(Object.entries(p.fields).filter(([fieldId]) => visibleFieldIds.has(fieldId))),
  }));
  return { id, itemId, ...draft, participants };
}

export function describeSessionCount(count: number): string {
  if (count === 0) return "No Sessions yet";
  return `${count} ${plural(count)("Session", "Sessions")}`;
}

type Named = { id: string; name: string };

// The Session as it will read once saved, shown while its save waits to be
// sent: used Items in the Item's child order, Participants with their names.
// `revision` is the one the edit started from (0 for a new Session).
export function shownSessionOf(
  save: SessionSaveInput,
  { item, children, logger, revision }: { item: Named; children: readonly Named[]; logger: Named; revision: number },
): Session {
  const used = new Set(save.usedItemIds);
  return {
    id: save.id,
    item: { id: item.id, name: item.name },
    occurredOn: save.occurredOn,
    occurredAt: save.occurredAt,
    notes: save.notes.trim(),
    usedItems: children.filter((child) => used.has(child.id)).map(({ id, name }) => ({ id, name })),
    participants: save.participants.map((p) => ({
      id: p.id,
      person: { type: "user", id: p.person.userId, name: p.person.userId === logger.id ? logger.name : "" },
      verdict: p.verdict,
      fields: p.fields,
      notes: p.notes.trim(),
    })),
    revision,
  };
}

// What to fix, for the Session's broken rules as the phone found them before
// queuing the save. One line per problem, naming the field where there is one.
export function describeSessionIssues(issues: readonly SessionIssue[], fields: readonly Named[]): string[] {
  const fieldName = (fieldId: string) => fields.find((f) => f.id === fieldId)?.name ?? "A field";
  const lines = issues.map((issue) => {
    switch (issue.kind) {
      case "usedItemNotChild":
        return "Something marked as used isn't part of this Item.";
      case "usedItemRepeated":
        return "Something is marked as used twice.";
      case "participantIdRepeated":
      case "participantRepeated":
        return "Someone is listed twice.";
      case "participantNotAllowed":
        return "Someone listed can't take part in this Session.";
      case "verdictOutOfScale":
        return `Verdict: ${issue.message}`;
      case "fieldNotOnForm":
        return `${fieldName(issue.fieldId)} isn't asked on this Session form.`;
      case "fieldHidden":
        return `${fieldName(issue.fieldId)} doesn't apply to this Item.`;
      case "invalidValue":
        return `${fieldName(issue.fieldId)}: ${issue.message}`;
    }
  });
  return [...new Set(lines)];
}

