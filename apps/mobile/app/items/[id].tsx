import { isDefinedError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { Link, Stack, useLocalSearchParams, useRouter } from "expo-router";
import { type ComponentProps, Fragment, useState } from "react";
import { Pressable, View } from "react-native";
import { ItemAttributes } from "@/components/attributes";
import { AddItem, ItemList, ItemValueSummary } from "@/components/items";
import { Button, ErrorText, Loading, Screen, Section, Text } from "@/components/ui";
import { OverallRatingControl } from "@/components/overall-rating";
import { SessionHistory } from "@/components/sessions";
import { orpc } from "@/lib/api";
import type { ValueDraft } from "@/lib/attribute";
import { isUnavailableOffline } from "@/lib/query-cache";
import { visibleFieldsWithDrafts } from "@/lib/visibility";
import { spacing } from "@/theme";

// An Item: its breadcrumb (Collection, then ancestors from the top Level),
// its child Items, and adding a child unless it's at the deepest Level.
export default function ItemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const item = useQuery(orpc.item.get.queryOptions({ input: { id } }));
  const collectionId = item.data?.collectionId;
  const collection = useQuery({
    ...orpc.collection.get.queryOptions({ input: { id: collectionId ?? "" } }),
    enabled: collectionId !== undefined,
  });

  // The Attributes as being edited, so conditional fields follow them live.
  const [drafts, setDrafts] = useState<Record<string, ValueDraft>>({});
  const levelFields = useQuery({
    ...orpc.field.list.queryOptions({ input: { levelId: item.data?.levelId ?? "" } }),
    enabled: item.data !== undefined,
  });

  // A failed refresh leaves what was loaded before on screen.
  if ((item.error && !item.data) || (collection.error && !collection.data)) {
    const notFound = isDefinedError(item.error) && item.error.code === "NOT_FOUND";
    return (
      <Screen>
        <ErrorText>{notFound ? "This Item doesn't exist." : "Couldn't load this Item."}</ErrorText>
      </Screen>
    );
  }

  if (!item.data || !collection.data) {
    return (
      <Screen>
        <Loading offline={isUnavailableOffline(item, collection)} />
      </Screen>
    );
  }

  const { name, breadcrumb, levelId } = item.data;
  const { levels } = collection.data;
  const position = levels.findIndex((level) => level.id === levelId);
  const level = levels[position];
  // Undefined at the deepest Level, which can't have children.
  const childLevel = levels[position + 1];
  const visibleIds =
    level && levelFields.data
      ? new Set(
          visibleFieldsWithDrafts(levelFields.data, level.overallVerdict, item.data.attributes, drafts).map(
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
        <Button
          variant="text"
          title="Rename or delete"
          onPress={() => router.push({ pathname: "/items/edit/[id]", params: { id } })}
        />
      </View>
      {level ? (
        <ItemValueSummary
          value={item.data.value}
          scale={level.overallVerdict.scale}
          source={collection.data.itemValueSource}
        />
      ) : null}
      {level ? (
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
        sessionCount={item.data.sessionCount}
        lastSessionOn={item.data.lastSessionOn}
      />
      {level ? (
        <Section title="Attributes">
          <ItemAttributes itemId={id} levelId={levelId} values={item.data.attributes}
            visibleIds={visibleIds}
            onDraftsChange={setDrafts}
          />
        </Section>
      ) : null}
      {childLevel ? <AddItem collectionId={collection.data.id} level={childLevel} parentId={id} /> : null}
    </>
  );

  if (!childLevel) return <Screen>{header}</Screen>;
  return (
    <ItemList
      collectionId={collection.data.id}
      parentId={id}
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
