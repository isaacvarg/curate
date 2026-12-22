import { isDefinedError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { Link, Stack, useLocalSearchParams, useRouter } from "expo-router";
import { type ComponentProps, Fragment, useState } from "react";
import { Pressable, View } from "react-native";
import { ItemAttributes } from "@/components/attributes";
import { AddItem, ItemList, ItemValueSummary, useShownItem } from "@/components/items";
import { Button, ErrorText, Hint, Loading, Screen, Section, Text } from "@/components/ui";
import { OverallRatingControl } from "@/components/overall-rating";
import { SessionHistory } from "@/components/sessions";
import { useSyncChanges } from "@/components/sync";
import { orpc } from "@/lib/api";
import type { ValueDraft } from "@/lib/attribute";
import { authClient } from "@/lib/auth-client";
import { itemValueShown } from "@/lib/item-value";
import { isUnavailableOffline } from "@/lib/query-cache";
import { visibleFieldsWithDrafts } from "@/lib/visibility";
import { spacing } from "@/theme";

// An Item: its breadcrumb (Collection, then ancestors from the top Level),
// its child Items, and adding a child unless it's at the deepest Level. One
// added on the phone opens at once; until it syncs, it can have Sessions
// logged and children added, but not be rated, edited or deleted.
export default function ItemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { item: shown, query: item } = useShownItem(id);
  const userId = authClient.useSession().data?.user.id ?? "";
  const changes = useSyncChanges();
  const synced = shown?.sync === undefined;
  const collectionId = shown?.collectionId;
  const collection = useQuery({
    ...orpc.collection.get.queryOptions({ input: { id: collectionId ?? "" } }),
    enabled: collectionId !== undefined,
  });

  // The Attributes as being edited, so conditional fields follow them live.
  const [drafts, setDrafts] = useState<Record<string, ValueDraft>>({});
  const levelFields = useQuery({
    ...orpc.field.list.queryOptions({ input: { levelId: shown?.levelId ?? "" } }),
    enabled: shown !== undefined && synced,
  });

  // A failed refresh leaves what was loaded before on screen.
  if ((item.error && !shown) || (collection.error && !collection.data)) {
    const notFound = isDefinedError(item.error) && item.error.code === "NOT_FOUND";
    return (
      <Screen>
        <ErrorText>{notFound ? "This Item doesn't exist." : "Couldn't load this Item."}</ErrorText>
      </Screen>
    );
  }

  if (!shown || !collection.data) {
    return (
      <Screen>
        <Loading offline={isUnavailableOffline(item, collection)} />
      </Screen>
    );
  }

  const { name, breadcrumb, levelId } = shown;
  const { levels } = collection.data;
  const position = levels.findIndex((level) => level.id === levelId);
  const level = levels[position];
  // Undefined at the deepest Level, which can't have children.
  const childLevel = levels[position + 1];
  const visibleIds =
    level && levelFields.data
      ? new Set(
          visibleFieldsWithDrafts(levelFields.data, level.overallVerdict, shown.attributes, drafts).map(
            (field) => field.id,
          ),
        )
      : undefined;

  const header = (
    <>
      <Stack.Screen options={{ title: name }} />
      <View>
        <View
          style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: spacing.sm }}
          accessibilityRole="header"
        >
          {/* dismissTo pops back to the screen if it's in the stack, so going up never piles screens on. */}
          <Link dismissTo href={{ pathname: "/collections/[id]", params: { id: collection.data.id } }} asChild>
            <CrumbLink title={collection.data.name} />
          </Link>
          {breadcrumb.map((ancestor) => (
            <Fragment key={ancestor.id}>
              <Text variant="ui" tone="ink-faint" importantForAccessibility="no">
                ›
              </Text>
              <Link dismissTo href={{ pathname: "/items/[id]", params: { id: ancestor.id } }} asChild>
                <CrumbLink title={ancestor.name} />
              </Link>
            </Fragment>
          ))}
        </View>
        {synced ? (
          <Button
            variant="text"
            title="Rename or delete"
            onPress={() => router.push({ pathname: "/items/edit/[id]", params: { id } })}
          />
        ) : (
          <Hint>
            {shown.sync === "needs-attention"
              ? "The server couldn't add this Item. It needs attention."
              : "Not yet synced. You can log Sessions now; rate it and set its Attributes once it has synced."}
          </Hint>
        )}
      </View>
      {level && synced && item.data ? (
        <ItemValueSummary
          // Counts the Sessions logged on the phone that haven't synced yet.
          value={itemValueShown(id, userId, item.data.valueInput, changes)}
          scale={level.overallVerdict.scale}
          source={collection.data.itemValueSource}
        />
      ) : null}
      {level && synced && item.data ? (
        <Section title="Overall Rating">
          <OverallRatingControl
            itemId={id}
            levelId={levelId}
            verdict={level.overallVerdict}
            overallRating={item.data.overallRating}
            visibleIds={visibleIds}
          />
        </Section>
      ) : null}
      <SessionHistory
        itemId={id}
        synced={synced}
        sessionCount={shown.sessionCount}
        lastSessionOn={shown.lastSessionOn}
      />
      {level && synced && item.data ? (
        <Section title="Attributes">
          <ItemAttributes itemId={id} levelId={levelId} values={item.data.attributes}
            visibleIds={visibleIds}
            onDraftsChange={setDrafts}
          />
        </Section>
      ) : null}
      {childLevel ? (
        <AddItem
          collectionId={collection.data.id}
          level={childLevel}
          parentId={id}
          breadcrumb={[...breadcrumb, { id, name, levelId }]}
        />
      ) : null}
    </>
  );

  if (!childLevel) return <Screen>{header}</Screen>;
  return (
    <ItemList
      collectionId={collection.data.id}
      parentId={id}
      parentSynced={synced}
      scale={childLevel.overallVerdict.scale}
      emptyText={`No ${childLevel.name} yet.`}
      header={header}
    />
  );
}

// One step up the breadcrumb, at least 44pt tall.
function CrumbLink({ title, ...props }: { title: string } & Omit<ComponentProps<typeof Pressable>, "children">) {
  return (
    <Pressable
      accessibilityRole="link"
      {...props}
      style={{ minHeight: spacing["touch-target-min"], justifyContent: "center" }}
    >
      <Text variant="ui" tone="ink-muted" style={{ textDecorationLine: "underline" }}>
        {title}
      </Text>
    </Pressable>
  );
}
