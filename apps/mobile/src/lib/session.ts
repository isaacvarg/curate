import type { Session, SessionSaveInput } from "@repo/shared";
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

// A new Session happens today, now, on the phone's clock, so live logging is
// one tap.
export function newSessionDraft(now: Date): SessionDraft {
  return { occurredOn: formatIsoDate(now), occurredAt: formatSessionTime(now), notes: "", usedItemIds: [] };
}

export function sessionDraftOf(session: Session): SessionDraft {
  return {
    occurredOn: session.occurredOn,
    occurredAt: session.occurredAt,
    notes: session.notes,
    usedItemIds: session.usedItems.map((item) => item.id),
  };
}

// The whole Session to save: every save sends all of it (spec #5).
export function toSessionSave(id: string, itemId: string, draft: SessionDraft): SessionSaveInput {
  return { id, itemId, ...draft };
}

export function describeSessionCount(count: number): string {
  if (count === 0) return "No Sessions yet";
  return `${count} ${plural(count)("Session", "Sessions")}`;
}
