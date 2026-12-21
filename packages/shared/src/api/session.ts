import { z } from "zod";

// A calendar day in the logger's own time zone, as "YYYY-MM-DD". Sessions
// keep the day the phone showed, never an instant, so they don't move between
// days when read in another time zone.
export const sessionDateSchema = z.iso.date();

// A time of day as "HH:MM", in the same local terms as the date.
export const sessionTimeSchema = z.iso.time({ precision: -1 });

const sessionNotesSchema = z.string().trim().max(10_000);

// The whole Session, saved as one unit (spec #5, developer story 56): each save
// replaces every part of the previous one, so a save sent twice leaves the
// same Session as sent once. `id` is generated on the phone.
export const sessionSaveInputSchema = z.object({
  id: z.uuid(),
  itemId: z.string(),
  occurredOn: sessionDateSchema,
  // Null when only the day is known, such as a backfilled game night.
  occurredAt: sessionTimeSchema.nullable(),
  // Empty for none.
  notes: sessionNotesSchema,
  // Direct child Items used alongside the Item, such as an expansion. Checked
  // with `validateSession`.
  usedItemIds: z.array(z.string()),
});

export type SessionSaveInput = z.infer<typeof sessionSaveInputSchema>;

export const sessionIdInputSchema = z.object({ id: z.string() });

export const sessionListForItemInputSchema = z.object({ itemId: z.string() });

const itemRefSchema = z.object({ id: z.string(), name: z.string() });

export const sessionSchema = z.object({
  id: z.string(),
  // The Item the Session is of. Listing a child Item's Sessions includes ones
  // where it was only used, whose `item` is its parent.
  item: itemRefSchema,
  occurredOn: sessionDateSchema,
  occurredAt: sessionTimeSchema.nullable(),
  notes: z.string(),
  // In the Item's child order.
  usedItems: z.array(itemRefSchema),
  // Goes up by one with each save that changes something.
  revision: z.number().int(),
});

export type Session = z.infer<typeof sessionSchema>;

// How often an Item has been experienced: its Sessions plus the Sessions of
// its parent where it was used. `lastSessionOn` is null with none.
export const sessionStatsSchema = z.object({
  sessionCount: z.number().int(),
  lastSessionOn: sessionDateSchema.nullable(),
});

export type SessionStats = z.infer<typeof sessionStatsSchema>;
