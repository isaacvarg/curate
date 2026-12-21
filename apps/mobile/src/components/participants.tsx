import type { ObservationField, RatingField, SessionParticipantInput, Verdict } from "@repo/shared";
import { View } from "react-native";
import { RatingControl } from "@/components/rating-control";
import { Button, Card, MultipleChoice, SingleChoice, Text, TextField } from "@/components/ui";
import { setParticipantValue } from "@/lib/session";
import { spacing } from "@/theme";

// What one Participant is asked: the Level's Session form, with only the
// fields that show for this Item.
export type ParticipantForm = { verdict: Verdict; ratingFields: RatingField[]; observations: ObservationField[] };

// One Participant's column of the Session editor: their Verdict, Rating
// fields, Observations and notes. Nothing is required, so a Participant can
// just be noted as present. Changes stay in the draft until the Session is
// saved.
export function ParticipantCard({
  title,
  participant,
  form,
  onChange,
  onRemove,
  removeTitle,
}: {
  title: string;
  participant: SessionParticipantInput;
  form: ParticipantForm;
  onChange: (participant: SessionParticipantInput) => void;
  onRemove: () => void;
  removeTitle: string;
}) {
  const setValue = (fieldId: string, value: SessionParticipantInput["fields"][string] | null) =>
    onChange(setParticipantValue(participant, fieldId, value));

  return (
    <Card>
      <View style={{ gap: spacing.lg }}>
        <Text variant="ui-strong" accessibilityRole="header">
          {title}
        </Text>
        <RatingControl
          name={form.verdict.name}
          scale={form.verdict.scale}
          current={participant.verdict}
          busy={false}
          onChoose={(verdict) => onChange({ ...participant, verdict })}
          onClear={() => onChange({ ...participant, verdict: null })}
        />
        {form.ratingFields.map((field) => (
          <RatingControl
            key={field.id}
            name={field.name}
            scale={field.scale}
            current={ratingValue(participant.fields[field.id])}
            busy={false}
            onChoose={(value) => setValue(field.id, value)}
            onClear={() => setValue(field.id, null)}
          />
        ))}
        {form.observations.map((field) => (
          <ObservationInput
            key={field.id}
            field={field}
            value={participant.fields[field.id]}
            onChange={(value) => setValue(field.id, value)}
          />
        ))}
        <TextField
          label="Notes"
          accessibilityLabel={`${title}: notes`}
          multiline
          value={participant.notes}
          onChangeText={(notes) => onChange({ ...participant, notes })}
        />
        <Button variant="text" title={removeTitle} onPress={onRemove} style={{ alignSelf: "flex-start" }} />
      </View>
    </Card>
  );
}

function ratingValue(value: SessionParticipantInput["fields"][string] | undefined) {
  return typeof value === "number" || typeof value === "string" ? value : null;
}

// One Observation, by its type: free text, one option, several, or a point on
// its scale.
function ObservationInput({
  field,
  value,
  onChange,
}: {
  field: ObservationField;
  value: SessionParticipantInput["fields"][string] | undefined;
  onChange: (value: SessionParticipantInput["fields"][string] | null) => void;
}) {
  const { config } = field;
  switch (config.type) {
    case "scale":
      return (
        <RatingControl
          name={field.name}
          scale={config.scale}
          current={ratingValue(value)}
          busy={false}
          onChoose={onChange}
          onClear={() => onChange(null)}
        />
      );
    case "text":
      return (
        <TextField
          label={field.name}
          multiline
          value={typeof value === "string" ? value : ""}
          onChangeText={onChange}
        />
      );
    case "singleChoice":
      return (
        <View style={{ gap: spacing.md }}>
          <Text variant="ui-strong">{field.name}</Text>
          <SingleChoice
            label={field.name}
            options={config.options.map((option) => ({ value: option.id, label: option.label }))}
            value={typeof value === "string" ? value : null}
            onChange={(picked) => onChange(picked === value ? null : picked)}
          />
        </View>
      );
    case "multipleChoice":
      return (
        <View style={{ gap: spacing.md }}>
          <Text variant="ui-strong">{field.name}</Text>
          <MultipleChoice
            label={field.name}
            options={config.options.map((option) => ({ value: option.id, label: option.label }))}
            values={Array.isArray(value) ? value : []}
            onChange={onChange}
          />
        </View>
      );
  }
}
