import { randomUUID } from "node:crypto";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { RPCHandler } from "@orpc/server/fetch";
import { type Contract, rejectionKind, type User } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { router } from "@/server/router";
import { createTestUser } from "./harness";

const handler = new RPCHandler(router);

// The API as the phone sees it: oRPC's own RPC link and handler, with HTTP in
// between. `network` stands in for what sits between them (the connection, a
// gateway); by default every request reaches the server.
function phoneClient(
  user: User | null,
  network: (request: Request) => Promise<Response> | Response = (request) => toServer(request, user),
) {
  const link = new RPCLink({ url: "http://curate.test/rpc", fetch: async (request) => network(request) });
  return createORPCClient<ContractRouterClient<Contract>>(link);
}

async function toServer(request: Request, user: User | null) {
  const { response } = await handler.handle(request, { prefix: "/rpc", context: { user } });
  return response ?? new Response("Not found", { status: 404 });
}

async function rejectionOf(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    return rejectionKind(error);
  }
  throw new Error("expected the call to be rejected");
}

async function signedIn() {
  const user = await createTestUser();
  const client = phoneClient(user);
  const collection = await client.collection.create({ name: "Beer", levels: ["Brewery", "Beer"] });
  const [brewery, beer] = collection.levels;
  if (!brewery || !beer) throw new Error("expected two Levels");
  return { user, client, collection, levels: { brewery, beer } };
}

describe("rejectionKind: permanent rejections", () => {
  it("classes input that fails validation as permanent", async () => {
    const { client, collection, levels } = await signedIn();

    const kind = await rejectionOf(
      client.item.create({ id: "not-a-uuid", collectionId: collection.id, levelId: levels.brewery.id, name: "Cantillon" }),
    );

    expect(kind).toBe("permanent");
  });

  it("classes a broken domain rule as permanent", async () => {
    const { client, collection, levels } = await signedIn();

    // A Beer with no Brewery: INVALID_STRUCTURE.
    const kind = await rejectionOf(
      client.item.create({ collectionId: collection.id, levelId: levels.beer.id, name: "Gueuze" }),
    );

    expect(kind).toBe("permanent");
  });

  it("classes not found as permanent", async () => {
    const { client } = await signedIn();

    expect(await rejectionOf(client.item.get({ id: randomUUID() }))).toBe("permanent");
  });

  it("classes a create replayed onto another User's id as permanent", async () => {
    const theirs = await signedIn();
    const id = randomUUID();
    await theirs.client.item.create({ id, collectionId: theirs.collection.id, levelId: theirs.levels.brewery.id, name: "Cantillon" });
    const mine = await signedIn();

    const kind = await rejectionOf(
      mine.client.item.create({ id, collectionId: mine.collection.id, levelId: mine.levels.brewery.id, name: "Cantillon" }),
    );

    expect(kind).toBe("permanent");
  });

  it("classes a gateway's forbidden answer as permanent", async () => {
    const client = phoneClient(null, () => new Response("Forbidden", { status: 403 }));

    expect(await rejectionOf(client.collection.list())).toBe("permanent");
  });

  it.each([
    ["a bug on the phone", new TypeError("Cannot read properties of undefined (reading 'id')")],
    ["an unexpected error", new Error("Something else went wrong")],
  ])("classes %s as permanent, so it can't hold up the queue for good", async (_, error) => {
    const client = phoneClient(null, () => {
      throw error;
    });

    expect(await rejectionOf(client.collection.list())).toBe("permanent");
  });
});

describe("rejectionKind: transient rejections", () => {
  it("classes no connection as transient", async () => {
    const client = phoneClient(null, () => {
      throw new TypeError("Network request failed");
    });

    expect(await rejectionOf(client.collection.list())).toBe("transient");
  });

  it.each([
    ["React Native's", new TypeError("Network request failed")],
    ["React Native's timed out", new TypeError("Network request timed out")],
    ["a browser's", new TypeError("Failed to fetch")],
    ["Safari's", new TypeError("Load failed")],
    ["Firefox's", new TypeError("NetworkError when attempting to fetch resource.")],
    ["Node's", new TypeError("fetch failed")],
    ["an aborted request", new DOMException("The operation was aborted.", "AbortError")],
    ["a timed-out request", new DOMException("The operation timed out.", "TimeoutError")],
  ])("classes %s connection failure as transient", async (_, error) => {
    const client = phoneClient(null, () => {
      throw error;
    });

    expect(await rejectionOf(client.collection.list())).toBe("transient");
  });

  it("classes an unexpected server failure as transient", async () => {
    // Signed in as a User whose row is gone: user.me fails with an error the
    // contract doesn't define, as any server bug would.
    const client = phoneClient({ id: randomUUID(), name: "Gone", email: "gone@example.com" });

    expect(await rejectionOf(client.user.me())).toBe("transient");
  });

  it.each([502, 503, 504])("classes a gateway's %i as transient", async (status) => {
    const client = phoneClient(null, () => new Response("<html>upstream unavailable</html>", { status }));

    expect(await rejectionOf(client.collection.list())).toBe("transient");
  });

  it("classes being rate limited as transient", async () => {
    const client = phoneClient(null, () => new Response("Slow down", { status: 429 }));

    expect(await rejectionOf(client.collection.list())).toBe("transient");
  });

  it("classes a signed-out session as transient, so the change waits for the User to sign in again", async () => {
    const client = phoneClient(null);

    expect(await rejectionOf(client.collection.list())).toBe("transient");
  });
});
