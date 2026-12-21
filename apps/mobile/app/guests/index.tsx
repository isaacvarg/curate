import { useQuery } from "@tanstack/react-query";
import { Link } from "expo-router";
import { CardList, EmptyText, ErrorText, Hint, ListRow, Loading, Section } from "@/components/ui";
import { orpc } from "@/lib/api";
import { isUnavailableOffline } from "@/lib/query-cache";

// The User's Guests, by name. Each opens to rename, merge or delete it.
export default function Guests() {
  const guests = useQuery(orpc.guest.list.queryOptions());

  return (
    <CardList
      data={guests.data}
      keyExtractor={(guest) => guest.id}
      header={
        <Section>
          <Hint>Only you see your Guests. Add them as Participants when you log a Session.</Hint>
          <ErrorText>{guests.error ? "Couldn't load your Guests." : null}</ErrorText>
        </Section>
      }
      placeholder={guests.error ? null : <Loading offline={isUnavailableOffline(guests)} />}
      empty={<EmptyText>No Guests yet.</EmptyText>}
      renderRow={(guest, position) => (
        <Link href={{ pathname: "/guests/[id]", params: { id: guest.id } }} asChild>
          <ListRow title={guest.name} {...position} />
        </Link>
      )}
    />
  );
}
