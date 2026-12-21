import { useQuery } from "@tanstack/react-query";
import { uuid } from "expo";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { useShownItem } from "@/components/items";
import { SessionEditor } from "@/components/sessions";
import { Loading, Screen } from "@/components/ui";
import { orpc } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { isUnavailableOffline } from "@/lib/query-cache";
import { newSessionDraft, type SessionDraft, startingParticipants } from "@/lib/session";

// Logs a Session for an Item, starting today and now, with the people of the
// User's last Session in its Collection preselected (just the User for the
// first one). Its ids are made here, once, so saving twice (a retry) saves the
// same Session.
export default function NewSession() {
  const { itemId } = useLocalSearchParams<{ itemId: string }>();
  // The root layout only shows signed-in screens once the session is known.
  const userId = authClient.useSession().data?.user.id ?? "";
  const [id] = useState(() => uuid.v4());
  const [logger] = useState(() => ({ participantId: uuid.v4(), userId }));
  const { item: shownItem, query: item } = useShownItem(itemId);
  const collectionId = shownItem?.collectionId;
  const defaults = useQuery({
    ...orpc.session.defaultParticipants.queryOptions({ input: { collectionId: collectionId ?? "" } }),
    enabled: collectionId !== undefined,
  });
  // The usual group is a convenience: when it can't be had (offline and never
  // loaded, or an error), start with the logger alone rather than wait.
  const settled =
    defaults.data !== undefined ||
    defaults.isError ||
    item.isError ||
    isUnavailableOffline(item) ||
    isUnavailableOffline(defaults);
  // Fixed once it's first known, so a refetch never resets what's being edited.
  const [initial, setInitial] = useState<SessionDraft | null>(null);
  if (initial === null && settled) {
    const draft = newSessionDraft(new Date(), logger);
    setInitial({ ...draft, participants: startingParticipants(defaults.data ?? null, logger, () => uuid.v4()) });
  }

  return (
    <Screen>
      {initial ? (
        <SessionEditor id={id} itemId={itemId} userId={userId} initial={initial} isNew />
      ) : (
        <Loading />
      )}
    </Screen>
  );
}
