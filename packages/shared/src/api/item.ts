import { z } from "zod";
import { fieldSchema } from "../field";
import { itemValueInputsSchema, itemValueSchema } from "../item-value";
import { clientIdSchema } from "./offline";
import { overallRatingSchema, overallVerdictSchema } from "./rating";
import { sessionStatsSchema } from "./session";

// The shape of any Attribute value; whether it fits its Field is checked with
// the Field's own rules once the Field is known.
export const attributeValueInputSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

// An Item's Attribute values by Field id. A Field with no value is absent.
export const attributeValuesSchema = z.record(z.string(), attributeValueInputSchema);

export type AttributeValues = z.infer<typeof attributeValuesSchema>;

// Sets the listed Attributes of one Item at once: a value sets it, `null`
// clears it, and Fields left out are untouched.
export const itemSetAttributesInputSchema = z.object({
  itemId: z.string(),
  values: z.record(z.string(), attributeValueInputSchema.nullable()),
});

// Longer than `shortNameSchema`: Item names include titles like episode names.
const itemNameSchema = z.string().trim().min(1, { message: "Enter a name." }).max(200);

export const itemCreateInputSchema = z.object({
  // Generated on the phone for an Item created offline, so replaying the
  // create yields the same Item. Omitted, the server picks one.
  id: clientIdSchema.optional(),
  collectionId: z.string(),
  levelId: z.string(),
  // Omitted for an Item at the top Level; required at every Level below it.
  parentId: z.string().optional(),
  name: itemNameSchema,
});

export const itemListInputSchema = z.object({
  collectionId: z.string(),
  // Omitted lists the top Level.
  parentId: z.string().optional(),
});

export const itemSearchSortSchema = z.object({
  // Name, the caller's own Verdict, the Item's value (its 0–1 value, from
  // the Collection's Item value source), or a number or date Attribute
  // (`fieldId`).
  by: z.enum(["name", "verdict", "value", "attribute"]),
  fieldId: z.string().optional(),
  direction: z.enum(["asc", "desc"]).default("asc"),
});

export const SEARCH_PAGE_SIZE_MAX = 100;

// Items at one Level across the whole Collection, under every parent. The
// filter is an Expression in the filter profile, checked on the server; it
// reads the caller's own Rating field values and Verdict, and the Item's
// value, never another User's opinions.
export const itemSearchInputSchema = z.object({
  collectionId: z.string(),
  levelId: z.string(),
  filter: z.unknown().optional(),
  sort: itemSearchSortSchema.optional(),
  limit: z.number().int().min(1).max(SEARCH_PAGE_SIZE_MAX).default(50),
  offset: z.number().int().min(0).default(0),
});

export const itemGetInputSchema = z.object({ id: z.string() });

export const itemRenameInputSchema = z.object({ id: z.string(), name: itemNameSchema });

// What deleting an Item would remove along with it: its descendants at every
// Level below, and every Collection Member's Overall Ratings and Sessions of
// the Item and those descendants. (A parent's Session where one of them was
// only used stays, without it.)
export const itemDeletePreviewSchema = z.object({
  descendantCount: z.number().int(),
  overallRatingCount: z.number().int(),
  sessionCount: z.number().int(),
});

export const itemDeleteInputSchema = z.object({
  id: z.string(),
  // Needed only when the Item has children or Sessions: set once the caller
  // has seen the delete preview and confirmed the cascade.
  confirmed: z.boolean().optional(),
});

export type ItemCreateInput = z.infer<typeof itemCreateInputSchema>;

export type ItemSearchSort = z.infer<typeof itemSearchSortSchema>;

export type ItemDeletePreview = z.infer<typeof itemDeletePreviewSchema>;

// An Item as it appears in lists, with the caller's own Verdict (null when
// they haven't rated it; a null `verdict` inside means only Rating fields are
// set). Other Users' ratings are never included.
export const itemSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  levelId: z.string(),
  parentId: z.string().nullable(),
  overallRating: overallVerdictSchema.nullable(),
});

export const breadcrumbEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  levelId: z.string(),
});

// The value that represents the Item for the caller, by its Collection's Item
// value source; null when unrated.
const itemValueShape = { value: itemValueSchema.nullable() };

// An Item as listed under its parent, with its value.
export const itemListEntrySchema = itemSummarySchema.extend(itemValueShape);

export type ItemListEntry = z.infer<typeof itemListEntrySchema>;

export const itemSchema = itemSummarySchema.extend(sessionStatsSchema.shape).extend(itemValueShape).extend({
  // The caller's whole Overall Rating, with its Rating field values.
  overallRating: overallRatingSchema.nullable(),
  collectionId: z.string(),
  // The Item's ancestors, top Level first; the Item itself isn't included.
  breadcrumb: z.array(breadcrumbEntrySchema),
  childCount: z.number().int(),
  // The Item's own Attribute values, the same for every Collection Member.
  attributes: attributeValuesSchema,
  // The Level's fields that apply to this Item, in order: the ones whose
  // conditions hold for its Attribute values. Values of the others stay stored.
  fields: z.array(fieldSchema),
  // What `value` is worked out from, so the phone can work it out again with
  // the Sessions it holds that the server doesn't have yet.
  valueInput: itemValueInputsSchema,
});

export type ItemSummary = z.infer<typeof itemSummarySchema>;
export type BreadcrumbEntry = z.infer<typeof breadcrumbEntrySchema>;
export type Item = z.infer<typeof itemSchema>;

// An Item in search results, with its value and how often it has been
// experienced.
export const itemSearchEntrySchema = itemSummarySchema.extend(sessionStatsSchema.shape).extend(itemValueShape);

export type ItemSearchEntry = z.infer<typeof itemSearchEntrySchema>;

// One page of matches, with how many Items matched in all.
export const itemSearchResultSchema = z.object({
  items: itemSearchEntrySchema.array(),
  total: z.number().int(),
});

export type ItemSearchResult = z.infer<typeof itemSearchResultSchema>;
