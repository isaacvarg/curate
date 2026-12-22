// The phone's read cache: what the user has viewed (Collections, Levels,
// fields, Items, Sessions) is kept on the phone, so the logging forms render
// with no connection. The query cache is saved to storage as it changes and
// restored on launch, before any query runs.
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { defaultShouldDehydrateQuery, onlineManager, QueryClient, type QueryObserverResult } from "@tanstack/react-query";
import type { PersistQueryClientOptions } from "@tanstack/react-query-persist-client";
import type { NetworkState } from "expo-network";

// How long something viewed stays available offline after it was last used.
export const CACHE_MAX_AGE = 30 * 24 * 60 * 60 * 1000;

// Key-value storage that outlives the app: expo-sqlite's kv-store on the phone.
export interface CacheStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    // A query dropped from memory is dropped from the saved cache too, so
    // nothing is garbage-collected; the age limit applies when saving. (A
    // finite gcTime this long would also overflow setTimeout and fire at once.)
    defaultOptions: { queries: { gcTime: Infinity } },
  });
}

// How the root layout persists `createQueryClient`'s cache for the signed-in user.
export function cachePersistOptions({
  storage,
  userId,
  throttleTime,
}: {
  storage: CacheStorage;
  userId: string;
  // How often to save at most, in ms. Tests set 0.
  throttleTime?: number;
}): Omit<PersistQueryClientOptions, "queryClient"> {
  return {
    persister: createAsyncStoragePersister({ storage, key: "query-cache", throttleTime }),
    maxAge: CACHE_MAX_AGE,
    // A cache saved for anyone else is thrown away on restore, so a different
    // user signing in on this phone never sees the last one's data.
    buster: userId,
    dehydrateOptions: {
      shouldDehydrateQuery: (query) =>
        defaultShouldDehydrateQuery(query) && Date.now() - query.state.dataUpdatedAt < CACHE_MAX_AGE,
      // Writes made offline wait in the outbox, which has its own storage.
      shouldDehydrateMutation: () => false,
    },
  };
}

// Whether a screen waiting on these queries is stuck because the phone is
// offline and has none of their data: a first load can't happen until it's
// back online, so the screen says so instead of showing a spinner.
export function isUnavailableOffline(...results: readonly Pick<QueryObserverResult, "data" | "fetchStatus">[]): boolean {
  return results.some((result) => result.data === undefined && result.fetchStatus === "paused");
}

// The part of expo-network this needs.
export interface Network {
  getNetworkStateAsync(): Promise<NetworkState>;
  addNetworkStateListener(listener: (state: NetworkState) => void): { remove(): void };
}

// Queries know whether the phone is online, so with no connection they wait
// ("paused") instead of failing, and refetch once it's back. React Native has
// no browser online events, so TanStack Query can't tell by itself.
// Returns a function that stops following.
export function followNetwork(network: Network): () => void {
  // Offline only when known: if reachability isn't known yet, try.
  const isOnline = (state: NetworkState) => state.isConnected !== false && state.isInternetReachable !== false;
  onlineManager.setEventListener((setOnline) => {
    // The first state, unless a change has already come in or this stopped.
    let settled = false;
    void network.getNetworkStateAsync().then((state) => {
      if (!settled) setOnline(isOnline(state));
    });
    const subscription = network.addNetworkStateListener((state) => {
      settled = true;
      setOnline(isOnline(state));
    });
    return () => {
      settled = true;
      subscription.remove();
    };
  });
  return () => onlineManager.setEventListener(() => undefined);
}
