import { isDefinedError, ORPCError } from "@orpc/client";
import { type Level, sameRatingScale, type SessionFormMode, type Verdict } from "@repo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import {
  Button,
  Card,
  ErrorText,
  Hint,
  Label,
  Loading,
  Screen,
  Section,
  SegmentedControl,
  Text,
  TextField,
} from "@/components/ui";
import { ScaleEditor } from "@/components/scale-editor";
import { api, orpc, queryClient } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { isUnavailableOffline } from "@/lib/query-cache";
import {
  describeScale,
  parseScaleDraft,
  type ScaleDraft,
  scaleLockedMessage,
  sessionFormLockedMessage,
  toScaleDraft,
} from "@/lib/verdict-settings";
import { spacing } from "@/theme";

// Level settings for a Collection: rename any Level, add a Level below the
// deepest one, or remove the deepest Level while it has no Items. Only the
// deepest Level can be added or removed (Levels are never inserted
// mid-structure). Each Level's row also configures its Overall Verdict and its
// Session form.
export default function LevelSettings() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const collection = useQuery(orpc.collection.get.queryOptions({ input: { id } }));

  if (collection.error) {
    const notFound = isDefinedError(collection.error) && collection.error.code === "NOT_FOUND";
    return (
      <Screen>
        <ErrorText>{notFound ? "This Collection doesn't exist." : "Couldn't load this Collection."}</ErrorText>
      </Screen>
    );
  }

  if (!collection.data) {
    return (
      <Screen>
        <Loading offline={isUnavailableOffline(collection)} />
      </Screen>
    );
  }

  const { levels } = collection.data;
  const deepest = levels.at(-1);

  return (
    <Screen>
      <Hint>Top Level first. Only the deepest Level can be removed, and only while it has no Items.</Hint>
      {levels.map((level) => (
        // Keyed by name and Verdict too, so the fields reset after a save lands.
        <LevelRow key={levelRowKey(level)} level={level} collectionId={id} />
      ))}
      {deepest && levels.length > 1 ? <RemoveDeepest collectionId={id} level={deepest} /> : null}
      <AppendDeepest collectionId={id} />
    </Screen>
  );
}

function levelRowKey(level: Level): string {
  const { name, scale } = level.overallVerdict;
  return `${level.id}:${level.name}:${name}:${JSON.stringify(scale)}:${JSON.stringify(level.sessionForm)}`;
}

// Refreshes the Collection (and its Levels) everywhere it's shown.
function invalidateCollection() {
  return queryClient.invalidateQueries({ queryKey: orpc.collection.key() });
}

function LevelRow({ level, collectionId }: { level: Level; collectionId: string }) {
  const router = useRouter();
  const [name, setName] = useState(level.name);
  const rename = useMutation(orpc.level.rename.mutationOptions({ onSuccess: invalidateCollection }));
  const changed = name.trim() !== level.name;

  return (
    <Card>
      <Label>{`Level ${level.position + 1}`}</Label>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
        <View style={{ flex: 1 }}>
          <TextField placeholder="Level name" value={name} onChangeText={setName} />
        </View>
        {changed ? (
          <Button
            variant="text"
            title={rename.isPending ? "Saving…" : "Save"}
            accessibilityLabel={`Save name for Level ${level.position + 1}`}
            disabled={rename.isPending}
            onPress={() => rename.mutate({ id: level.id, name })}
          />
        ) : null}
      </View>
      <ErrorText>
        {rename.error ? errorMessage(rename.error, { fallback: "Couldn't rename it.", badRequest: levelNameMissing }) : null}
      </ErrorText>
      <VerdictSettings level={level} verdict="overall" />
      <SessionFormSettings level={level} />
      <Button
        variant="secondary"
        title="Fields"
        accessibilityLabel={`Fields for ${level.name}`}
        onPress={() =>
          router.push({ pathname: "/fields/level/[id]", params: { id: level.id, collectionId } })
        }
      />
    </Card>
  );
}

// One of the Level's Verdicts: the Overall Verdict, or the Session Verdict of
// a Level with its own Session form. Its name is always editable; its scale is
// refused by the server with SCALE_LOCKED once ratings on it exist. Starts
// from the saved Verdict; LevelRow's key resets it after a save.
function VerdictSettings({ level, verdict }: { level: Level; verdict: "overall" | "session" }) {
  const saved: Verdict =
    verdict === "session" && level.sessionForm.mode === "own" ? level.sessionForm.verdict : level.overallVerdict;
  const [name, setName] = useState(saved.name);
  const [draft, setDraft] = useState<ScaleDraft>(() => toScaleDraft(saved.scale));
  const update = useMutation({
    mutationFn: (input: Parameters<typeof api.level.updateVerdict>[0]) =>
      verdict === "overall" ? api.level.updateVerdict(input) : api.level.updateSessionVerdict(input),
    // Items show their Verdict on this scale, so refresh them too.
    onSuccess: () =>
      Promise.all([invalidateCollection(), queryClient.invalidateQueries({ queryKey: orpc.item.key() })]),
  });

  const parsed = parseScaleDraft(draft);
  const nameChanged = name.trim() !== saved.name;
  const scaleChanged = "scale" in parsed && !sameRatingScale(parsed.scale, saved.scale);
  const draftChanged = !sameDraft(draft, toScaleDraft(saved.scale));
  const scaleError = draftChanged && "error" in parsed ? parsed.error : null;
  const canSave = (nameChanged || scaleChanged) && scaleError === null && !update.isPending;

  const save = () =>
    update.mutate({
      id: level.id,
      ...(nameChanged ? { name } : {}),
      ...(scaleChanged && "scale" in parsed ? { scale: parsed.scale } : {}),
    });

  let error: string | null = null;
  if (update.error) {
    // The contract types these errors; the mutation serves both procedures.
    const defined = update.error instanceof ORPCError && update.error.defined ? update.error : null;
    if (defined?.code === "SCALE_LOCKED") {
      error = scaleLockedMessage((defined.data as { ratingCount: number }).ratingCount);
    } else if (defined?.code === "SAME_AS_OVERALL") {
      error = "This Level's Session form is now the same as Overall, so it has no Session Verdict to change.";
    } else {
      error = errorMessage(update.error, {
        fallback: "Couldn't save the Verdict.",
        badRequest: "Give the Verdict a name.",
      });
    }
  }

  return (
    <View style={{ gap: spacing.md, paddingTop: spacing.sm }}>
      <Text variant="ui-strong">
        {verdict === "overall" ? "Verdict" : "Session Verdict"}: {saved.name}, {describeScale(saved.scale)}
      </Text>
      <TextField placeholder="Verdict name, e.g. Score" value={name} onChangeText={setName} />

      <ScaleEditor name={saved.name} draft={draft} onChange={setDraft} />

      <ErrorText>{scaleError ?? error}</ErrorText>
      {nameChanged || scaleChanged ? (
        <Button
          title={update.isPending ? "Saving…" : verdict === "overall" ? "Save Verdict" : "Save Session Verdict"}
          onPress={save}
          disabled={!canSave}
        />
      ) : null}
    </View>
  );
}

const sessionFormModes: { value: SessionFormMode; label: string }[] = [
  { value: "sameAsOverall", label: "Same as Overall" },
  { value: "own", label: "Its own" },
];

// What a Session at this Level asks each Participant: the same Verdict and
// Rating fields as the Overall Rating, or a Session Verdict and session Rating
// fields of its own. Its own Session Verdict starts as a copy of the Overall
// Verdict and is kept if the form goes back to the same as Overall.
function SessionFormSettings({ level }: { level: Level }) {
  const setMode = useMutation({
    mutationFn: (mode: SessionFormMode) => api.level.setSessionFormMode({ id: level.id, mode }),
    onSuccess: invalidateCollection,
  });
  const own = level.sessionForm.mode === "own";

  return (
    <View style={{ gap: spacing.md, paddingTop: spacing.sm }}>
      <Text variant="ui-strong">Session form</Text>
      <SegmentedControl
        label={`Session form for ${level.name}`}
        options={sessionFormModes}
        value={level.sessionForm.mode}
        disabled={setMode.isPending}
        onChange={(mode) => {
          if (mode !== level.sessionForm.mode) setMode.mutate(mode);
        }}
      />
      <Hint>
        {own
          ? "Sessions get their own Verdict and Rating fields. Observations are asked either way."
          : `Sessions ask the ${level.overallVerdict.name} Verdict and the Overall Rating's fields, per Participant. Observations are asked either way.`}
      </Hint>
      <ErrorText>
        {setMode.error instanceof ORPCError && setMode.error.defined && setMode.error.code === "SESSION_FORM_LOCKED"
          ? sessionFormLockedMessage((setMode.error.data as { sessionCount: number }).sessionCount)
          : setMode.error
            ? errorMessage(setMode.error, { fallback: "Couldn't change the Session form." })
            : null}
      </ErrorText>
      {own ? <VerdictSettings level={level} verdict="session" /> : null}
    </View>
  );
}

function sameDraft(a: ScaleDraft, b: ScaleDraft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function AppendDeepest({ collectionId }: { collectionId: string }) {
  const [name, setName] = useState("");
  const append = useMutation(
    orpc.level.appendDeepest.mutationOptions({
      onSuccess: async () => {
        setName("");
        await invalidateCollection();
      },
    }),
  );

  return (
    <Section title="Add a deepest Level">
      <TextField placeholder="Name, e.g. Episode" value={name} onChangeText={setName} />
      <ErrorText>
        {append.error ? errorMessage(append.error, { fallback: "Couldn't add it.", badRequest: levelNameMissing }) : null}
      </ErrorText>
      <Button
        title={append.isPending ? "Adding…" : "Add Level"}
        onPress={() => append.mutate({ collectionId, name })}
        disabled={append.isPending}
      />
    </Section>
  );
}

function RemoveDeepest({ collectionId, level }: { collectionId: string; level: Level }) {
  const remove = useMutation(orpc.level.removeDeepest.mutationOptions({ onSuccess: invalidateCollection }));

  let error: string | null = null;
  if (remove.error) {
    if (isDefinedError(remove.error) && remove.error.code === "LEVEL_HAS_ITEMS") {
      const count = remove.error.data.itemCount;
      error = `${level.name} still has ${count} ${count === 1 ? "Item" : "Items"}. Delete them before removing this Level.`;
    } else {
      error = errorMessage(remove.error, { fallback: "Couldn't remove it." });
    }
  }

  return (
    <Section>
      <Button
        variant="secondary"
        title={remove.isPending ? "Removing…" : `Remove ${level.name}`}
        disabled={remove.isPending}
        onPress={() => remove.mutate({ collectionId })}
      />
      <ErrorText>{error}</ErrorText>
    </Section>
  );
}

const levelNameMissing = "Give the Level a name.";
