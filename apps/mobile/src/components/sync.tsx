import { onlineManager } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import Storage from "expo-sqlite/kv-store";
import { createContext, type ReactNode, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Button, Hint } from "@/components/ui";
import { api, queryClient } from "@/lib/api";
import type { EntryStatus, OutboxStorage } from "@/lib/outbox";
import { plural } from "@/lib/plural";
import { type Change, openSync, type Sync, syncCounts } from "@/lib/sync";

const SyncContext = createContext<Sync | undefined>(undefined);

// The outbox's own key in the phone's kv-store, one per User, so a change
// queued by one never goes out signed in as another.
function outboxStorage(userId: string): OutboxStorage {
  const key = `outbox:${userId}`;
  return {
    read: () => Storage.getItem(key),
    write: (value) => Storage.setItem(key, value),
  };
}

// Opens the signed-in User's queued changes and sends them whenever the phone
// is online. Until they're loaded (a moment on launch), screens show what the
// server last sent and can't queue anything.
export function SyncProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const [sync, setSync] = useState<Sync>();
  useEffect(() => {
    if (!userId) return;
    let opened: Sync | undefined;
    let stopped = false;
    void openSync({ client: api, storage: outboxStorage(userId), queryClient, network: onlineManager }).then((s) => {
      if (stopped) s.close();
      else {
        opened = s;
        setSync(s);
      }
    });
    return () => {
      stopped = true;
      opened?.close();
      setSync(undefined);
    };
  }, [userId]);
  return <SyncContext.Provider value={sync}>{children}</SyncContext.Provider>;
}

// The signed-in User's sync, once it's open.
export function useSync(): Sync | undefined {
  return useContext(SyncContext);
}

const noChanges: readonly Change[] = [];
const noSubscription = () => () => {};

// The changes not yet acknowledged, in order; the screen updates as they change.
export function useSyncChanges(): readonly Change[] {
  const sync = useSync();
  return useSyncExternalStore(
    sync?.subscribe ?? noSubscription,
    () => sync?.changes() ?? noChanges,
  );
}

// How a row says its change hasn't reached the server yet: waiting to send,
// on hold behind a change the server refused (a new Guest or Item it uses),
// or refused itself.
export function syncBadge(status: EntryStatus | undefined): string | undefined {
  if (status === "needs-attention") return "Needs attention";
  if (status === "held") return "On hold";
  return status ? "Not yet synced" : undefined;
}

// "2 changes not yet synced", when any are waiting, and how many the server
// refused, with the way to the screen that deals with those.
export function SyncStatus() {
  const router = useRouter();
  const { waiting, needsAttention } = syncCounts(useSyncChanges());
  if (waiting === 0 && needsAttention === 0) return null;
  const parts = [];
  if (waiting > 0) parts.push(`${waiting} ${plural(waiting)("change", "changes")} not yet synced`);
  if (needsAttention > 0) parts.push(`${needsAttention} ${plural(needsAttention)("needs", "need")} attention`);
  return (
    <>
      <Hint>{parts.join(" · ")}</Hint>
      {needsAttention > 0 ? (
        <Button
          variant="text"
          title="Review what needs attention"
          onPress={() => router.push("/needs-attention")}
          style={{ alignSelf: "flex-start" }}
        />
      ) : null}
    </>
  );
}
