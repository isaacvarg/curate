import { ChevronDown, ChevronUp, X } from "lucide-react-native";
import { View } from "react-native";
import { Button, IconButton, TextField } from "@/components/ui";
import type { OptionDraft } from "@/lib/attribute";
import { moveItem } from "@/lib/order";
import { spacing } from "@/theme";

// A choice field's options as a draft: rename, reorder, add and remove rows.
// `onRemoveSaved`, when given, handles removing an option that already has an
// id (an Attribute's goes through the delete preview); otherwise, and for a
// new row, the row is just dropped from the draft.
export function OptionsEditor({
  options,
  onChange,
  onRemoveSaved,
}: {
  options: OptionDraft[];
  onChange: (options: OptionDraft[]) => void;
  onRemoveSaved?: (option: { id: string; label: string }) => void;
}) {
  return (
    <>
      {options.map((option, index) => (
        // Options have no stable key until saved; the index is the row's identity while editing.
        <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
          <View style={{ flex: 1 }}>
            <TextField
              placeholder={`Option ${index + 1}`}
              value={option.label}
              onChangeText={(label) => onChange(options.map((o, i) => (i === index ? { ...o, label } : o)))}
            />
          </View>
          <IconButton
            icon={ChevronUp}
            label={`Move option ${index + 1} up`}
            disabled={index === 0}
            onPress={() => onChange(moveItem(options, index, -1))}
          />
          <IconButton
            icon={ChevronDown}
            label={`Move option ${index + 1} down`}
            disabled={index === options.length - 1}
            onPress={() => onChange(moveItem(options, index, 1))}
          />
          <IconButton
            icon={X}
            label={`Remove option ${index + 1}`}
            onPress={() =>
              onRemoveSaved && option.id !== undefined
                ? onRemoveSaved({ id: option.id, label: option.label })
                : onChange(options.filter((_, i) => i !== index))
            }
          />
        </View>
      ))}
      <Button variant="secondary" title="Add option" onPress={() => onChange([...options, { label: "" }])} />
    </>
  );
}
