import { z } from "zod";
import { compareSessions, type SessionMoment } from "./api/session";
import { type RatingScale, ratingScaleSchema, type RatingValue, toUnitInterval } from "./rating-scale";

// Which value represents an Item, chosen per Collection (spec #5, FR-2.7).
// - overallThenSessionAverage (default): my Overall Verdict, or else my
//   Session average. The only fallback there is.
// - overall: my Overall Verdict only.
// - sessionAverage: the average of my own Session Verdicts.
// - latestSession: my Verdict in the most recent Session I have one in.
// - participantAverage: every Participant's Session Verdicts, Guests included.
// - childAverage: the average of the child Items' values. An Item with no
//   children shows as unrated, but counts at its default value in its
//   parent's average (`childAverageShare`), so a Season's number still comes
//   from its Episodes.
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
export type ItemValueSession = SessionMoment & {
  used: boolean;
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
  children: ItemValueChild[] | null;
};

// A child Item: what its value is worked out from, or what it counts for in
// the average already worked out (`childAverageShare`, null when it counts
// for nothing), as the server sends it with one Item so the phone needn't
// have the whole subtree.
export type ItemValueChild = ItemValueInput | { value: ItemValue | null };

// `unit` is the 0–1 value (what sorting compares); `display` is the same value
// on the Item's Overall Verdict scale: unrounded on a numeric scale, the
// nearest label on a label scale.
export const itemValueSchema = z.object({
  unit: z.number(),
  display: z.union([z.number(), z.string()]),
});

export type ItemValue = z.infer<typeof itemValueSchema>;

const ratingValueSchema = z.union([z.number(), z.string()]);

export const itemValueSessionSchema = z.object({
  id: z.string(),
  used: z.boolean(),
  occurredOn: z.string(),
  occurredAt: z.string().nullable(),
  loggedAt: z.string(),
  verdicts: z.array(z.object({ mine: z.boolean(), verdict: ratingValueSchema })),
});

// What one Item's value is worked out from, as item.get gives it: its
// Collection's source, and the `ItemValueInput` with its children's values
// already worked out (null unless the source is the average of child Items).
// The phone works the value out again from these with the Sessions it holds
// that the server doesn't have yet.
export const itemValueInputsSchema = z.object({
  source: itemValueSourceSchema,
  verdictScale: ratingScaleSchema,
  sessionVerdictScale: ratingScaleSchema,
  overallVerdict: ratingValueSchema.nullable(),
  sessions: z.array(itemValueSessionSchema),
  children: z.array(z.object({ value: itemValueSchema.nullable() })).nullable(),
});

export type ItemValueInputs = z.infer<typeof itemValueInputsSchema>;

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

// What an Item counts for in its parent's average of child Items: the
// average of its own children, or its default value when it has none (at the
// deepest Level, or none yet). Null when it counts for nothing. Shown on the
// Item's own Overall Verdict scale.
export function childAverageShare(item: ItemValueInput): ItemValue | null {
  const unit = shareOf(item);
  return unit === null ? null : { unit, display: fromUnitInterval(item.verdictScale, unit) };
}

// The average of the children's shares, leaving out those that count for
// nothing. An Item with no children is unrated: the only fallback is the
// default's (spec #5), and it only applies where the Item is averaged as a child.
function childAverage(item: ItemValueInput): number | null {
  if (item.children === null || item.children.length === 0) return null;
  return average(
    item.children.map((child) => ("value" in child ? (child.value?.unit ?? null) : shareOf(child))).filter((unit) => unit !== null),
  );
}

function shareOf(item: ItemValueInput): number | null {
  return item.children === null || item.children.length === 0 ? unitValue(defaultItemValueSource, item) : childAverage(item);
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

// My Verdict in the most recent Session I recorded one in, in the one order
// of Sessions (`compareSessions`).
function latestOwnVerdict(item: ItemValueInput): number | null {
  let latest: { session: ItemValueSession; verdict: RatingValue } | null = null;
  for (const session of ownSessions(item)) {
    const own = session.verdicts.find((v) => v.mine);
    if (own && (latest === null || compareSessions(session, latest.session) > 0)) latest = { session, verdict: own.verdict };
  }
  return latest && toUnitInterval(item.sessionVerdictScale, latest.verdict);
}

function average(units: number[]): number | null {
  return units.length === 0 ? null : units.reduce((sum, u) => sum + u, 0) / units.length;
}

function fromUnitInterval(scale: RatingScale, unit: number): RatingValue {
  if (scale.kind === "labels") return scale.labels[Math.round(unit * (scale.labels.length - 1))] as string;
  return scale.min + unit * (scale.max - scale.min);
}
