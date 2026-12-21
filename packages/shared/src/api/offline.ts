import { ORPCError } from "@orpc/contract";
import { z } from "zod";

// What every write the phone can queue offline shares.

// The id of a record created offline is generated on the phone, so the
// server can recognise a replay of the same create and apply it once.
export const clientIdSchema = z.uuid();

// A create or upsert whose id is already used by a different record: another
// User's, or the caller's own somewhere else. Replaying it won't help, so it
// is a permanent rejection. Spread it into a procedure's errors.
export const idConflict = {
  ID_CONFLICT: { status: 409, message: "That id already belongs to something else." },
} as const;

// How a failed call should be treated by whatever queued it:
// - permanent: the server understood the request and refused it (invalid
//   input, a broken rule, not found, forbidden, an id conflict). Sending it
//   again gets the same answer, so it needs the User's attention.
// - transient: the request may never have been judged (no connection, a
//   server or gateway failure, rate limiting, a session that needs signing in
//   again). Sending the same request later can succeed.
export type RejectionKind = "permanent" | "transient";

// Statuses that mean "not now" rather than "no".
const transientStatuses = new Set([401, 408, 429]);

export function rejectionKind(error: unknown): RejectionKind {
  // No oRPC answer at all: the connection failed, the request timed out or
  // was aborted, or a gateway answered with something that isn't one.
  if (!(error instanceof ORPCError)) return "transient";
  if (transientStatuses.has(error.status)) return "transient";
  // An error the contract defines is a deliberate refusal, whatever its HTTP
  // status: oRPC sends custom codes (INVALID_STRUCTURE...) as 500 unless the
  // contract gives them one.
  if (error.defined) return "permanent";
  return error.status >= 500 ? "transient" : "permanent";
}
