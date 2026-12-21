import { z } from "zod";
import { fieldFormSchema, fieldNameSchema, fieldSchema, numberConfigSchema } from "../field";
import { ratingScaleSchema } from "../rating-scale";

// An option as the caller sends it: a new one has no id yet and the server
// mints one; an existing one keeps its id, which is what values refer to, so
// renaming it changes only the label.
const optionInputSchema = z.object({
  id: z.string().min(1).optional(),
  label: z
    .string()
    .trim()
    .min(1, { message: "Options can't be blank." })
    .max(100, { message: "Options must be at most 100 characters." }),
});

const optionsInputSchema = z
  .array(optionInputSchema)
  .min(1, { message: "Add at least one option." })
  .refine((options) => new Set(options.map((o) => o.label)).size === options.length, {
    message: "Options must be distinct.",
  });

export type ChoiceOptionInput = z.infer<typeof optionInputSchema>;

// An Attribute's type configuration as sent to create or update it. Everything
// except the choice options' ids is checked again against
// `attributeConfigSchema` once the server has filled the ids in.
export const attributeConfigInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text") }),
  numberConfigSchema,
  z.object({ type: z.literal("singleChoice"), options: optionsInputSchema }),
  z.object({ type: z.literal("multipleChoice"), options: optionsInputSchema }),
  z.object({ type: z.literal("yesNo") }),
  z.object({ type: z.literal("date") }),
]);

export type AttributeConfigInput = z.infer<typeof attributeConfigInputSchema>;

// An Observation's configuration as sent, with option ids filled in by the
// server as for Attributes; checked again against `observationConfigSchema`.
export const observationConfigInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text") }),
  z.object({ type: z.literal("singleChoice"), options: optionsInputSchema }),
  z.object({ type: z.literal("multipleChoice"), options: optionsInputSchema }),
  z.object({ type: z.literal("scale"), scale: ratingScaleSchema }),
]);

export type ObservationConfigInput = z.infer<typeof observationConfigInputSchema>;

// An Attribute is created with its type configuration and no form; a Rating
// field with its Rating Scale, on the overall form unless `form` says session;
// an Observation, named by `kind`, with its configuration, on the session
// form only.
export const fieldCreateInputSchema = z.union([
  z.object({
    levelId: z.string(),
    name: fieldNameSchema,
    kind: z.literal("observation"),
    form: z.literal("session", { message: "Observations are only on the session form." }).optional(),
    config: observationConfigInputSchema,
  }),
  z.object({
    levelId: z.string(),
    name: fieldNameSchema,
    kind: z.literal("attribute").optional(),
    form: z.never({ message: "Attributes have no form." }).optional(),
    config: attributeConfigInputSchema,
  }),
  z.object({
    levelId: z.string(),
    name: fieldNameSchema,
    kind: z.literal("rating").optional(),
    form: fieldFormSchema.optional(),
    scale: ratingScaleSchema,
  }),
]);

export type FieldCreateInput = z.infer<typeof fieldCreateInputSchema>;

export const fieldRenameInputSchema = z.object({ id: z.string(), name: fieldNameSchema });

export const fieldReorderInputSchema = z.object({
  levelId: z.string(),
  // Every Field at the Level, each exactly once, in the new order.
  ids: z.array(z.string()),
});

// An Attribute's type configuration, or an Observation's; the Field's kind
// decides which it must be.
export const fieldUpdateConfigInputSchema = z.object({
  id: z.string(),
  config: z.union([attributeConfigInputSchema, observationConfigInputSchema]),
});

export const fieldUpdateScaleInputSchema = z.object({ id: z.string(), scale: ratingScaleSchema });

// The condition is checked by the server against the Level's Fields, so a
// bad one comes back as a typed INVALID_CONDITION error rather than a generic
// input error.
export const fieldSetConditionInputSchema = z.object({ id: z.string(), condition: z.unknown() });

export const fieldClearConditionInputSchema = z.object({ id: z.string() });

// A problem found in a condition, as `validateExpression` reports it.
export const invalidConditionDataSchema = z.object({
  issues: z.array(z.looseObject({ path: z.array(z.union([z.string(), z.number()])), reason: z.string() })),
});

// The fields caught in a condition loop, in the order the Level lists them.
export const conditionLoopDataSchema = z.object({
  fieldIds: z.array(z.string()),
  fieldNames: z.array(z.string()),
});

export const fieldListInputSchema = z.object({ levelId: z.string() });

// What deleting a Field, or one of its choice options, would remove. For an
// Attribute `valueCount` is the Items with a value (for an option, the Items
// whose value uses it); for a Rating field it is the Overall Ratings with a
// value, every Collection Member's. `dependentConditions` lists the fields
// whose conditions use what is being deleted ("Plot: only when Genre is
// Fiction"); while there are any, the delete is refused.
export const dependentConditionSchema = z.object({ id: z.string(), description: z.string() });

export const fieldDeletePreviewSchema = z.object({
  valueCount: z.number().int(),
  dependentConditions: z.array(dependentConditionSchema),
});

export type FieldDeletePreview = z.infer<typeof fieldDeletePreviewSchema>;
export type DependentCondition = z.infer<typeof dependentConditionSchema>;

// With `optionId`, only that choice option of an Attribute is removed.
export const fieldDeletePreviewInputSchema = z.object({ id: z.string(), optionId: z.string().optional() });

export const fieldDeleteInputSchema = z.object({
  id: z.string(),
  optionId: z.string().optional(),
  // Set once the caller has seen the delete preview and confirmed it.
  confirmed: z.boolean().optional(),
});

export { fieldSchema };
