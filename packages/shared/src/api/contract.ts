import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  collectionCreateInputSchema,
  collectionDeleteInputSchema,
  collectionDeletePreviewSchema,
  collectionGetInputSchema,
  collectionRenameInputSchema,
  collectionSchema,
  collectionSetItemValueSourceInputSchema,
  collectionSummarySchema,
  levelSchema,
} from "./collection";
import {
  conditionLoopDataSchema,
  fieldClearConditionInputSchema,
  fieldCreateInputSchema,
  fieldDeleteInputSchema,
  fieldDeletePreviewInputSchema,
  fieldDeletePreviewSchema,
  fieldListInputSchema,
  fieldRenameInputSchema,
  fieldReorderInputSchema,
  fieldSchema,
  fieldSetConditionInputSchema,
  fieldUpdateConfigInputSchema,
  fieldUpdateScaleInputSchema,
  invalidConditionDataSchema,
} from "./field";
import {
  attributeValuesSchema,
  itemCreateInputSchema,
  itemDeleteInputSchema,
  itemDeletePreviewSchema,
  itemGetInputSchema,
  itemListEntrySchema,
  itemListInputSchema,
  itemRenameInputSchema,
  itemSchema,
  itemSearchInputSchema,
  itemSearchResultSchema,
  itemSetAttributesInputSchema,
  itemSummarySchema,
} from "./item";
import {
  levelAppendDeepestInputSchema,
  levelRemoveDeepestInputSchema,
  levelRenameInputSchema,
  levelSetSessionFormModeInputSchema,
  levelUpdateSessionVerdictInputSchema,
  levelUpdateVerdictInputSchema,
} from "./level";
import {
  guestIdInputSchema,
  guestMergeInputSchema,
  guestRenameInputSchema,
  guestSchema,
  guestUpsertInputSchema,
} from "./guest";
import { idConflict } from "./offline";
import { overallRatingSchema, ratingClearOverallInputSchema, ratingSetOverallInputSchema } from "./rating";
import {
  participantPersonSchema,
  sessionDefaultParticipantsInputSchema,
  sessionIdInputSchema,
  sessionListForItemInputSchema,
  sessionSaveInputSchema,
  sessionSchema,
} from "./session";
import { sessionIssueSchema } from "../session";

// Every non-auth procedure requires a signed-in User and can fail with
// UNAUTHORIZED, so all of them start from this base.
const authed = oc.errors({
  UNAUTHORIZED: { message: "Sign in to continue." },
});

// A Collection the caller isn't a member of reads the same as a missing one,
// so ids reveal nothing.
const collectionNotFound = { NOT_FOUND: { message: "Collection not found." } } as const;

// Breaking FR-1.3 / ADR 0003: a Level or parent from another Collection, a
// parent on a top-Level Item, or a parent that's missing or not at the Level
// directly above.
const invalidStructure = {
  INVALID_STRUCTURE: { message: "An Item's parent must be in its Collection, at the Level directly above." },
} as const;

// An Item in a Collection the caller isn't a member of reads as missing.
const itemNotFound = { NOT_FOUND: { message: "Item not found." } } as const;

// Likewise a Level in a Collection the caller isn't a member of.
const levelNotFound = { NOT_FOUND: { message: "Level not found." } } as const;

// A Verdict value that isn't on the Item's Level's Overall Verdict scale:
// outside its range, off its step, not one of its labels, or the wrong kind.
const valueOutOfScale = {
  VALUE_OUT_OF_SCALE: { message: "That value isn't on this Verdict's scale." },
} as const;

// A Verdict scale change refused because values on that scale exist; the
// count is of Overall Ratings and Participants with a Verdict on it.
const verdictScaleLocked = {
  SCALE_LOCKED: {
    message: "This scale is locked because Items at this Level already have ratings.",
    data: z.object({ ratingCount: z.number().int() }),
  },
} as const;

// A Field in a Collection the caller isn't a member of reads as missing too.
const fieldNotFound = { NOT_FOUND: { message: "Field not found." } } as const;

// An option id in a Field's configuration that isn't one of that Field's own.
const invalidOptions = {
  INVALID_OPTIONS: { message: "An option id doesn't belong to this Attribute." },
} as const;

// Updating a Field with the wrong Field Kind's configuration: a scale for an
// Attribute, or a type configuration for a Rating field.
const wrongKind = {
  WRONG_KIND: { message: "That Field is a different kind than this change is for." },
} as const;

// A Rating field in the Overall Rating that isn't one at the Item's Level, or a
// value that isn't on its scale.
const ratingFieldErrors = {
  INVALID_FIELD: { message: "That isn't a Rating field at this Item's Level." },
  INVALID_VALUE: {
    message: "That value isn't on this Rating field's scale.",
    data: z.object({ fieldId: z.string(), message: z.string() }),
  },
} as const;

// A write to a field the Item's Attribute values hide: it can't be entered
// while it can't be seen.
const fieldHidden = {
  FIELD_HIDDEN: {
    message: "That field is hidden for this Item.",
    data: z.object({ fieldId: z.string() }),
  },
} as const;

// A delete that would remove more than the one thing named needs the
// caller's explicit confirmation; without it nothing is removed. The data
// carries what would go, so the caller can show it before confirming.
function confirmationRequired<T extends z.ZodType>(data: T) {
  return {
    CONFIRMATION_REQUIRED: { message: "Confirm the delete to remove everything listed.", data },
  } as const;
}

// A change that would break a condition: the Field, or the choice option, is
// used by other fields' conditions. The data is the delete preview, whose
// dependentConditions names them.
const fieldInUse = {
  FIELD_IN_USE: {
    message: "Other fields' conditions use this. Change those conditions first.",
    data: fieldDeletePreviewSchema,
  },
} as const;

// A Session the caller can't see reads the same as a missing one.
// Another of the caller's Guests has this name, ignoring case
// (`guestNameKey`). The data names it, so the phone can pick it instead.
const guestNameTaken = {
  GUEST_NAME_TAKEN: {
    message: "You already have a Guest with that name.",
    data: z.object({ guestId: z.string() }),
  },
} as const;

// Another User's Guest reads the same as a missing one, so ids reveal nothing.
const guestNotFound = { NOT_FOUND: { message: "Guest not found." } } as const;

const sessionNotFound = { NOT_FOUND: { message: "Session not found." } } as const;

export const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
});

export type User = z.infer<typeof userSchema>;

export const contract = {
  user: {
    me: authed.output(userSchema),
  },
  collection: {
    create: authed.input(collectionCreateInputSchema).output(collectionSchema),
    // The caller's Collections, found through their Collection Member rows.
    list: authed.output(z.array(collectionSummarySchema)),
    get: authed.errors(collectionNotFound).input(collectionGetInputSchema).output(collectionSchema),
    rename: authed.errors(collectionNotFound).input(collectionRenameInputSchema).output(collectionSummarySchema),
    // Chooses which value represents the Collection's Items for every
    // Collection Member. Setting the current source changes nothing.
    setItemValueSource: authed
      .errors(collectionNotFound)
      .input(collectionSetItemValueSourceInputSchema)
      .output(collectionSchema),
    deletePreview: authed
      .errors(collectionNotFound)
      .input(collectionGetInputSchema)
      .output(collectionDeletePreviewSchema),
    // Removes the Collection with its Levels, Items, every Collection
    // Member's Overall Ratings and the memberships. Always needs `confirmed`.
    delete: authed
      .errors({ ...collectionNotFound, ...confirmationRequired(collectionDeletePreviewSchema) })
      .input(collectionDeleteInputSchema)
      .output(z.void()),
  },
  level: {
    rename: authed.errors(levelNotFound).input(levelRenameInputSchema).output(levelSchema),
    // Below the current deepest Level, with the default Overall Verdict. Only
    // the deepest Level can be added (or removed), so Levels are never
    // inserted mid-structure and existing positions never change.
    appendDeepest: authed.errors(collectionNotFound).input(levelAppendDeepestInputSchema).output(levelSchema),
    // Only while the deepest Level has no Items, so no Item is ever orphaned.
    removeDeepest: authed
      .errors({
        ...collectionNotFound,
        LEVEL_HAS_ITEMS: {
          message: "This Level still has Items. Delete them before removing the Level.",
          data: z.object({ itemCount: z.number().int() }),
        },
        // FR-1.2: a Collection always keeps at least one Level.
        ONLY_LEVEL: { message: "A Collection needs at least one Level." },
      })
      .input(levelRemoveDeepestInputSchema)
      .output(z.void()),
    // Renaming is always allowed. A scale change (including a change of kind)
    // is refused while anyone has an Overall Rating with a Verdict at the
    // Level, or, in the "sameAsOverall" Session form, a Participant has a
    // Verdict, so stored raw values are never reinterpreted on a different
    // scale.
    updateVerdict: authed
      .errors({ ...levelNotFound, ...verdictScaleLocked })
      .input(levelUpdateVerdictInputSchema)
      .output(levelSchema),
    // The first switch to "own" gives the Level a Session Verdict copied from
    // its Overall Verdict. Switching back to "sameAsOverall" keeps that Session
    // Verdict and the session Rating fields, unused, for a later switch back.
    // Setting the current mode changes nothing. Switching is refused once any
    // Session at the Level has a Participant with a Verdict or field value,
    // so they are never read on another form.
    setSessionFormMode: authed
      .errors({
        ...levelNotFound,
        SESSION_FORM_LOCKED: {
          message: "The Session form is locked because Sessions at this Level already have values.",
          data: z.object({ sessionCount: z.number().int() }),
        },
      })
      .input(levelSetSessionFormModeInputSchema)
      .output(levelSchema),
    // Renames and/or rescales the Session Verdict, under the same scale rules
    // as the Overall Verdict: a scale change is refused once any Participant
    // has a Session Verdict. Only a Level with its own Session form has one
    // to change.
    updateSessionVerdict: authed
      .errors({
        ...levelNotFound,
        ...verdictScaleLocked,
        SAME_AS_OVERALL: {
          message: "This Level's Session form is the same as Overall. Give it its own form first.",
        },
      })
      .input(levelUpdateSessionVerdictInputSchema)
      .output(levelSchema),
  },
  field: {
    // Adds an Attribute (with its type `config`), a Rating field (with its
    // `scale` and `form`, overall by default) or an Observation (`kind`
    // "observation", with its `config`, on the session form) after the Level's
    // last Field. Option ids are minted by the server.
    create: authed.errors({ ...levelNotFound, ...invalidOptions }).input(fieldCreateInputSchema).output(fieldSchema),
    rename: authed.errors(fieldNotFound).input(fieldRenameInputSchema).output(fieldSchema),
    // `ids` must list every Field at the Level exactly once.
    reorder: authed
      .errors({
        ...levelNotFound,
        INVALID_ORDER: { message: "List every Field at this Level exactly once." },
      })
      .input(fieldReorderInputSchema)
      .output(fieldSchema.array()),
    // Replaces an Attribute's or an Observation's type configuration (an
    // Attribute's for an Attribute, an Observation's for an Observation, else
    // WRONG_KIND). Changing the type (or an Observation's scale) is refused
    // once any Item or Participant has a value; within a type, the new unit,
    // bounds and options must still allow every stored value, and options
    // values use can't be dropped here.
    updateConfig: authed
      .errors({
        ...fieldNotFound,
        TYPE_LOCKED: {
          message: "The type is locked because values already exist for this field.",
          data: z.object({ valueCount: z.number().int() }),
        },
        CONFIG_CONFLICTS_WITH_VALUES: {
          message: "That change would leave values outside the field's bounds or options.",
          data: z.object({ conflictCount: z.number().int() }),
        },
        ...invalidOptions,
        ...wrongKind,
        ...fieldInUse,
      })
      .input(fieldUpdateConfigInputSchema)
      .output(fieldSchema),
    // Replaces a Rating field's scale. Refused once anyone has a value for it
    // (in an Overall Rating or as a Participant), so stored values are never
    // reinterpreted on a different scale.
    updateScale: authed
      .errors({
        ...fieldNotFound,
        SCALE_LOCKED: {
          message: "This scale is locked because values already exist for this Rating field.",
          data: z.object({ valueCount: z.number().int() }),
        },
        ...wrongKind,
      })
      .input(fieldUpdateScaleInputSchema)
      .output(fieldSchema),
    deletePreview: authed
      .errors({ ...fieldNotFound, ...invalidOptions })
      .input(fieldDeletePreviewInputSchema)
      .output(fieldDeletePreviewSchema),
    // Removes the Field with all its values, or with `optionId` only that
    // choice option, clearing the values that used it. Always needs
    // `confirmed`. Returns the Attribute after an option is removed, null when
    // the whole Field is. Overall Ratings left with nothing in them are
    // removed too.
    delete: authed
      .errors({
        ...fieldNotFound,
        ...invalidOptions,
        ...confirmationRequired(fieldDeletePreviewSchema),
        ...fieldInUse,
        LAST_OPTION: { message: "A choice needs at least one option. Delete the Attribute instead." },
      })
      .input(fieldDeleteInputSchema)
      .output(fieldSchema.nullable()),
    // Makes the Field show only for Items whose Attribute values meet the
    // condition (an Expression from @repo/shared), replacing any it had. It
    // may read only Attributes at the same Level, must type-check, and must
    // not create a loop. The Verdict is not a Field, so it can't be made
    // conditional.
    setCondition: authed
      .errors({
        ...fieldNotFound,
        INVALID_CONDITION: {
          message: "That condition isn't valid for this Level's Attributes.",
          data: invalidConditionDataSchema,
        },
        CONDITION_LOOP: {
          message: "Those conditions would depend on each other in a loop.",
          data: conditionLoopDataSchema,
        },
      })
      .input(fieldSetConditionInputSchema)
      .output(fieldSchema),
    // The Field always shows again. Succeeds when it had no condition.
    clearCondition: authed.errors(fieldNotFound).input(fieldClearConditionInputSchema).output(fieldSchema),
    // The Level's Fields in order, each condition's dependencies resolved in
    // `dependsOn`.
    list: authed.errors(levelNotFound).input(fieldListInputSchema).output(fieldSchema.array()),
  },
  item: {
    // With an `id` (generated on the phone), replaying the create returns the
    // Item it made, as it is now. An id already used elsewhere fails with
    // ID_CONFLICT.
    create: authed
      .errors({ ...collectionNotFound, ...invalidStructure, ...idConflict })
      .input(itemCreateInputSchema)
      .output(itemSummarySchema),
    // In sort key order (creation order by default). A parent outside the
    // Collection reads the same as a missing one.
    list: authed
      .errors({ NOT_FOUND: { message: "Collection or parent Item not found." } })
      .input(itemListInputSchema)
      .output(itemListEntrySchema.array()),
    // Items at one Level across the Collection, filtered and sorted, a page at
    // a time. The filter and sort read only the caller's own opinions; a value
    // in a hidden field counts as not set. Items with no value to sort by come
    // last in either direction.
    search: authed
      .errors({
        NOT_FOUND: { message: "Level not found." },
        INVALID_FILTER: {
          message: "That filter isn't valid for this Level.",
          data: invalidConditionDataSchema,
        },
        INVALID_SORT: { message: "Items can only be sorted by name, Verdict, or a number or date Attribute here." },
      })
      .input(itemSearchInputSchema)
      .output(itemSearchResultSchema),
    get: authed.errors(itemNotFound).input(itemGetInputSchema).output(itemSchema),
    rename: authed.errors(itemNotFound).input(itemRenameInputSchema).output(itemSummarySchema),
    // All or nothing: one invalid value leaves every value as it was. Returns
    // the Item's Attribute values after the change.
    setAttributes: authed
      .errors({
        ...itemNotFound,
        // A Field that isn't an Attribute at this Item's Level.
        INVALID_FIELD: { message: "That isn't an Attribute at this Item's Level." },
        ...fieldHidden,
        INVALID_VALUE: {
          message: "That value doesn't fit this Attribute.",
          data: z.object({ fieldId: z.string(), message: z.string() }),
        },
      })
      .input(itemSetAttributesInputSchema)
      .output(attributeValuesSchema),
    deletePreview: authed.errors(itemNotFound).input(itemGetInputSchema).output(itemDeletePreviewSchema),
    // An Item with no children and no Sessions is deleted straight away. One
    // with either needs `confirmed`, so a whole Show or a history of Sessions
    // can't be wiped by accident; then its descendants and every Collection
    // Member's Overall Ratings and Sessions of them go with it.
    delete: authed
      .errors({ ...itemNotFound, ...confirmationRequired(itemDeletePreviewSchema) })
      .input(itemDeleteInputSchema)
      .output(z.void()),
  },
  rating: {
    // Sets the Verdict and/or Rating field values of the caller's Overall
    // Rating of the Item, creating it if need be; there's never more than one
    // per (Item, User). All or nothing. Returns the Overall Rating afterwards,
    // or null when clearing the last value left nothing.
    setOverall: authed
      .errors({ ...itemNotFound, ...valueOutOfScale, ...ratingFieldErrors, ...fieldHidden })
      .input(ratingSetOverallInputSchema)
      .output(overallRatingSchema.nullable()),
    // Leaves the Item unrated by the caller: clears the Verdict and every
    // Rating field value. Clearing an unrated Item succeeds.
    clearOverall: authed.errors(itemNotFound).input(ratingClearOverallInputSchema).output(z.void()),
  },
  guest: {
    // Creates the caller's Guest with this phone-generated id, or renames it
    // when it's already theirs. Replaying an upsert changes nothing. The id of
    // another User's Guest fails with ID_CONFLICT, revealing nothing about it.
    // The id of a Guest the caller merged into another fails with
    // GUEST_MERGED, naming the Guest they are now, so a write queued before
    // the merge never brings them back.
    upsert: authed
      .errors({
        ...guestNameTaken,
        ...idConflict,
        GUEST_MERGED: {
          message: "This Guest was merged into another of your Guests.",
          data: z.object({ targetId: z.string() }),
        },
      })
      .input(guestUpsertInputSchema)
      .output(guestSchema),
    // Renames one of the caller's Guests. Their Sessions show the new name.
    rename: authed.errors({ ...guestNotFound, ...guestNameTaken }).input(guestRenameInputSchema).output(guestSchema),
    // Makes every Participant who was the source Guest the target, keeping
    // what they recorded, then removes the source. Returns the target. If
    // both took part in one Session it fails with the Sessions, unless
    // `keepTargetValues`: there the target's Participant stays and the
    // source's goes. Each Session changed gets a new revision.
    merge: authed
      .errors({
        NOT_FOUND: { message: "Guest not found." },
        GUESTS_SHARE_SESSIONS: {
          message: "Both Guests are in the same Sessions. Keep the target's values there to merge them.",
          data: z.object({ sessionIds: z.string().array() }),
        },
      })
      .input(guestMergeInputSchema)
      .output(guestSchema),
    // Removes one of the caller's Guests who is in no Session, so no history
    // is ever orphaned. Deleting a missing Guest (or another User's) succeeds
    // and changes nothing.
    delete: authed
      .errors({
        GUEST_IN_USE: {
          message: "This Guest is in Sessions. Merge them into another Guest instead.",
          data: z.object({ sessionCount: z.number().int() }),
        },
      })
      .input(guestIdInputSchema)
      .output(z.void()),
    // The caller's own Guests, by name ignoring case (`compareGuests`). Nobody
    // else's are ever listed.
    list: authed.output(guestSchema.array()),
  },
  session: {
    // Creates or replaces the whole Session with this phone-generated id:
    // every part the save leaves out is removed. A save identical to the
    // stored Session changes nothing, not even its revision, so replaying one
    // is safe. Only the User who logged a Session can save it again.
    save: authed
      .errors({
        ...itemNotFound,
        // Every broken rule, from `validateSession`: used Items, who takes
        // part, and Participant values against the Level's Session form.
        INVALID_SESSION: {
          message: "This Session can't be saved as it is. Check what was used, who took part and their values.",
          data: z.object({ issues: z.array(sessionIssueSchema) }),
        },
        // The Session id is another User's Session, or a Session of another
        // Item; or a Participant id is already used in another Session.
        ...idConflict,
      })
      .input(sessionSaveInputSchema)
      .output(sessionSchema),
    // Succeeds when the Session is already gone, so a replayed delete is safe.
    // A Session the caller can't delete reads as missing and stays.
    delete: authed.input(sessionIdInputSchema).output(z.void()),
    get: authed.errors(sessionNotFound).input(sessionIdInputSchema).output(sessionSchema),
    // Newest first (`compareSessions`: by day, then time, untimed last within a
    // day, then when logged), including the Sessions of its parent where the
    // Item was used.
    listForItem: authed.errors(itemNotFound).input(sessionListForItemInputSchema).output(sessionSchema.array()),
    // Who a new Session in the Collection starts with: the people of the
    // caller's most recent Session there (newest as in listForItem), in their
    // order, so the usual group is preselected. Empty when that Session had
    // nobody; null when the caller has logged none there yet.
    defaultParticipants: authed
      .errors(collectionNotFound)
      .input(sessionDefaultParticipantsInputSchema)
      .output(participantPersonSchema.array().nullable()),
  },
};

export type Contract = typeof contract;
