import { useQuery } from "@tanstack/react-query";
import { Link } from "expo-router";
import { syncBadge, useSyncChanges } from "@/components/sync";
import { CardList, EmptyText, ErrorText, Hint, ListRow, Loading, Section } from "@/components/ui";
import { orpc } from "@/lib/api";
import { isUnavailableOffline } from "@/lib/query-cache";
import { guestsShown } from "@/lib/sync";

// The User's Guests, by name, including those added on the phone that haven't
// synced yet, with a badge. Each opens to rename, merge or delete it.
export default function Guests() {
  const guests = useQuery(orpc.guest.list.queryOptions());
  const changes = useSyncChanges();
  // Offline with the list never loaded, the phone still has the Guests it made.
  const list = guests.data ?? (isUnavailableOffline(guests) ? [] : undefined);

  return (
    <CardList
      data={list && guestsShown(list, changes)}
      keyExtractor={(guest) => guest.id}
      header={
        <Section>
          <Hint>Only you see your Guests. Add them as Participants when you log a Session.</Hint>
          <ErrorText>{guests.error ? "Couldn't load your Guests." : null}</ErrorText>
          {list && !guests.data ? <Hint>Your other Guests show once you're back online.</Hint> : null}
        </Section>
      }
      placeholder={guests.error ? null : <Loading offline={isUnavailableOffline(guests)} />}
      empty={<EmptyText>No Guests yet.</EmptyText>}
      renderRow={(guest, position) => (
        <Link href={{ pathname: "/guests/[id]", params: { id: guest.id } }} asChild>
          <ListRow title={guest.name} badge={syncBadge(guest.sync)} {...position} />
        </Link>
      )}
    />
  );
}
