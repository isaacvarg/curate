import { type Guest, type Session, type SessionParticipantInput, sessionFormFields, visibleFields } from "@repo/shared";
import { useQuery } from "@tanstack/react-query";
import { uuid } from "expo";
import { Link, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { GuestPicker } from "@/components/guest-picker";
import { ConfirmDelete } from "@/components/manage";
import { ParticipantCard } from "@/components/participants";
import { useShownItem } from "@/components/items";
import { SyncStatus, syncBadge, useSync, useSyncChanges } from "@/components/sync";
import {
  Button,
  DateInput,
  EmptyText,
  ErrorText,
  Hint,
  ListRow,
  Loading,
  MultipleChoice,
  Section,
  Text,
  TextField,
} from "@/components/ui";
import { orpc } from "@/lib/api";
import { formatIsoDate, parseIsoDate } from "@/lib/attribute";
import { authClient } from "@/lib/auth-client";
import { isUnavailableOffline } from "@/lib/query-cache";
import {
  describeSessionCount,
  describeSessionIssues,
  formatSessionTime,
  guestIdsIn,
  guestParticipant,
  isLoggingUser,
  loggingUserParticipant,
  parseSessionTime,
  type SessionDraft,
  shownSessionOf,
  toSessionSave,
} from "@/lib/session";
import { guestsShown, itemsShown, sessionsShown } from "@/lib/sync";
import { spacing } from "@/theme";

// "19 Dec 2026, 19:30" in the phone's own format, or the day alone.
export function describeWhen(session: Pick<Session, "occurredOn" | "occurredAt">): string {
  const day = parseIsoDate(session.occurredOn);
  if (!day) return session.occurredOn;
  const date = day.toLocaleDateString(undefined, { dateStyle: "medium" });
  const time = parseSessionTime(session.occurredAt, day);
  return time ? `${date}, ${time.toLocaleTimeString(undefined, { timeStyle: "short" })}` : date;
}

// A Session's history row under `itemId`: what else was used, or, for one
// where this Item was only used, the Item it was a Session of.
function describeRow(session: Session, itemId: string): string | undefined {
  const parts: string[] = [];
  if (session.item.id !== itemId) parts.push(`With ${session.item.name}`);
  else if (session.usedItems.length > 0) parts.push(`With ${session.usedItems.map((item) => item.name).join(", ")}`);
  const firstLine = session.notes.split("\n")[0];
  if (firstLine) parts.push(firstLine);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

// An Item's Sessions: how many and when last, the button to log one, and
// the history newest first. A child Item's history includes its parent's
// Sessions it was used in. Changes still waiting to sync show at once, with
// a badge, and count. `synced` is false for an Item the server doesn't have
// yet: it has no Sessions there, only those waiting to sync.
export function SessionHistory({
  itemId,
  synced = true,
  sessionCount,
  lastSessionOn,
}: {
  itemId: string;
  synced?: boolean;
  sessionCount: number;
  lastSessionOn: string | null;
}) {
  const router = useRouter();
  const sessions = useQuery({ ...orpc.session.listForItem.queryOptions({ input: { itemId } }), enabled: synced });
  const changes = useSyncChanges();
  const list = synced ? sessions.data : [];
  const shown = list ? sessionsShown(itemId, list, changes) : undefined;
  // The history holds every Session the count does, so with it loaded both
  // come from it and include what's waiting to sync.
  const count = shown ? shown.length : sessionCount;
  const lastOn = shown ? (shown[0]?.occurredOn ?? null) : lastSessionOn;
  const last = lastOn ? parseIsoDate(lastOn) : null;

  return (
    <Section title="Sessions">
      <Text variant="ui" tone="ink-muted">
        {describeSessionCount(count)}
        {last ? ` · last ${last.toLocaleDateString(undefined, { dateStyle: "medium" })}` : ""}
      </Text>
      <SyncStatus />
      <Button title="Log Session" onPress={() => router.push({ pathname: "/sessions/new", params: { itemId } })} />
      {!shown ? (
        sessions.error ? (
          <ErrorText>Couldn't load the Sessions.</ErrorText>
        ) : (
          <Loading offline={isUnavailableOffline(sessions)} />
        )
      ) : shown.length === 0 ? null : (
        <View>
          {shown.map((session, index) => (
            <Link key={session.id} href={{ pathname: "/sessions/[id]", params: { id: session.id } }} asChild>
              <ListRow
                title={describeWhen(session)}
                subtitle={describeRow(session, itemId)}
                badge={syncBadge(session.sync)}
                first={index === 0}
                last={index === shown.length - 1}
              />
            </Link>
          ))}
        </View>
      )}
    </Section>
  );
}

const noGuests: Guest[] = [];

// Logs a new Session (`isNew`) or edits one, from `revision`, keeping when it
// was first logged (`loggedAt`; now, for a new one). Each save is
// checked on the phone with the shared rules, then queued to send the whole
// Session under its phone-generated `id`: it shows at once, with or without a
// connection. `userId` is the signed-in User, the logger: the only User who can
// take part in this slice, alongside any of their Guests.
export function SessionEditor({
  id,
  itemId,
  userId,
  initial,
  isNew,
  revision = 0,
  loggedAt,
}: {
  id: string;
  itemId: string;
  userId: string;
  initial: SessionDraft;
  isNew: boolean;
  revision?: number;
  loggedAt?: string;
}) {
  const router = useRouter();
  const sync = useSync();
  const userName = authClient.useSession().data?.user.name ?? "";
  const [issues, setIssues] = useState<string[]>([]);
  const [draft, setDraft] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const changes = useSyncChanges();
  // The Item, which may have been added on the phone and not be synced yet.
  const { item: shownItem, query: item } = useShownItem(itemId);
  const collectionId = shownItem?.collectionId;
  const serverHasChildren = (shownItem?.childCount ?? 0) > 0;
  const children = useQuery({
    ...orpc.item.list.queryOptions({ input: { collectionId: collectionId ?? "", parentId: itemId } }),
    enabled: collectionId !== undefined && serverHasChildren,
  });
  // The Level's Session form, with only the fields that show for this Item
  // (item.get lists those).
  const collection = useQuery({
    ...orpc.collection.get.queryOptions({ input: { id: collectionId ?? "" } }),
    enabled: collectionId !== undefined,
  });
  // All of the Level's fields, hidden ones too: the shared rules check
  // visibility from them (item.get lists only the visible ones).
  const levelFields = useQuery({
    ...orpc.field.list.queryOptions({ input: { levelId: shownItem?.levelId ?? "" } }),
    enabled: shownItem !== undefined,
  });
  const level = collection.data?.levels.find((candidate) => candidate.id === shownItem?.levelId);
  // An Item not yet synced has no Attributes, so its fields are those that
  // show with none set.
  const itemFields =
    shownItem?.fields ??
    (shownItem && level && levelFields.data
      ? visibleFields({ fields: levelFields.data, verdict: level.overallVerdict }, { attributes: {}, ratings: {} })
      : undefined);
  const form = level && itemFields ? sessionFormFields(level, itemFields) : undefined;
  const visibleFieldIds = useMemo(() => new Set(itemFields?.map((field) => field.id)), [itemFields]);
  // For each Guest Participant's name, and the logger's Guest ids the shared
  // rules check Guest Participants against: those the server sent, and those
  // added on the phone and not yet synced. With the list never loaded and the
  // phone offline, only the latter.
  const guests = useQuery(orpc.guest.list.queryOptions());
  const serverGuests = guests.data ?? (isUnavailableOffline(guests) ? noGuests : undefined);
  const shownGuests = useMemo(
    () => (serverGuests ? guestsShown(serverGuests, changes) : undefined),
    [serverGuests, changes],
  );
  const guestNames = useMemo(() => new Map(shownGuests?.map((guest) => [guest.id, guest.name])), [shownGuests]);
  // Everything the phone checks a save against, from what's been loaded or
  // cached, with the children added on the phone (they can be marked used).
  const serverChildren = serverHasChildren ? children.data : [];
  const childItems =
    serverChildren && collectionId !== undefined ? itemsShown(collectionId, itemId, serverChildren, changes) : undefined;
  const hasChildren = serverHasChildren || (childItems?.length ?? 0) > 0;
  const hasGuests = draft.participants.some((p) => p.person.type === "guest");
  const guestList = hasGuests ? shownGuests : [];
  const ready =
    form !== undefined &&
    levelFields.data !== undefined &&
    childItems !== undefined &&
    guestList !== undefined &&
    sync !== undefined;

  async function save() {
    if (!sync || !shownItem || !level || !levelFields.data || !childItems || !guestList) return;
    const input = toSessionSave(id, itemId, draft, visibleFieldIds);
    const result = await sync.saveSession(input, {
      shown: shownSessionOf(input, {
        item: shownItem,
        children: childItems,
        logger: { id: userId, name: userName },
        guests: guestList,
        revision,
        loggedAt: loggedAt ?? new Date().toISOString(),
      }),
      context: {
        childItemIds: childItems.map((child) => child.id),
        loggerId: userId,
        level,
        fields: levelFields.data,
        attributes: shownItem.attributes,
        guestIds: guestList.map((guest) => guest.id),
      },
    });
    if (result.success) router.back();
    else setIssues(describeSessionIssues(result.issues, levelFields.data));
  }

  async function remove() {
    if (!sync) return;
    await sync.deleteSession(id);
    router.back();
  }

  const day = parseIsoDate(draft.occurredOn) ?? new Date();
  const time = parseSessionTime(draft.occurredAt, day);
  const update = (change: Partial<SessionDraft>) => setDraft((current) => ({ ...current, ...change }));
  const updateParticipant = (participant: SessionParticipantInput) =>
    setDraft((current) => ({
      ...current,
      participants: current.participants.map((p) => (p.id === participant.id ? participant : p)),
    }));
  const removeParticipant = (participantId: string) =>
    setDraft((current) => ({ ...current, participants: current.participants.filter((p) => p.id !== participantId) }));
  const loggerTakesPart = draft.participants.some((p) => isLoggingUser(p, userId));
  const addGuest = (guestId: string) =>
    setDraft((current) => ({ ...current, participants: [...current.participants, guestParticipant(uuid.v4(), guestId)] }));

  return (
    <>
      {shownItem ? (
        <Text variant="heading" accessibilityRole="header">
          {shownItem.name}
        </Text>
      ) : null}
      <Section title="When">
        <DateInput
          label="Date"
          value={day}
          maximumDate={new Date()}
          onChange={(date) => update({ occurredOn: formatIsoDate(date) })}
        />
        <DateInput
          label="Time"
          mode="time"
          value={time}
          placeholder="No time"
          onChange={(date) => update({ occurredAt: formatSessionTime(date) })}
        />
        {draft.occurredAt !== null ? (
          <Button
            variant="text"
            title="No time"
            onPress={() => update({ occurredAt: null })}
            style={{ alignSelf: "flex-start" }}
          />
        ) : null}
      </Section>
      {hasChildren ? (
        <Section title="Used">
          {childItems ? (
            childItems.length > 0 ? (
              <MultipleChoice
                label="Used"
                options={childItems.map((child) => ({ value: child.id, label: child.name }))}
                values={draft.usedItemIds}
                onChange={(usedItemIds) => update({ usedItemIds })}
              />
            ) : (
              <EmptyText>Nothing to mark as used.</EmptyText>
            )
          ) : children.error ? (
            <ErrorText>Couldn't load what could be used.</ErrorText>
          ) : (
            <Loading offline={isUnavailableOffline(children)} />
          )}
          <Hint>Mark what you used alongside it. It counts toward their Sessions too.</Hint>
        </Section>
      ) : null}
      <Section title="Participants">
        {form ? (
          <>
            {draft.participants.map((participant) => {
              const logger = isLoggingUser(participant, userId);
              const title = logger
                ? "You"
                : participant.person.type === "guest"
                  ? (guestNames.get(participant.person.guestId) ?? "Guest")
                  : "Participant";
              return (
                <ParticipantCard
                  key={participant.id}
                  title={title}
                  participant={participant}
                  form={form}
                  onChange={updateParticipant}
                  onRemove={() => removeParticipant(participant.id)}
                  removeTitle={logger ? "Remove yourself" : `Remove ${title}`}
                />
              );
            })}
            {loggerTakesPart ? null : (
              <>
                <Button
                  variant="secondary"
                  title="Add yourself"
                  onPress={() =>
                    update({
                      participants: [...draft.participants, loggingUserParticipant({ participantId: uuid.v4(), userId })],
                    })
                  }
                />
                <Hint>Leave yourself out when you weren't there, such as a game your kids played.</Hint>
              </>
            )}
            <GuestPicker taking={guestIdsIn(draft)} onAdd={addGuest} />
          </>
        ) : (item.error && !shownItem) || (collection.error && !collection.data) || (levelFields.error && !levelFields.data) ? (
          <ErrorText>Couldn't load the Session form.</ErrorText>
        ) : (
          <Loading offline={isUnavailableOffline(item, collection, levelFields)} />
        )}
      </Section>
      <Section title="Notes">
        <TextField
          accessibilityLabel="Session notes"
          placeholder="Played at the cabin"
          multiline
          value={draft.notes}
          onChangeText={(notes) => update({ notes })}
        />
      </Section>
      <View style={{ gap: spacing.sm }}>
        {issues.map((issue) => (
          <ErrorText key={issue}>{issue}</ErrorText>
        ))}
        <Button
          title={isNew ? "Log Session" : "Save Session"}
          // Saving needs the form and fields, to check the Session and know
          // which values are hidden for this Item.
          disabled={!ready}
          onPress={() => void save()}
        />
      </View>
      {isNew ? null : (
        <ConfirmDelete
          title="Delete this Session"
          open={confirming}
          onOpen={() => setConfirming(true)}
          onCancel={() => setConfirming(false)}
          description="It goes from this Item's history and from the history of anything used in it."
          deleting={false}
          error={null}
          onConfirm={() => void remove()}
        />
      )}
    </>
  );
}
