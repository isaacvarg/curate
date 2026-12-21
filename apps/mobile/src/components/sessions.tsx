import { type Session, type SessionParticipantInput, sessionFormFields } from "@repo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { uuid } from "expo";
import { Link, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { GuestPicker } from "@/components/guest-picker";
import { ConfirmDelete } from "@/components/manage";
import { ParticipantCard } from "@/components/participants";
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
import { orpc, queryClient } from "@/lib/api";
import { formatIsoDate, parseIsoDate } from "@/lib/attribute";
import { errorMessage } from "@/lib/errors";
import { isUnavailableOffline } from "@/lib/query-cache";
import {
  describeSessionCount,
  formatSessionTime,
  guestIdsIn,
  guestParticipant,
  isLogger,
  loggerParticipant,
  parseSessionTime,
  type SessionDraft,
  toSessionSave,
} from "@/lib/session";
import { spacing } from "@/theme";

// "19 Dec 2026, 19:30" in the phone's own format, or the day alone.
function describeWhen(session: Pick<Session, "occurredOn" | "occurredAt">): string {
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
// Sessions it was used in.
export function SessionHistory({
  itemId,
  sessionCount,
  lastSessionOn,
}: {
  itemId: string;
  sessionCount: number;
  lastSessionOn: string | null;
}) {
  const router = useRouter();
  const sessions = useQuery(orpc.session.listForItem.queryOptions({ input: { itemId } }));
  const last = lastSessionOn ? parseIsoDate(lastSessionOn) : null;

  return (
    <Section title="Sessions">
      <Text variant="ui" tone="ink-muted">
        {describeSessionCount(sessionCount)}
        {last ? ` · last ${last.toLocaleDateString(undefined, { dateStyle: "medium" })}` : ""}
      </Text>
      <Button title="Log Session" onPress={() => router.push({ pathname: "/sessions/new", params: { itemId } })} />
      {!sessions.data ? (
        sessions.error ? (
          <ErrorText>Couldn't load the Sessions.</ErrorText>
        ) : (
          <Loading offline={isUnavailableOffline(sessions)} />
        )
      ) : sessions.data.length === 0 ? null : (
        <View>
          {sessions.data.map((session, index) => (
            <Link key={session.id} href={{ pathname: "/sessions/[id]", params: { id: session.id } }} asChild>
              <ListRow
                title={describeWhen(session)}
                subtitle={describeRow(session, itemId)}
                first={index === 0}
                last={index === (sessions.data?.length ?? 0) - 1}
              />
            </Link>
          ))}
        </View>
      )}
    </Section>
  );
}

// After a Session is saved or deleted: every history and count may change,
// on its Item and on the children it used.
async function refreshAfterSessionChange() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: orpc.session.key() }),
    queryClient.invalidateQueries({ queryKey: orpc.item.key() }),
  ]);
}

// Logs a new Session (`isNew`) or edits one. Each save sends the whole
// Session under its phone-generated `id`. `userId` is the signed-in User, the
// logger: the only User who can take part in this slice, alongside any of
// their Guests.
export function SessionEditor({
  id,
  itemId,
  userId,
  initial,
  isNew,
}: {
  id: string;
  itemId: string;
  userId: string;
  initial: SessionDraft;
  isNew: boolean;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const item = useQuery(orpc.item.get.queryOptions({ input: { id: itemId } }));
  const hasChildren = (item.data?.childCount ?? 0) > 0;
  const children = useQuery({
    ...orpc.item.list.queryOptions({ input: { collectionId: item.data?.collectionId ?? "", parentId: itemId } }),
    enabled: item.data !== undefined && hasChildren,
  });
  // The Level's Session form, with only the fields that show for this Item
  // (item.get lists those).
  const collection = useQuery({
    ...orpc.collection.get.queryOptions({ input: { id: item.data?.collectionId ?? "" } }),
    enabled: item.data !== undefined,
  });
  const level = collection.data?.levels.find((candidate) => candidate.id === item.data?.levelId);
  const form = level && item.data ? sessionFormFields(level, item.data.fields) : undefined;
  const visibleFieldIds = useMemo(() => new Set(item.data?.fields.map((field) => field.id)), [item.data]);
  // For each Guest Participant's name.
  const guests = useQuery(orpc.guest.list.queryOptions());
  const guestNames = useMemo(() => new Map(guests.data?.map((guest) => [guest.id, guest.name])), [guests.data]);

  const save = useMutation(
    orpc.session.save.mutationOptions({
      onSuccess: async () => {
        router.back();
        await refreshAfterSessionChange();
      },
    }),
  );
  const remove = useMutation(
    orpc.session.delete.mutationOptions({
      onSuccess: async () => {
        router.back();
        queryClient.removeQueries({ queryKey: orpc.session.get.key({ input: { id } }) });
        await refreshAfterSessionChange();
      },
    }),
  );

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
  const loggerTakesPart = draft.participants.some((p) => isLogger(p, userId));
  const addGuest = (guestId: string) =>
    setDraft((current) => ({ ...current, participants: [...current.participants, guestParticipant(uuid.v4(), guestId)] }));

  return (
    <>
      {item.data ? (
        <Text variant="heading" accessibilityRole="header">
          {item.data.name}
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
          {children.data ? (
            children.data.length > 0 ? (
              <MultipleChoice
                label="Used"
                options={children.data.map((child) => ({ value: child.id, label: child.name }))}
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
              const logger = isLogger(participant, userId);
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
                      participants: [...draft.participants, loggerParticipant({ participantId: uuid.v4(), userId })],
                    })
                  }
                />
                <Hint>Leave yourself out when you weren't there, such as a game your kids played.</Hint>
              </>
            )}
            <GuestPicker taking={guestIdsIn(draft)} onAdd={addGuest} />
          </>
        ) : (item.error && !item.data) || (collection.error && !collection.data) ? (
          <ErrorText>Couldn't load the Session form.</ErrorText>
        ) : (
          <Loading offline={isUnavailableOffline(item, collection)} />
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
        <ErrorText>{save.error ? errorMessage(save.error, { fallback: "Couldn't save the Session." }) : null}</ErrorText>
        <Button
          title={save.isPending ? "Saving…" : isNew ? "Log Session" : "Save Session"}
          // Saving needs the form, to know which values are hidden for this Item.
          disabled={save.isPending || !form}
          onPress={() => save.mutate(toSessionSave(id, itemId, draft, visibleFieldIds))}
        />
      </View>
      {isNew ? null : (
        <ConfirmDelete
          title="Delete this Session"
          open={confirming}
          onOpen={() => setConfirming(true)}
          onCancel={() => {
            setConfirming(false);
            remove.reset();
          }}
          description="It goes from this Item's history and from the history of anything used in it."
          deleting={remove.isPending}
          error={remove.error ? errorMessage(remove.error, { fallback: "Couldn't delete it." }) : null}
          onConfirm={() => remove.mutate({ id })}
        />
      )}
    </>
  );
}
