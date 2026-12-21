import { uuid } from "expo";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { SessionEditor } from "@/components/sessions";
import { Screen } from "@/components/ui";
import { authClient } from "@/lib/auth-client";
import { newSessionDraft } from "@/lib/session";

// Logs a Session for an Item, starting today and now, with the signed-in User
// taking part. Its ids are made here, once, so saving twice (a retry) saves
// the same Session.
export default function NewSession() {
  const { itemId } = useLocalSearchParams<{ itemId: string }>();
  // The root layout only shows signed-in screens once the session is known.
  const userId = authClient.useSession().data?.user.id ?? "";
  const [id] = useState(() => uuid.v4());
  const [initial] = useState(() => newSessionDraft(new Date(), { participantId: uuid.v4(), userId }));

  return (
    <Screen>
      <SessionEditor id={id} itemId={itemId} userId={userId} initial={initial} isNew />
    </Screen>
  );
}
