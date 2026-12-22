import { useQuery } from "@tanstack/react-query";
import { uuid } from "expo";
import { useState } from "react";
import { View } from "react-native";
import { syncBadge, useSync, useSyncChanges } from "@/components/sync";
import { Button, ErrorText, Hint, ListRow, TextField } from "@/components/ui";
import { orpc } from "@/lib/api";
import { matchingGuests, newGuestName } from "@/lib/guest";
import { isUnavailableOffline } from "@/lib/query-cache";
import { guestsShown } from "@/lib/sync";
import { spacing } from "@/theme";

// How many matching Guests show at once; typing narrows the rest down.
const shownMatches = 6;

// The Participant picker's Guest half: search the User's reusable Guest list
// and add one, or create a Guest from what's typed and add them. `taking` are
// the Guests already in the Session, who aren't offered again. A new Guest is
// queued with an id made here, so it's added at once, with or without a
// connection; the Session waits behind it to sync.
export function GuestPicker({ taking, onAdd }: { taking: ReadonlySet<string>; onAdd: (guestId: string) => void }) {
  const sync = useSync();
  const changes = useSyncChanges();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const guests = useQuery(orpc.guest.list.queryOptions());
  const list = guestsShown(guests.data ?? [], changes);
  const matches = matchingGuests(list, query, taking);
  // Until the list loads, a typed name may already be a Guest. The server
  // then refuses the new one (its name is taken), and the Session waits on
  // it as needing attention.
  const newName = newGuestName(list, query);

  const add = (guestId: string) => {
    onAdd(guestId);
    setQuery("");
  };

  async function create(name: string) {
    if (!sync) return;
    const guest = { id: uuid.v4(), name };
    const result = await sync.upsertGuest(guest);
    if (result.success) add(guest.id);
    setError(result.success ? null : result.message);
  }

  return (
    <View style={{ gap: spacing.sm }}>
      <TextField
        label="Add a Guest"
        placeholder="Search your Guests or type a new name"
        autoCapitalize="words"
        autoCorrect={false}
        value={query}
        onChangeText={(text) => {
          setQuery(text);
          setError(null);
        }}
      />
      {matches.length > 0 ? (
        <View>
          {matches.slice(0, shownMatches).map((guest, index, shown) => (
            <ListRow
              key={guest.id}
              accessibilityRole="button"
              accessibilityLabel={`Add ${guest.name}`}
              title={guest.name}
              badge={syncBadge(guest.sync)}
              first={index === 0}
              last={index === shown.length - 1}
              onPress={() => add(guest.id)}
            />
          ))}
        </View>
      ) : null}
      {matches.length > shownMatches ? <Hint>Type to find the rest of your Guests.</Hint> : null}
      {newName !== null ? (
        <Button
          variant="secondary"
          title={`Add “${newName}” as a new Guest`}
          disabled={!sync}
          onPress={() => void create(newName)}
        />
      ) : null}
      <ErrorText>{error}</ErrorText>
      {guests.error && !guests.data ? <ErrorText>Couldn't load your Guests.</ErrorText> : null}
      {!guests.data && isUnavailableOffline(guests) ? (
        <Hint>Your Guests aren't on this phone yet. New ones can still be added.</Hint>
      ) : null}
    </View>
  );
}
