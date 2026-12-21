import { isDefinedError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { SessionEditor } from "@/components/sessions";
import { ErrorText, Loading, Screen } from "@/components/ui";
import { orpc } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { isUnavailableOffline } from "@/lib/query-cache";
import { sessionDraftOf } from "@/lib/session";

// Shows a logged Session with every Participant's values, to edit, or to
// delete after confirming.
export default function EditSession() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const userId = authClient.useSession().data?.user.id ?? "";
  const session = useQuery(orpc.session.get.queryOptions({ input: { id } }));

  if (session.error && !session.data) {
    const notFound = isDefinedError(session.error) && session.error.code === "NOT_FOUND";
    return (
      <Screen>
        <ErrorText>{notFound ? "This Session doesn't exist." : "Couldn't load this Session."}</ErrorText>
      </Screen>
    );
  }

  if (!session.data) {
    return (
      <Screen>
        <Loading offline={isUnavailableOffline(session)} />
      </Screen>
    );
  }

  return (
    <Screen>
      {/* Keyed by revision, so the form starts over from a newer save. */}
      <SessionEditor
        key={session.data.revision}
        id={id}
        itemId={session.data.item.id}
        userId={userId}
        initial={sessionDraftOf(session.data)}
        isNew={false}
      />
    </Screen>
  );
}
