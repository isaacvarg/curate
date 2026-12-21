import { uuid } from "expo";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { SessionEditor } from "@/components/sessions";
import { Screen } from "@/components/ui";
import { newSessionDraft } from "@/lib/session";

// Logs a Session for an Item, starting today and now. Its id is made here,
// once, so saving twice (a retry) saves the same Session.
export default function NewSession() {
  const { itemId } = useLocalSearchParams<{ itemId: string }>();
  const [id] = useState(() => uuid.v4());
  const [initial] = useState(() => newSessionDraft(new Date()));

  return (
    <Screen>
      <SessionEditor id={id} itemId={itemId} initial={initial} isNew />
    </Screen>
  );
}
