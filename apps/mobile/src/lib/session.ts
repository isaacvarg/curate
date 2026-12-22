import {
  type ParticipantPerson,
  type Session,
  type SessionIssue,
  type SessionParticipantInput,
  type SessionSaveInput,
} from "@repo/shared";
import { formatIsoDate } from "./attribute";
import { countSessions } from "./plural";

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

// The logging User: the User who logs the Session (its logged-by User), and
// the Participant id (made on the phone) they take part under.
export type LoggingUser = { participantId: string; userId: string };

// The logging User taking part, with nothing recorded yet.
export function loggingUserParticipant({ participantId, userId }: LoggingUser): SessionParticipantInput {
  return { id: participantId, person: { type: "user", userId }, verdict: null, fields: {}, notes: "" };
}

// One of the User's Guests taking part, with nothing recorded yet unless
// `recorded` says otherwise.
export function guestParticipant(
  participantId: string,
  guestId: string,
  recorded: Partial<Pick<SessionParticipantInput, "verdict" | "fields" | "notes">> = {},
): SessionParticipantInput {
  return { id: participantId, person: { type: "guest", guestId }, verdict: null, fields: {}, notes: "", ...recorded };
}

// Whether the Participant is the logging User.
export function isLoggingUser(participant: SessionParticipantInput, userId: string): boolean {
  return participant.person.type === "user" && participant.person.userId === userId;
}

// Who a new Session starts with (spec #5, story 27): the people of the
// logger's most recent Session in the Collection (session.defaultParticipants),
// each under a new id with nothing recorded, so the usual group is
// preselected. The logger alone when there was none (`defaults` null), or
// when it couldn't be loaded. Other Users can't take part in this slice.
export function startingParticipants(
  defaults: readonly ParticipantPerson[] | null,
  loggingUser: LoggingUser,
  newId: () => string,
): SessionParticipantInput[] {
  if (defaults === null) return [loggingUserParticipant(loggingUser)];
  return defaults.flatMap((person) => {
    if (person.type === "guest") return [guestParticipant(newId(), person.id)];
    return person.id === loggingUser.userId ? [loggingUserParticipant(loggingUser)] : [];
  });
}

// The ids of the Guests taking part in the draft.
export function guestIdsIn(draft: Pick<SessionDraft, "participants">): Set<string> {
  return new Set(draft.participants.flatMap((p) => (p.person.type === "guest" ? [p.person.guestId] : [])));
}

// A new Session happens today, now, on the phone's clock, with the logger
// taking part, so live logging is one tap.
export function newSessionDraft(now: Date, loggingUser: LoggingUser): SessionDraft {
  return {
    occurredOn: formatIsoDate(now),
    occurredAt: formatSessionTime(now),
    notes: "",
    usedItemIds: [],
    participants: [loggingUserParticipant(loggingUser)],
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
      person: p.person.type === "user" ? { type: "user", userId: p.person.id } : { type: "guest", guestId: p.person.id },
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
  return countSessions(count);
}

type Named = { id: string; name: string };

// The Session as it will read once saved, shown while its save waits to be
// sent: used Items in the Item's child order, Participants with their names
// (a Guest's from `guests`, the logger's Guests). `revision` is the one the
// edit started from (0 for a new Session), and `loggedAt` when it was first
// logged (now, for a new Session).
export function shownSessionOf(
  save: SessionSaveInput,
  {
    item,
    children,
    logger,
    guests,
    revision,
    loggedAt,
  }: { item: Named; children: readonly Named[]; logger: Named; guests: readonly Named[]; revision: number; loggedAt: string },
): Session {
  const used = new Set(save.usedItemIds);
  const guestName = (guestId: string) => guests.find((guest) => guest.id === guestId)?.name ?? "";
  return {
    id: save.id,
    item: { id: item.id, name: item.name },
    occurredOn: save.occurredOn,
    occurredAt: save.occurredAt,
    notes: save.notes.trim(),
    usedItems: children.filter((child) => used.has(child.id)).map(({ id, name }) => ({ id, name })),
    participants: save.participants.map((p) => ({
      id: p.id,
      person:
        p.person.type === "user"
          ? { type: "user", id: p.person.userId, name: p.person.userId === logger.id ? logger.name : "" }
          : { type: "guest", id: p.person.guestId, name: guestName(p.person.guestId) },
      verdict: p.verdict,
      fields: p.fields,
      notes: p.notes.trim(),
    })),
    revision,
    loggedAt,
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

