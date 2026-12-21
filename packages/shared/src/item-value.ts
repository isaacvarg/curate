import { z } from "zod";
import { type RatingScale, type RatingValue, toUnitInterval } from "./rating-scale";

// Which value represents an Item, chosen per Collection (spec #5, FR-2.7).
// - overallThenSessionAverage (default): my Overall Verdict, or else my
//   Session average. The only fallback there is.
// - overall: my Overall Verdict only.
// - sessionAverage: the average of my own Session Verdicts.
// - latestSession: my Verdict in the most recent Session I have one in.
// - participantAverage: every Participant's Session Verdicts, Guests included.
// - childAverage: the average of the child Items' values, worked out the
//   same way. Items at the deepest Level have no children, so theirs is the
//   default's.
export const itemValueSourceSchema = z.enum([
  "overallThenSessionAverage",
  "overall",
  "sessionAverage",
  "latestSession",
  "participantAverage",
  "childAverage",
]);

export type ItemValueSource = z.infer<typeof itemValueSourceSchema>;

export const defaultItemValueSource: ItemValueSource = "overallThenSessionAverage";

// A Session in the Item's history, with the Verdicts its Participants
// recorded; `mine` marks the viewing User's own. `used` marks a Session of the
// parent Item where this one was only used, such as an expansion: it counts as
// played, but its Verdicts are the parent's, so no value reads them.
export type ItemValueSession = {
  id: string;
  used: boolean;
  occurredOn: string;
  occurredAt: string | null;
  // When it was logged, as an ISO instant.
  loggedAt: string;
  verdicts: { mine: boolean; verdict: RatingValue }[];
};

// What an Item's value is worked out from, for one viewing User.
export type ItemValueInput = {
  // The Item's Level's Overall Verdict scale: the value is shown on it.
  verdictScale: RatingScale;
  // The scale its Participants' Session Verdicts are on.
  sessionVerdictScale: RatingScale;
  // My Overall Verdict, or null.
  overallVerdict: RatingValue | null;
  sessions: ItemValueSession[];
  // The child Items, or null at the deepest Level, where there can be none.
  children: ItemValueInput[] | null;
};

// `unit` is the 0–1 value (what sorting compares); `display` is the same value
// on the Item's Overall Verdict scale: unrounded on a numeric scale, the
// nearest label on a label scale.
export const itemValueSchema = z.object({
  unit: z.number(),
  display: z.union([z.number(), z.string()]),
});

export type ItemValue = z.infer<typeof itemValueSchema>;

// The Item's value for the viewing User, or null when it's unrated.
export function itemValue(source: ItemValueSource, item: ItemValueInput): ItemValue | null {
  const unit = unitValue(source, item);
  return unit === null ? null : { unit, display: fromUnitInterval(item.verdictScale, unit) };
}

function unitValue(source: ItemValueSource, item: ItemValueInput): number | null {
  switch (source) {
    case "overallThenSessionAverage":
      return overall(item) ?? average(sessionVerdicts(item, "mine"));
    case "overall":
      return overall(item);
    case "sessionAverage":
      return average(sessionVerdicts(item, "mine"));
    case "participantAverage":
      return average(sessionVerdicts(item, "everyone"));
    case "latestSession":
      return latestOwnVerdict(item);
    case "childAverage":
      return childAverage(item);
  }
}

// The average of the children's values, each worked out the same way; the
// unrated ones are left out. Items at the deepest Level, which can't have
// children, are valued the default way instead.
function childAverage(item: ItemValueInput): number | null {
  if (item.children === null) return unitValue(defaultItemValueSource, item);
  return average(item.children.map(childAverage).filter((unit) => unit !== null));
}

function overall(item: ItemValueInput): number | null {
  return item.overallVerdict === null ? null : toUnitInterval(item.verdictScale, item.overallVerdict);
}

// The Item's own Sessions, without those where it was only used.
function ownSessions(item: ItemValueInput): ItemValueSession[] {
  return item.sessions.filter((s) => !s.used);
}

// The 0–1 values of the Item's Session Verdicts: mine only, or everyone's.
function sessionVerdicts(item: ItemValueInput, whose: "mine" | "everyone"): number[] {
  return ownSessions(item).flatMap((s) =>
    s.verdicts.filter((v) => whose === "everyone" || v.mine).map((v) => toUnitInterval(item.sessionVerdictScale, v.verdict)),
  );
}

// My Verdict in the most recent Session I recorded one in: by date, then time
// (an untimed Session counts as earlier in its day), then when it was logged,
// then id. The same order as the Item's Session history, newest first.
function latestOwnVerdict(item: ItemValueInput): number | null {
  let latest: { session: ItemValueSession; verdict: RatingValue } | null = null;
  for (const session of ownSessions(item)) {
    const own = session.verdicts.find((v) => v.mine);
    if (own && (latest === null || compareSessions(session, latest.session) > 0)) latest = { session, verdict: own.verdict };
  }
  return latest && toUnitInterval(item.sessionVerdictScale, latest.verdict);
}

// Negative when `a` is earlier than `b`.
function compareSessions(a: ItemValueSession, b: ItemValueSession): number {
  return (
    compareStrings(a.occurredOn, b.occurredOn) ||
    compareStrings(a.occurredAt ?? "", b.occurredAt ?? "") ||
    compareStrings(a.loggedAt, b.loggedAt) ||
    compareStrings(a.id, b.id)
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function average(units: number[]): number | null {
  return units.length === 0 ? null : units.reduce((sum, u) => sum + u, 0) / units.length;
}

function fromUnitInterval(scale: RatingScale, unit: number): RatingValue {
  if (scale.kind === "labels") return scale.labels[Math.round(unit * (scale.labels.length - 1))] as string;
  return scale.min + unit * (scale.max - scale.min);
}
