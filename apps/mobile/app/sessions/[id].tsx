import { isDefinedError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { SessionEditor } from "@/components/sessions";
import { useSyncChanges } from "@/components/sync";
import { ErrorText, Loading, Screen } from "@/components/ui";
import { orpc } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { isUnavailableOffline } from "@/lib/query-cache";
import { sessionDraftOf } from "@/lib/session";
import { sessionShown } from "@/lib/sync";

// Shows a logged Session with every Participant's values, to edit, or to
// delete after confirming. A change still waiting to sync shows as made: a
// Session logged offline opens before the server has it.
export default function EditSession() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const userId = authClient.useSession().data?.user.id ?? "";
  const changes = useSyncChanges();
  const waiting = changes.some((change) => change.mutation.recordId === id);
  // The server may not have it yet while a change to it waits.
  const session = useQuery({ ...orpc.session.get.queryOptions({ input: { id } }), enabled: !waiting });
  const shown = sessionShown(id, session.data, changes);

  if (shown.deleted) {
    return (
      <Screen>
        <ErrorText>This Session was deleted.</ErrorText>
      </Screen>
    );
  }

  if (session.error && !shown.session) {
    const notFound = isDefinedError(session.error) && session.error.code === "NOT_FOUND";
    return (
      <Screen>
        <ErrorText>{notFound ? "This Session doesn't exist." : "Couldn't load this Session."}</ErrorText>
      </Screen>
    );
  }

  if (!shown.session) {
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
        key={shown.session.revision}
        id={id}
        itemId={shown.session.item.id}
        userId={userId}
        initial={sessionDraftOf(shown.session)}
        isNew={false}
        revision={shown.session.revision}
        loggedAt={shown.session.loggedAt}
      />
    </Screen>
  );
}
