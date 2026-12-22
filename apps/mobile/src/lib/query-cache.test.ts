import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { Contract, Field } from "@repo/shared";
import {
  type DataTag,
  onlineManager,
  type QueryClient,
  type QueryKey,
  QueryObserver,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/react-query";
import { persistQueryClient } from "@tanstack/react-query-persist-client";
import type { NetworkState } from "expo-network";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ValueDraft } from "./attribute";
import { CACHE_MAX_AGE, type CacheStorage, cachePersistOptions, createQueryClient, followNetwork, isUnavailableOffline } from "./query-cache";
import { visibleFieldsWithDrafts } from "./visibility";

// A stand-in for the server behind the phone's oRPC client. With the network
// off, every call fails the way fetch does with no connection.
function fakeServer(data: Record<string, (input: any) => unknown>) {
  const state = { online: true, calls: 0 };
  const client: ContractRouterClient<Contract> = createORPCClient({
    async call(path: readonly string[], input: unknown) {
      state.calls++;
      if (!state.online) throw new TypeError("Network request failed");
      const handler = data[path.join(".")];
      if (!handler) throw new Error(`No fixture for ${path.join(".")}`);
      return handler(input);
    },
  });
  return { state, orpc: createTanstackQueryUtils(client) };
}

// Storage that outlives the app, like the phone's disk.
function memoryDisk(): CacheStorage {
  const values = new Map<string, string>();
  return {
    async getItem(key) {
      return values.get(key) ?? null;
    },
    async setItem(key, value) {
      values.set(key, value);
    },
    async removeItem(key) {
      values.delete(key);
    },
  };
}

const item = {
  id: "wingspan",
  name: "Wingspan",
  collectionId: "games",
  levelId: "game",
  breadcrumb: [],
  attributes: { genre: "euro" },
  overallRating: null,
  childCount: 0,
  sessionCount: 1,
  lastSessionOn: "2026-12-19",
};
// "Expansion of" only shows for an Expansion.
const fields: Field[] = [
  {
    id: "genre",
    kind: "attribute",
    name: "Genre",
    position: 0,
    config: { type: "singleChoice", options: [{ id: "euro", label: "Euro" }, { id: "expansion", label: "Expansion" }] },
  },
  {
    id: "base",
    kind: "attribute",
    name: "Expansion of",
    position: 1,
    config: { type: "text" },
    condition: {
      version: 1,
      root: { type: "compare", op: "=", left: { type: "attribute", fieldId: "genre" }, right: { type: "option", optionId: "expansion" } },
    },
  },
];
const collection = {
  id: "games",
  name: "Games",
  levels: [{ id: "game", name: "Game", overallVerdict: { name: "Verdict", scale: { kind: "numeric", min: 1, max: 10, step: 1 } } }],
};
const history = [{ id: "s1", occurredOn: "2026-12-19", occurredAt: null, notes: "", item: { id: "wingspan", name: "Wingspan" }, usedItems: [] }];

const server = () =>
  fakeServer({
    "item.get": ({ id }) => {
      if (id !== item.id) throw new Error("not found");
      return item;
    },
    "collection.get": () => collection,
    "field.list": () => fields,
    "session.listForItem": () => history,
  });

// Apps still running, quit after each test.
const running = new Set<{ quit(): Promise<void> }>();

// Runs the app once: a fresh query client whose cache is persisted to `disk`
// for `userId`, as the app's root layout does.
async function launch(disk: CacheStorage, userId = "me") {
  const queryClient = createQueryClient();
  // QueryClientProvider does this: it follows the online and focus state.
  queryClient.mount();
  const [stop, restored] = persistQueryClient({ queryClient, ...cachePersistOptions({ storage: disk, userId, throttleTime: 0 }) });
  await restored;
  const app = {
    queryClient,
    // Lets the throttled save reach the disk, then kills the app.
    async quit() {
      if (!running.delete(app)) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
      stop();
      queryClient.unmount();
      queryClient.clear();
    },
  };
  running.add(app);
  return app;
}

// A screen showing `options`, mounted the way useQuery mounts: `result()` is what it renders.
function mount<T>(queryClient: QueryClient, options: { queryKey: DataTag<QueryKey, T, unknown> }) {
  const observer = new QueryObserver<T>(queryClient, options as QueryObserverOptions<T>);
  observer.subscribe(() => {});
  return { result: (): QueryObserverResult<T> => observer.getCurrentResult() };
}

// An app left running would keep saving its cache in later tests, timing its
// saves by a clock a later test may set back.
afterEach(async () => {
  await Promise.all([...running].map((app) => app.quit()));
  onlineManager.setOnline(true);
});

describe("the phone's read cache", () => {
  it("shows a previously viewed Item, its Level fields and its Session history after a restart with the network off", async () => {
    const disk = memoryDisk();
    const { orpc, state } = server();

    const first = await launch(disk);
    await first.queryClient.fetchQuery(orpc.item.get.queryOptions({ input: { id: "wingspan" } }));
    await first.queryClient.fetchQuery(orpc.field.list.queryOptions({ input: { levelId: "game" } }));
    await first.queryClient.fetchQuery(orpc.session.listForItem.queryOptions({ input: { itemId: "wingspan" } }));
    await first.quit();

    onlineManager.setOnline(false);
    state.online = false;
    const second = await launch(disk);

    const shown = [
      mount(second.queryClient, orpc.item.get.queryOptions({ input: { id: "wingspan" } })),
      mount(second.queryClient, orpc.field.list.queryOptions({ input: { levelId: "game" } })),
      mount(second.queryClient, orpc.session.listForItem.queryOptions({ input: { itemId: "wingspan" } })),
    ].map((screen) => screen.result());
    expect(shown.map((result) => result.status)).toEqual(["success", "success", "success"]);
    expect(shown.map((result) => result.data)).toEqual([item, fields, history]);
  });

  it("leaves something never viewed waiting as unavailable while offline, then loads it once back online", async () => {
    const { orpc, state } = server();
    onlineManager.setOnline(false);
    state.online = false;
    const app = await launch(memoryDisk());
    const options = orpc.item.get.queryOptions({ input: { id: "wingspan" } });

    const screen = mount(app.queryClient, options);
    expect(isUnavailableOffline(screen.result())).toBe(true);
    expect(screen.result().error).toBeNull();
    expect(state.calls).toBe(0);

    state.online = true;
    onlineManager.setOnline(true);
    await vi.waitFor(() => expect(screen.result().data).toEqual(item));
    expect(isUnavailableOffline(screen.result())).toBe(false);
  });

  it("doesn't show one user's cache to another user signing in on the same phone", async () => {
    const disk = memoryDisk();
    const { orpc, state } = server();
    const options = orpc.item.get.queryOptions({ input: { id: "wingspan" } });

    const mine = await launch(disk, "me");
    await mine.queryClient.fetchQuery(options);
    await mine.quit();

    onlineManager.setOnline(false);
    state.online = false;
    const theirs = await launch(disk, "someone-else");
    expect(mount(theirs.queryClient, options).result().data).toBeUndefined();
  });

  it("shows and hides conditional fields offline from the cached Level fields", async () => {
    const disk = memoryDisk();
    const { orpc, state } = server();
    const itemOptions = orpc.item.get.queryOptions({ input: { id: "wingspan" } });
    const collectionOptions = orpc.collection.get.queryOptions({ input: { id: "games" } });
    const fieldOptions = orpc.field.list.queryOptions({ input: { levelId: "game" } });

    const first = await launch(disk);
    await Promise.all([itemOptions, collectionOptions, fieldOptions].map((options) => first.queryClient.fetchQuery(options as never)));
    await first.quit();

    onlineManager.setOnline(false);
    state.online = false;
    const second = await launch(disk);
    const cachedItem = mount(second.queryClient, itemOptions).result().data;
    const cachedLevel = mount(second.queryClient, collectionOptions).result().data?.levels[0];
    const cachedFields = mount(second.queryClient, fieldOptions).result().data;
    if (!cachedItem || !cachedLevel || !cachedFields) throw new Error("not cached");
    // As the Item screen judges them: by the saved Attributes, then as the Genre is edited.
    const shown = (drafts: Record<string, ValueDraft>) =>
      visibleFieldsWithDrafts(cachedFields, cachedLevel.overallVerdict, cachedItem.attributes, drafts).map((field) => field.name);

    expect(shown({})).toEqual(["Genre"]);
    expect(shown({ genre: "expansion" })).toEqual(["Genre", "Expansion of"]);
    expect(shown({ genre: "euro" })).toEqual(["Genre"]);
  });
});

describe("writes", () => {
  it("keeps no unsent writes of its own, since the outbox holds those", async () => {
    const disk = memoryDisk();
    onlineManager.setOnline(false);
    const app = await launch(disk);
    const write = app.queryClient.getMutationCache().build(app.queryClient, { mutationKey: ["session", "save"], mutationFn: async () => {} });
    void write.execute({ id: "s2" });
    await vi.waitFor(() => expect(write.state.isPaused).toBe(true));
    await app.quit();

    const next = await launch(disk);
    expect(next.queryClient.getMutationCache().getAll()).toEqual([]);
  });
});

describe("the cache's age limit", () => {
  afterEach(() => vi.useRealTimers());

  it("drops what hasn't been refreshed for longer than the limit, keeping the rest", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T12:00:00Z"));
    const disk = memoryDisk();
    const { orpc, state } = server();
    const old = orpc.item.get.queryOptions({ input: { id: "wingspan" } });
    const recent = orpc.field.list.queryOptions({ input: { levelId: "game" } });

    const app = await launch(disk);
    await app.queryClient.fetchQuery(old);
    vi.setSystemTime(new Date(Date.now() + CACHE_MAX_AGE + 60_000));
    await app.queryClient.fetchQuery(recent);
    await app.quit();

    onlineManager.setOnline(false);
    state.online = false;
    const next = await launch(disk);
    expect(mount(next.queryClient, recent).result().data).toEqual(fields);
    expect(isUnavailableOffline(mount(next.queryClient, old).result())).toBe(true);
  });
});

describe("following the phone's network", () => {
  // A stand-in for expo-network.
  function fakeNetwork(initial: NetworkState) {
    let listener: ((state: NetworkState) => void) | undefined;
    return {
      getNetworkStateAsync: async () => initial,
      addNetworkStateListener(next: (state: NetworkState) => void) {
        listener = next;
        return { remove: () => (listener = undefined) };
      },
      change: (state: NetworkState) => listener?.(state),
    };
  }

  it("starts from the current network state and follows its changes", async () => {
    const network = fakeNetwork({ isConnected: false, isInternetReachable: false });
    const stop = followNetwork(network);
    await vi.waitFor(() => expect(onlineManager.isOnline()).toBe(false));

    network.change({ isConnected: true, isInternetReachable: true });
    expect(onlineManager.isOnline()).toBe(true);
    // Connected to a network without the internet, as on a plane's wifi.
    network.change({ isConnected: true, isInternetReachable: false });
    expect(onlineManager.isOnline()).toBe(false);
    // Reachability not known yet: try, rather than wait.
    network.change({ isConnected: true });
    expect(onlineManager.isOnline()).toBe(true);
    stop();
  });
});
