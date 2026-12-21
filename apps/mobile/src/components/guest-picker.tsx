import { isDefinedError } from "@orpc/client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { uuid } from "expo";
import { useState } from "react";
import { View } from "react-native";
import { Button, ErrorText, Hint, ListRow, TextField } from "@/components/ui";
import { orpc, queryClient } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { matchingGuests, newGuestName, withGuest } from "@/lib/guest";
import { spacing } from "@/theme";

// How many matching Guests show at once; typing narrows the rest down.
const shownMatches = 6;

// The Participant picker's Guest half: search the User's reusable Guest list
// and add one, or create a Guest from what's typed and add them. `taking` are
// the Guests already in the Session, who aren't offered again.
export function GuestPicker({ taking, onAdd }: { taking: ReadonlySet<string>; onAdd: (guestId: string) => void }) {
  const [query, setQuery] = useState("");
  const guests = useQuery(orpc.guest.list.queryOptions());
  const list = guests.data ?? [];
  const matches = matchingGuests(list, query, taking);
  // Until the list loads, a typed name may already be a Guest: the server
  // says so (GUEST_NAME_TAKEN), and that Guest is added instead.
  const newName = newGuestName(list, query);

  const add = (guestId: string) => {
    onAdd(guestId);
    setQuery("");
  };

  const create = useMutation(
    orpc.guest.upsert.mutationOptions({
      onSuccess: (guest) => {
        queryClient.setQueryData(orpc.guest.list.queryKey(), (current) => withGuest(current, guest));
        add(guest.id);
      },
      onError: async (error) => {
        if (!isDefinedError(error) || error.code !== "GUEST_NAME_TAKEN") return;
        create.reset();
        if (!taking.has(error.data.guestId)) add(error.data.guestId);
        await queryClient.invalidateQueries({ queryKey: orpc.guest.list.key() });
      },
    }),
  );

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
          create.reset();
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
          title={create.isPending ? "Adding…" : `Add “${newName}” as a new Guest`}
          disabled={create.isPending}
          onPress={() => create.mutate({ id: uuid.v4(), name: newName })}
        />
      ) : null}
      <ErrorText>{create.error ? errorMessage(create.error, { fallback: "Couldn't add the Guest." }) : null}</ErrorText>
      {guests.error && !guests.data ? <ErrorText>Couldn't load your Guests.</ErrorText> : null}
    </View>
  );
}
