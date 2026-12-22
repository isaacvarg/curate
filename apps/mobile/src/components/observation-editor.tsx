import { ORPCError } from "@orpc/client";
import type { ObservationField } from "@repo/shared";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { FieldCondition } from "@/components/field-condition";
import { FieldDelete } from "@/components/field-delete";
import { OptionsEditor } from "@/components/options-editor";
import { ScaleEditor } from "@/components/scale-editor";
import { Button, ErrorText, Hint, Section, SingleChoice, TextField } from "@/components/ui";
import { api, orpc, queryClient } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import {
  type ObservationDraft,
  observationConflictMessage,
  observationLockedMessage,
  observationTypes,
  parseObservationDraft,
  toObservationDraft,
} from "@/lib/observation";
import { spacing } from "@/theme";

// Adds an Observation to a Level's Session form, or edits one: its name and
// its type (free text, a single or multiple choice, or a bounded scale) with
// that type's options or scale. An Observation records what each Participant
// perceived; it is never averaged as an opinion.
export function ObservationEditor({ levelId, field }: { levelId: string; field?: ObservationField }) {
  const router = useRouter();
  const [name, setName] = useState(field?.name ?? "");
  const [draft, setDraft] = useState<ObservationDraft>(() => toObservationDraft(field?.config));
  const [problem, setProblem] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      const parsed = parseObservationDraft(draft);
      if ("error" in parsed) throw new Problem(parsed.error);
      if (!field) return api.field.create({ levelId, name, kind: "observation", config: parsed.config });
      await api.field.updateConfig({ id: field.id, config: parsed.config });
      if (name.trim() !== field.name) return api.field.rename({ id: field.id, name });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.field.key() });
      router.back();
    },
  });

  const change = (next: ObservationDraft) => {
    setProblem(null);
    setDraft(next);
  };
  const chooseType = (type: ObservationDraft["type"]) => {
    const choice = type === "singleChoice" || type === "multipleChoice";
    // A choice starts with a blank option to type into.
    change({ ...draft, type, options: choice && draft.options.length === 0 ? [{ label: "" }] : draft.options });
  };

  const error = problem ?? saveError(save.error);

  return (
    <>
      <Section>
        <TextField label="Name" placeholder="e.g. Nose" value={name} onChangeText={setName} />
      </Section>
      <Section title="Type">
        <SingleChoice
          label="Type"
          options={observationTypes}
          value={draft.type}
          onChange={chooseType}
          disabled={save.isPending}
        />
        <Hint>Observations record what each Participant noticed, such as tasting notes. They never count as a rating.</Hint>
      </Section>

      {draft.type === "singleChoice" || draft.type === "multipleChoice" ? (
        <Section title="Options">
          <OptionsEditor options={draft.options} onChange={(options) => change({ ...draft, options })} />
          {field ? <Hint>Renaming an option keeps it the same option everywhere it's used.</Hint> : null}
        </Section>
      ) : null}

      {draft.type === "scale" ? (
        <Section title="Scale">
          <ScaleEditor
            name={name.trim() === "" ? "this Observation" : name.trim()}
            draft={draft.scale}
            onChange={(scale) => change({ ...draft, scale })}
          />
        </Section>
      ) : null}

      {field ? <FieldCondition levelId={levelId} field={field} /> : null}

      <View style={{ gap: spacing.md }}>
        <ErrorText>{error}</ErrorText>
        <Button
          title={save.isPending ? "Saving…" : field ? "Save" : "Add Observation"}
          disabled={save.isPending}
          onPress={() => {
            setProblem(null);
            save.mutate();
          }}
        />
      </View>
      {field ? <FieldDelete field={field} /> : null}
    </>
  );
}

// A draft the shared rules reject, caught before anything is sent.
class Problem extends Error {}

function saveError(error: unknown): string | null {
  if (!error) return null;
  if (error instanceof Problem) return error.message;
  if (error instanceof ORPCError && error.defined) {
    // The contract types these errors' data (valueCount, conflictCount).
    if (error.code === "TYPE_LOCKED") return observationLockedMessage((error.data as { valueCount: number }).valueCount);
    if (error.code === "CONFIG_CONFLICTS_WITH_VALUES") {
      return observationConflictMessage((error.data as { conflictCount: number }).conflictCount);
    }
  }
  return errorMessage(error, { fallback: "Couldn't save it.", badRequest: "Check the name and settings." });
}
