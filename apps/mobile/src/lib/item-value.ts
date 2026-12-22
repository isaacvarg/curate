import {
  type ItemValue,
  type ItemValueInputs,
  type ItemValueSession,
  type ItemValueSource,
  itemValue,
  type RatingScale,
  type Session,
} from "@repo/shared";
import type { Change } from "./sync";
import { formatVerdict } from "./verdict";

// Item `itemId`'s value for User `userId`, worked out with the shared
// `itemValue` from what the server last sent (item.get's `valueInput`), with
// the Session changes still waiting to sync applied on top: Sessions logged or
// edited on the phone count, deleted ones don't. Its children's values are the
// server's.
export function itemValueShown(
  itemId: string,
  userId: string,
  inputs: ItemValueInputs,
  changes: readonly Change[],
): ItemValue | null {
  let sessions: ItemValueSession[] = inputs.sessions;
  for (const { mutation } of changes) {
    if (mutation.kind !== "session.save" && mutation.kind !== "session.delete") continue;
    sessions = sessions.filter((s) => s.id !== mutation.recordId);
    // Only the Item's own Sessions: where it was only used, no value reads them.
    if (mutation.kind === "session.save" && mutation.input.shown.item.id === itemId) {
      sessions = [...sessions, valueSessionOf(mutation.input.shown, userId)];
    }
  }
  return itemValue(inputs.source, { ...inputs, sessions });
}

// A Session of the Item as the value reads it: who gave which Verdict.
function valueSessionOf(session: Session, userId: string): ItemValueSession {
  return {
    id: session.id,
    used: false,
    occurredOn: session.occurredOn,
    occurredAt: session.occurredAt,
    loggedAt: session.loggedAt,
    verdicts: session.participants.flatMap((p) =>
      p.verdict === null ? [] : [{ mine: p.person.type === "user" && p.person.id === userId, verdict: p.verdict }],
    ),
  };
}

// An Item's value next to it, on its Level's Overall Verdict scale. A whole
// step reads like a Verdict (stars on a star scale); an average between steps
// shows as a number to one decimal more than the step's, out of the maximum.
export function formatItemValue(scale: RatingScale, value: ItemValue): string {
  if (scale.kind === "labels") return String(value.display);
  const display = Number(value.display);
  const steps = (display - scale.min) / scale.step;
  if (Math.abs(steps - Math.round(steps)) < 1e-9) return formatVerdict(scale, Number(display.toFixed(10)));
  const decimals = decimalPlaces(scale.step) + 1;
  return `${Number(display.toFixed(decimals))}/${scale.max}`;
}

function decimalPlaces(n: number): number {
  const fraction = String(n).split(".")[1];
  return fraction ? fraction.length : 0;
}

// What each Item value source is called in Collection settings, the default
// first, with what it means.
export const itemValueSourceChoices: { value: ItemValueSource; label: string; description: string }[] = [
  {
    value: "overallThenSessionAverage",
    label: "Overall, else Session average",
    description: "Your Overall Verdict, or the average of your Session Verdicts when you haven't given one.",
  },
  { value: "overall", label: "Overall only", description: "Your Overall Verdict. Items without one are unrated." },
  { value: "sessionAverage", label: "Session average", description: "The average of your own Session Verdicts." },
  { value: "latestSession", label: "Latest Session", description: "Your Verdict in your most recent Session." },
  {
    value: "participantAverage",
    label: "Participant average",
    description: "The average of everyone's Session Verdicts, Guests included.",
  },
  {
    value: "childAverage",
    label: "Average of child Items",
    description: "The average of the child Items' values. An Item with no children shows as unrated, but counts in its parent's average at your Overall Verdict, else Session average.",
  },
];
