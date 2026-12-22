import { z } from "zod";

// A calendar day in the logger's own time zone, as "YYYY-MM-DD". Sessions
// keep the day the phone showed, never an instant, so they don't move between
// days when read in another time zone.
export const sessionDateSchema = z.iso.date();

// A time of day as "HH:MM", in the same local terms as the date.
export const sessionTimeSchema = z.iso.time({ precision: -1 });

const sessionNotesSchema = z.string().trim().max(10_000);

// Who a Participant is: a User or a Guest. In this slice the only User who
// can take part is the one logging the Session, and the only Guests are that
// User's own.
export const participantPersonInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: z.string() }),
  z.object({ type: z.literal("guest"), guestId: z.string() }),
]);

export type ParticipantPersonInput = z.infer<typeof participantPersonInputSchema>;

// The id of the User or Guest a Participant is, from either shape: as sent
// in a save (`userId` or `guestId`) or as read back (`id`).
export function participantPersonId(person: ParticipantPersonInput | ParticipantPerson): string {
  if ("id" in person) return person.id;
  return person.type === "user" ? person.userId : person.guestId;
}

// Any field value's shape: a number or label on a scale, text, one option id,
// or several. Whether it fits its field is checked with `validateSession`.
const participantValueInputSchema = z.union([z.number(), z.string(), z.array(z.string())]);

// One Participant and what they recorded on the Level's Session form: the
// Verdict (null for none), Rating field and Observation values by Field id
// (a field with no value is left out), and notes. `id` is generated on the
// phone.
export const sessionParticipantInputSchema = z.object({
  id: z.uuid(),
  person: participantPersonInputSchema,
  verdict: z.union([z.number(), z.string()]).nullable(),
  fields: z.record(z.string(), participantValueInputSchema),
  // Empty for none.
  notes: sessionNotesSchema,
});

export type SessionParticipantInput = z.infer<typeof sessionParticipantInputSchema>;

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
  // Everyone who took part, in the order shown, each once. Empty when the
  // logger only notes the Session, such as a game their kids played. Checked
  // with `validateSession`.
  participants: z.array(sessionParticipantInputSchema),
});

export type SessionSaveInput = z.infer<typeof sessionSaveInputSchema>;

export const sessionIdInputSchema = z.object({ id: z.string() });

export const sessionListForItemInputSchema = z.object({ itemId: z.string() });

export const sessionDefaultParticipantsInputSchema = z.object({ collectionId: z.string() });

const itemRefSchema = z.object({ id: z.string(), name: z.string() });

// A Participant's person as read back, with their current name. A Guest's
// name is seen only by its owner, the logger.
export const participantPersonSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), id: z.string(), name: z.string() }),
  z.object({ type: z.literal("guest"), id: z.string(), name: z.string() }),
]);

export type ParticipantPerson = z.infer<typeof participantPersonSchema>;

// A Participant as stored. `fields` holds every stored value, including those
// of fields the Item's Attributes now hide: they are kept, and read as absent
// (see `visibleFields`).
export const sessionParticipantSchema = z.object({
  id: z.string(),
  person: participantPersonSchema,
  verdict: z.union([z.number(), z.string()]).nullable(),
  fields: z.record(z.string(), participantValueInputSchema),
  notes: z.string(),
});

export type SessionParticipant = z.infer<typeof sessionParticipantSchema>;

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
  // In the order they were saved.
  participants: z.array(sessionParticipantSchema),
  // Goes up by one with each save that changes something.
  revision: z.number().int(),
  // When it was first logged, as an ISO instant. Later saves keep it.
  loggedAt: z.iso.datetime(),
});

export type Session = z.infer<typeof sessionSchema>;

// What places a Session in time: its day, its time (null when only the day is
// known), when it was logged (an ISO instant) and its id.
export type SessionMoment = Pick<Session, "id" | "occurredOn" | "occurredAt" | "loggedAt">;

// The one order of Sessions, wherever they're ordered (an Item's history, its
// latest Session, the default Participants): by day, then time, an untimed
// Session counting as earlier in its day, then when it was logged, then id.
// Negative when `a` is earlier than `b`; newest first is the reverse.
export function compareSessions(a: SessionMoment, b: SessionMoment): number {
  return (
    compareStrings(a.occurredOn, b.occurredOn) ||
    compareStrings(a.occurredAt ?? "", b.occurredAt ?? "") ||
    compareStrings(a.loggedAt, b.loggedAt) ||
    compareStrings(a.id, b.id)
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// How often an Item has been experienced: its Sessions plus the Sessions of
// its parent where it was used. `lastSessionOn` is null with none.
export const sessionStatsSchema = z.object({
  sessionCount: z.number().int(),
  lastSessionOn: sessionDateSchema.nullable(),
});

export type SessionStats = z.infer<typeof sessionStatsSchema>;
