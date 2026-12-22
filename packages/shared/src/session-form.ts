import { z } from "zod";
import { type Field, type ObservationField, type RatingField, ratingFieldsOn } from "./field";
import { ratingScaleSchema } from "./rating-scale";
import type { Verdict } from "./verdict";

// A Level's Session form: what each Participant of a Session at that Level is
// asked. "sameAsOverall" (the default) mirrors the Overall Rating's form: the
// Overall Verdict and the overall Rating fields. "own" has a Session Verdict
// and session Rating fields of its own. Observations are asked in both.
// Mirroring the form never mirrors values: Session values are always stored
// per Participant.
export const sessionFormModeSchema = z.enum(["sameAsOverall", "own"]);

export type SessionFormMode = z.infer<typeof sessionFormModeSchema>;

export const sessionFormSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("sameAsOverall") }),
  z.object({ mode: z.literal("own"), verdict: z.object({ name: z.string(), scale: ratingScaleSchema }) }),
]);

export type SessionForm = z.infer<typeof sessionFormSchema>;

// The Verdict each Participant of a Session at the Level is asked: the Session
// Verdict in "own" mode, else the Overall Verdict.
export function sessionVerdictOf(level: { overallVerdict: Verdict; sessionForm: SessionForm }): Verdict {
  return level.sessionForm.mode === "own" ? level.sessionForm.verdict : level.overallVerdict;
}

// What a Session at a Level asks each Participant, before conditions: the
// Verdict and Rating fields its mode gives, and every Observation, each list in
// the Level's Field order. Conditions then hide some of them per Item
// (visibleFields). Phone and server render and validate Participant values
// from this.
export function sessionFormFields(
  level: { overallVerdict: Verdict; sessionForm: SessionForm },
  fields: readonly Field[],
): { verdict: Verdict; ratingFields: RatingField[]; observations: ObservationField[] } {
  const own = level.sessionForm.mode === "own";
  return {
    verdict: sessionVerdictOf(level),
    ratingFields: ratingFieldsOn(fields, own ? "session" : "overall"),
    observations: fields.filter((f): f is ObservationField => f.kind === "observation"),
  };
}
