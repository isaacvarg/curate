import { ORPCError } from "@orpc/client";
import { describe, expect, it } from "vitest";
import { errorMessage, rejectionKind } from "./errors";

describe("errorMessage", () => {
  it("shows a typed error's own message", () => {
    const error = new ORPCError("NOT_FOUND", { message: "Item not found.", defined: true });

    expect(errorMessage(error, { fallback: "Couldn't delete it." })).toBe("Item not found.");
  });

  it("explains a rejected name when the call takes one", () => {
    const error = new ORPCError("BAD_REQUEST");

    expect(errorMessage(error, { fallback: "Couldn't rename it.", badRequest: "Give it a name." })).toBe(
      "Give it a name.",
    );
  });

  it("doesn't blame a name for a rejected call that takes none", () => {
    const error = new ORPCError("BAD_REQUEST");

    expect(errorMessage(error, { fallback: "Couldn't delete it." })).toBe("Couldn't delete it. Try again.");
  });

  it("falls back for other server errors", () => {
    expect(errorMessage(new ORPCError("INTERNAL_SERVER_ERROR"), { fallback: "Couldn't add it." })).toBe(
      "Couldn't add it. Try again.",
    );
  });

  it("blames the connection when the request never got an answer", () => {
    expect(errorMessage(new TypeError("Network request failed"), { fallback: "Couldn't add it." })).toBe(
      "Couldn't reach the server. Try again.",
    );
  });

  it("doesn't blame the connection for a failure on the phone", () => {
    expect(errorMessage(new Error("Something else went wrong"), { fallback: "Couldn't add it." })).toBe(
      "Couldn't add it. Try again.",
    );
  });
});

// The outbox uses this to decide between retrying a queued change and moving
// it to "needs attention". The full rules are tested against the API.
describe("rejectionKind", () => {
  it("treats a refusal the contract defines as permanent", () => {
    const error = new ORPCError("NOT_FOUND", { message: "Item not found.", defined: true });

    expect(rejectionKind(error)).toBe("permanent");
  });

  it("treats a failed connection as transient", () => {
    expect(rejectionKind(new TypeError("Network request failed"))).toBe("transient");
  });

  it("treats a failure on the phone as permanent", () => {
    expect(rejectionKind(new Error("Something else went wrong"))).toBe("permanent");
  });
});
