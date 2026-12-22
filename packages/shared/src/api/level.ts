import { z } from "zod";
import { ratingScaleSchema } from "../rating-scale";
import { sessionFormModeSchema } from "../session-form";
import { shortNameSchema } from "./collection";

export const levelRenameInputSchema = z.object({ id: z.string(), name: shortNameSchema });

export const levelAppendDeepestInputSchema = z.object({ collectionId: z.string(), name: shortNameSchema });

export const levelRemoveDeepestInputSchema = z.object({ collectionId: z.string() });

// The Overall Verdict's name and/or scale. Leaving a field out keeps it.
export const levelUpdateVerdictInputSchema = z.object({
  id: z.string(),
  name: shortNameSchema.optional(),
  scale: ratingScaleSchema.optional(),
});

// Switches a Level's Session form between "sameAsOverall" and "own".
export const levelSetSessionFormModeInputSchema = z.object({ id: z.string(), mode: sessionFormModeSchema });

// The Session Verdict's name and/or scale, for a Level in "own" mode. Leaving
// a field out keeps it.
export const levelUpdateSessionVerdictInputSchema = levelUpdateVerdictInputSchema;
