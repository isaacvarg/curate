import { isDefinedError } from "@orpc/client";
import type { Guest } from "@repo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { ConfirmDelete, RenameField } from "@/components/manage";
import { useSyncChanges } from "@/components/sync";
import { Button, Card, ErrorText, Hint, ListRow, Loading, Screen, Section, Text, TextField } from "@/components/ui";
import { orpc, queryClient } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { describeGuestDelete, describeGuestMerge, matchingGuests } from "@/lib/guest";
import { isUnavailableOffline } from "@/lib/query-cache";
import { guestsShown } from "@/lib/sync";
import { spacing } from "@/theme";

// How many Guests to merge into show at once; typing narrows the rest down.
const shownMatches = 6;

// Everything that shows a Guest's name or who took part in a Session.
async function refreshGuests() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: orpc.guest.key() }),
    queryClient.invalidateQueries({ queryKey: orpc.session.key() }),
  ]);
}

// Rename a Guest, merge them into another, or delete them if they're in no
// Session.
export default function EditGuest() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const guests = useQuery(orpc.guest.list.queryOptions());
  const guest = guests.data?.find((g) => g.id === id);
  // A Guest added on the phone can be changed once the server has them.
  const waiting = guestsShown([], useSyncChanges()).find((g) => g.id === id);

  if (waiting && !guest) {
    return (
      <Screen>
        <Stack.Screen options={{ title: waiting.name }} />
        <Hint>
          {waiting.sync === "needs-attention"
            ? "The server refused this new Guest. Fix it in Needs attention."
            : "This Guest hasn't synced yet. You can rename, merge or delete them once they have."}
        </Hint>
      </Screen>
    );
  }

  if (guests.error && !guests.data) {
    return (
      <Screen>
        <ErrorText>Couldn't load your Guests.</ErrorText>
      </Screen>
    );
  }
  if (!guests.data) {
    return (
      <Screen>
        <Loading offline={isUnavailableOffline(guests)} />
      </Screen>
    );
  }
  if (!guest) {
    return (
      <Screen>
        <ErrorText>This Guest doesn't exist.</ErrorText>
      </Screen>
    );
  }
  return <GuestSettings guest={guest} others={guests.data.filter((g) => g.id !== guest.id)} />;
}

function GuestSettings({ guest, others }: { guest: Guest; others: Guest[] }) {
  const rename = useMutation(orpc.guest.rename.mutationOptions({ onSuccess: refreshGuests }));

  return (
    <Screen>
      <Stack.Screen options={{ title: guest.name }} />
      <RenameField
        key={guest.name}
        name={guest.name}
        saving={rename.isPending}
        error={
          rename.error
            ? errorMessage(rename.error, { fallback: "Couldn't rename them.", badRequest: "Give them a name." })
            : null
        }
        onSave={(name) => rename.mutate({ id: guest.id, name })}
      />
      <MergeGuest guest={guest} others={others} />
      <DeleteGuest guest={guest} />
    </Screen>
  );
}

// Pick another Guest, read what merging does, then confirm. If both are in
// the same Sessions, the server says how many and the user confirms again to
// keep the target's values there.
function MergeGuest({ guest, others }: { guest: Guest; others: Guest[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<Guest | null>(null);
  const merge = useMutation(
    orpc.guest.merge.mutationOptions({
      onSuccess: async (merged) => {
        router.replace({ pathname: "/guests/[id]", params: { id: merged.id } });
        await refreshGuests();
      },
    }),
  );
  const shared =
    merge.error && isDefinedError(merge.error) && merge.error.code === "GUESTS_SHARE_SESSIONS"
      ? merge.error.data.sessionIds.length
      : null;

  if (target) {
    const cancel = () => {
      setTarget(null);
      merge.reset();
    };
    return (
      <View accessibilityLiveRegion="polite">
        <Card>
          <Text variant="heading" accessibilityRole="header">
            Merge {guest.name} into {target.name}?
          </Text>
          <Text variant="body">{describeGuestMerge(guest.name, target.name, shared)}</Text>
          <ErrorText>
            {merge.error && shared === null ? errorMessage(merge.error, { fallback: "Couldn't merge them." }) : null}
          </ErrorText>
          <View style={{ gap: spacing.sm }}>
            <Button
              title={merge.isPending ? "Merging…" : shared === null ? "Merge" : `Keep ${target.name}'s values and merge`}
              disabled={merge.isPending}
              onPress={() => merge.mutate({ sourceId: guest.id, targetId: target.id, keepTargetValues: shared !== null })}
            />
            <Button
              variant="text"
              title="Cancel"
              onPress={cancel}
              disabled={merge.isPending}
              style={{ alignSelf: "center" }}
            />
          </View>
        </Card>
      </View>
    );
  }

  const matches = matchingGuests(others, query, new Set());
  return (
    <Section title="Merge">
      <Hint>Same person twice? Merge {guest.name} into the other Guest so their Sessions become one history.</Hint>
      {others.length === 0 ? (
        <Hint>You have no other Guests to merge into.</Hint>
      ) : (
        <>
          <TextField
            label="Merge into"
            placeholder="Search your Guests"
            autoCapitalize="words"
            autoCorrect={false}
            value={query}
            onChangeText={setQuery}
          />
          <View>
            {matches.slice(0, shownMatches).map((other, index, shown) => (
              <ListRow
                key={other.id}
                accessibilityRole="button"
                accessibilityLabel={`Merge into ${other.name}`}
                title={other.name}
                first={index === 0}
                last={index === shown.length - 1}
                onPress={() => setTarget(other)}
              />
            ))}
          </View>
          {matches.length > shownMatches ? <Hint>Type to find the rest of your Guests.</Hint> : null}
        </>
      )}
    </Section>
  );
}

function DeleteGuest({ guest }: { guest: Guest }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation(
    orpc.guest.delete.mutationOptions({
      onSuccess: async () => {
        router.dismissTo("/guests");
        await refreshGuests();
      },
    }),
  );
  const inUse =
    remove.error && isDefinedError(remove.error) && remove.error.code === "GUEST_IN_USE"
      ? remove.error.data.sessionCount
      : null;

  return (
    <ConfirmDelete
      title={`Delete ${guest.name}`}
      open={confirming}
      onOpen={() => setConfirming(true)}
      onCancel={() => {
        setConfirming(false);
        remove.reset();
      }}
      description={describeGuestDelete(guest.name, inUse)}
      deleting={remove.isPending}
      blocked={inUse !== null}
      error={remove.error && inUse === null ? errorMessage(remove.error, { fallback: "Couldn't delete them." }) : null}
      onConfirm={() => remove.mutate({ id: guest.id })}
    />
  );
}
