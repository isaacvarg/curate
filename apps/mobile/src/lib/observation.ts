import {
  defaultVerdict,
  type ObservationConfig,
  type ObservationConfigInput,
  observationConfigInputSchema,
} from "@repo/shared";
import type { OptionDraft } from "./attribute";
import { plural } from "./plural";
import { describeScale, parseScaleDraft, type ScaleDraft, toScaleDraft } from "./verdict-settings";

// The four Observation types, in the order they're offered.
export const observationTypes: { value: ObservationConfig["type"]; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "singleChoice", label: "Single choice" },
  { value: "multipleChoice", label: "Multiple choice" },
  { value: "scale", label: "Scale" },
];

// A one-line summary of an Observation's type for lists.
export function describeObservation(config: ObservationConfig): string {
  switch (config.type) {
    case "text":
      return "Text";
    case "singleChoice":
      return `Single choice: ${config.options.map((o) => o.label).join(", ")}`;
    case "multipleChoice":
      return `Multiple choice: ${config.options.map((o) => o.label).join(", ")}`;
    case "scale":
      return `Scale ${describeScale(config.scale)}`;
  }
}

// An Observation's configuration as typed into its editor, before it's
// checked. Each type's settings are kept while another type is chosen, so
// switching back loses nothing. Options keep their ids, as for Attributes.
export type ObservationDraft = {
  type: ObservationConfig["type"];
  options: OptionDraft[];
  scale: ScaleDraft;
};

export function toObservationDraft(config?: ObservationConfig): ObservationDraft {
  return {
    type: config?.type ?? "text",
    options:
      config?.type === "singleChoice" || config?.type === "multipleChoice"
        ? config.options.map((o) => ({ id: o.id, label: o.label }))
        : [],
    scale: toScaleDraft(config?.type === "scale" ? config.scale : defaultVerdict.scale),
  };
}

// The configuration a draft describes, checked with the shared rules the
// server applies, or the first reason it isn't valid.
export function parseObservationDraft(draft: ObservationDraft): { config: ObservationConfigInput } | { error: string } {
  let candidate: unknown;
  if (draft.type === "scale") {
    const parsed = parseScaleDraft(draft.scale);
    if ("error" in parsed) return parsed;
    candidate = { type: "scale", scale: parsed.scale };
  } else if (draft.type === "singleChoice" || draft.type === "multipleChoice") {
    const options = draft.options
      .filter((o) => o.label.trim() !== "")
      .map((o) => (o.id === undefined ? { label: o.label } : { id: o.id, label: o.label }));
    candidate = { type: draft.type, options };
  } else {
    candidate = { type: draft.type };
  }
  const parsed = observationConfigInputSchema.safeParse(candidate);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "That isn't a valid Observation." };
  return { config: parsed.data };
}

// Why field.updateConfig refused to change an Observation's type or scale
// (TYPE_LOCKED).
export function observationLockedMessage(valueCount: number): string {
  const pick = plural(valueCount);
  return (
    `${valueCount} Participant ${pick("value is", "values are")} already recorded for this Observation, ` +
    `so its type and scale are locked: changing them would change what ${pick("that value means", "those values mean")}. ` +
    `You can still rename it and its options.`
  );
}

// Why field.updateConfig refused to drop options values use
// (CONFIG_CONFLICTS_WITH_VALUES).
export function observationConflictMessage(conflictCount: number): string {
  const pick = plural(conflictCount);
  return (
    `${conflictCount} Participant ${pick("value uses", "values use")} an option this change would remove. ` +
    `Keep the option, or clear ${pick("that value", "those values")} first.`
  );
}
