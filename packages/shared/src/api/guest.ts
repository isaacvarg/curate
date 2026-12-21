import { z } from "zod";
import { clientIdSchema } from "./offline";

// A Guest is a named Participant who isn't a User, kept in its owner's
// reusable list and seen only by them (spec #5).

export const guestNameSchema = z.string().trim().min(1).max(100);

// Creates the caller's Guest with this phone-generated id, or renames it to
// `name` when it's already theirs. Sending the same upsert again changes
// nothing, so a replay from the outbox is safe.
export const guestUpsertInputSchema = z.object({
  id: clientIdSchema,
  name: guestNameSchema,
});

export type GuestUpsertInput = z.infer<typeof guestUpsertInputSchema>;

export const guestSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export type Guest = z.infer<typeof guestSchema>;

// What decides whether two Guest names are the same name: they match once
// trimmed and lower-cased. An owner's Guests never share one, so "sam" and
// "Sam" can't both be in the list. The phone checks with it before it creates
// a Guest offline; the server stores it to enforce it.
export function guestNameKey(name: string): string {
  return name.trim().toLowerCase();
}
