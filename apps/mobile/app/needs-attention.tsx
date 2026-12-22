import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { describeWhen } from "@/components/sessions";
import { useSync, useSyncChanges } from "@/components/sync";
import { Button, Card, EmptyText, ErrorText, Hint, Label, Loading, Screen, Text, TextField } from "@/components/ui";
import { describeChange, describeDiscard } from "@/lib/needs-attention";
import { type Change, discardEffects, existingGuestOf, type ItemCreation, type Sync, waitingOn } from "@/lib/sync";
import { spacing } from "@/theme";

// The changes the server refused for good, each with its reason and the
// changes on hold behind it. Each can be fixed and sent again, or discarded
// after confirming. Nothing refused is dropped without the user.
export default function NeedsAttention() {
  const sync = useSync();
  const changes = useSyncChanges();
  const refused = changes.filter((c) => c.status === "needs-attention");

  if (!sync) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }
  if (refused.length === 0) {
    return (
      <Screen>
        <EmptyText>Nothing needs attention.</EmptyText>
      </Screen>
    );
  }
  return (
    <Screen>
      <Hint>The server refused these changes. Fix one and try again, or discard it.</Hint>
      {refused.map((change) => (
        <RefusedChange key={change.id} sync={sync} change={change} changes={changes} />
      ))}
    </Screen>
  );
}

// One refused change: what it is, why the server refused it, what waits on
// it, and what can be done.
function RefusedChange({ sync, change, changes }: { sync: Sync; change: Change; changes: readonly Change[] }) {
  const router = useRouter();
  const [discarding, setDiscarding] = useState(false);
  const { title, subtitle, session } = describeChange(change);
  const waiting = waitingOn(changes, change.id);

  return (
    <View accessibilityLiveRegion="polite">
      <Card>
        <Text variant="heading" accessibilityRole="header">
          {title}
        </Text>
        {subtitle ? <Hint>{subtitle}</Hint> : null}
        {session ? <Hint>{describeWhen(session)}</Hint> : null}
        <ErrorText>{change.reason ?? null}</ErrorText>
        {waiting.length > 0 ? (
          <View>
            <Label>Waiting on this</Label>
            {waiting.map((w) => (
              <Hint key={w.id}>{describeChange(w).title}</Hint>
            ))}
          </View>
        ) : null}
        {discarding ? (
          <ConfirmDiscard
            change={change}
            changes={changes}
            onCancel={() => setDiscarding(false)}
            onConfirm={() => void sync.discard(change.id)}
          />
        ) : (
          <View style={{ gap: spacing.sm }}>
            {change.mutation.kind === "guest.upsert" || change.mutation.kind === "item.create" ? (
              <Rename sync={sync} change={change} />
            ) : null}
            {existingGuestOf(change) ? (
              <Button
                variant="secondary"
                title="Use the Guest you already have"
                onPress={() => void sync.switchToExistingGuest(change.id)}
              />
            ) : null}
            {change.mutation.kind === "session.save" ? (
              <Button
                variant="secondary"
                title="Edit Session"
                onPress={() => router.push({ pathname: "/sessions/[id]", params: { id: change.mutation.recordId } })}
              />
            ) : null}
            <Button variant="secondary" title="Try again" onPress={() => void sync.retry(change.id)} />
            <Button variant="text" title="Discard…" onPress={() => setDiscarding(true)} style={{ alignSelf: "center" }} />
          </View>
        )}
      </Card>
    </View>
  );
}

// A new Guest's or Item's name, to send again under another one.
function Rename({ sync, change }: { sync: Sync; change: Change }) {
  const input = change.mutation.input as ItemCreation | { guest: { name: string } };
  const name = "guest" in input ? input.guest.name : input.create.name;
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const result = await sync.retry(change.id, { name: draft });
    setError(result.success ? null : result.message);
  }

  return (
    <View style={{ gap: spacing.sm }}>
      <TextField label="Name" value={draft} onChangeText={setDraft} autoCapitalize="words" />
      <ErrorText>{error}</ErrorText>
      <Button title="Save name and try again" onPress={() => void save()} disabled={draft.trim() === name} />
    </View>
  );
}

// What discarding takes with it, or changes, before the user confirms.
function ConfirmDiscard({
  change,
  changes,
  onCancel,
  onConfirm,
}: {
  change: Change;
  changes: readonly Change[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <View style={{ gap: spacing.sm }}>
      <Text variant="body">{describeDiscard(change, discardEffects(changes, change.id))}</Text>
      <Button title="Discard" onPress={onConfirm} />
      <Button variant="text" title="Cancel" onPress={onCancel} style={{ alignSelf: "center" }} />
    </View>
  );
}
