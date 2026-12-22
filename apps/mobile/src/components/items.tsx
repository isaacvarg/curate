import type { BreadcrumbEntry, ItemValue, ItemValueSource, RatingScale } from "@repo/shared";
import { useQuery } from "@tanstack/react-query";
import { uuid } from "expo";
import { Link } from "expo-router";
import { type ReactNode, useState } from "react";
import { syncBadge, useSync, useSyncChanges } from "@/components/sync";
import { Button, CardList, EmptyText, ErrorText, Hint, ListRow, Loading, Section, Text, TextField } from "@/components/ui";
import { orpc } from "@/lib/api";
import { formatItemValue, itemValueSourceChoices } from "@/lib/item-value";
import { isUnavailableOffline } from "@/lib/query-cache";
import { itemShown, itemsShown } from "@/lib/sync";

// Item `id` as the server last sent it, or as created on the phone while its
// create waits to sync (`item.sync` set): the server doesn't have it yet, so
// it isn't asked. `query` is item.get's, for errors and offline loading.
export function useShownItem(id: string) {
  const changes = useSyncChanges();
  const waiting = changes.some((change) => change.mutation.kind === "item.create" && change.mutation.recordId === id);
  const query = useQuery({ ...orpc.item.get.queryOptions({ input: { id } }), enabled: !waiting });
  return { item: itemShown(id, query.data, changes), query };
}

// The Items in a Collection under one parent, or at the top Level when there's
// no parent, in sort key order, each with its value on `scale` (the Items'
// Level's Overall Verdict scale). Each row opens the Item screen. The
// list is the screen's scroll view, with the rest of the screen in `header`.
// Items added on the phone show at once, last, with a badge until they sync.
// `parentSynced` is false while the parent itself waits to sync: the server
// has none of its children then.
export function ItemList({
  collectionId,
  parentId,
  parentSynced = true,
  scale,
  emptyText,
  header,
}: {
  collectionId: string;
  parentId?: string;
  parentSynced?: boolean;
  scale: RatingScale;
  emptyText: string;
  header: ReactNode;
}) {
  const items = useQuery({
    ...orpc.item.list.queryOptions({ input: { collectionId, parentId } }),
    enabled: parentSynced,
  });
  const changes = useSyncChanges();
  const list = parentSynced ? items.data : [];

  return (
    <CardList
      data={list && itemsShown(collectionId, parentId, list, changes)}
      keyExtractor={(item) => item.id}
      header={header}
      placeholder={items.error ? <ErrorText>Couldn't load these Items.</ErrorText> : <Loading offline={isUnavailableOffline(items)} />}
      empty={<EmptyText>{emptyText}</EmptyText>}
      renderRow={(item, position) => (
        <Link href={{ pathname: "/items/[id]", params: { id: item.id } }} asChild>
          <ListRow
            title={item.name}
            detail={item.value ? formatItemValue(scale, item.value) : undefined}
            badge={syncBadge(item.sync)}
            {...position}
          />
        </Link>
      )}
    />
  );
}

// The value that represents an Item, on its Level's Overall Verdict scale, and
// which source the Collection takes it from.
export function ItemValueSummary({
  value,
  scale,
  source,
}: {
  value: ItemValue | null;
  scale: RatingScale;
  source: ItemValueSource;
}) {
  const choice = itemValueSourceChoices.find((c) => c.value === source);
  return (
    <Section title="Value">
      <Text variant="ui">{value ? formatItemValue(scale, value) : "Unrated"}</Text>
      {choice ? <Hint>{choice.label}</Hint> : null}
    </Section>
  );
}

// Adds an Item at `level`, by name: at the top Level without a parent, or as
// a child of `parentId` at the Level below it, with `breadcrumb` its
// ancestors (the parent's, then the parent). Its id is made here. Online, it
// goes straight to the server and a refusal shows by the field; offline, it's
// queued, shows at once and syncs when the phone is back online.
export function AddItem({
  collectionId,
  level,
  parentId,
  breadcrumb,
}: {
  collectionId: string;
  level: { id: string; name: string };
  parentId?: string;
  breadcrumb: BreadcrumbEntry[];
}) {
  const sync = useSync();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  async function add() {
    if (!sync) return;
    setAdding(true);
    const result = await sync.createItem(
      { id: uuid.v4(), collectionId, levelId: level.id, parentId, name },
      { breadcrumb },
    );
    setAdding(false);
    if (result.success) setName("");
    setError(result.success ? null : result.message);
  }

  return (
    <Section>
      <TextField
        placeholder={`New ${level.name}`}
        value={name}
        onChangeText={(text) => {
          setName(text);
          setError(null);
        }}
      />
      <ErrorText>{error}</ErrorText>
      <Button title={adding ? "Adding…" : `Add ${level.name}`} onPress={() => void add()} disabled={!sync || adding} />
    </Section>
  );
}
