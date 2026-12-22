import { useLocalSearchParams } from "expo-router";
import { FieldEditor } from "@/components/field-editor";
import { ObservationEditor } from "@/components/observation-editor";
import { RatingFieldEditor } from "@/components/rating-field-editor";
import { Screen } from "@/components/ui";

// Adds a Field to the Level named in the route: an Attribute by default, a
// Rating field when `kind` is "rating" (on the Session form when `form` is
// "session"), or an Observation when `kind` is "observation".
export default function NewField() {
  const { levelId, kind, form } = useLocalSearchParams<{ levelId: string; kind?: string; form?: string }>();
  let editor;
  if (kind === "rating") {
    editor = <RatingFieldEditor levelId={levelId} form={form === "session" ? "session" : "overall"} />;
  } else if (kind === "observation") {
    editor = <ObservationEditor levelId={levelId} />;
  } else {
    editor = <FieldEditor levelId={levelId} />;
  }
  return <Screen>{editor}</Screen>;
}
