import { isDefinedError } from "@orpc/client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ConfirmDelete, RenameField } from "@/components/manage";
import { ErrorText, Hint, Loading, Screen, Section, SingleChoice } from "@/components/ui";
import { errorMessage } from "@/lib/errors";
import { orpc, queryClient } from "@/lib/api";
import { describeCollectionDelete } from "@/lib/delete-preview";
import { itemValueSourceChoices } from "@/lib/item-value";
import { isUnavailableOffline } from "@/lib/query-cache";

// Rename a Collection, choose which value represents its Items, or delete it
// after seeing how many Items and Overall Ratings go with it.
export default function EditCollection() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const collection = useQuery(orpc.collection.get.queryOptions({ input: { id } }));
  const [confirming, setConfirming] = useState(false);
  const preview = useQuery({ ...orpc.collection.deletePreview.queryOptions({ input: { id } }), enabled: confirming });

  const rename = useMutation(
    orpc.collection.rename.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.collection.key() }),
    }),
  );
  const setSource = useMutation(
    orpc.collection.setItemValueSource.mutationOptions({
      onSuccess: (updated) => {
        queryClient.setQueryData(orpc.collection.get.queryKey({ input: { id } }), updated);
        // Every Item's value may have changed.
        return queryClient.invalidateQueries({ queryKey: orpc.item.key() });
      },
    }),
  );
  const remove = useMutation(
    orpc.collection.delete.mutationOptions({
      onSuccess: async () => {
        router.dismissTo("/");
        queryClient.removeQueries({ queryKey: orpc.collection.get.key({ input: { id } }) });
        await queryClient.invalidateQueries({ queryKey: orpc.collection.key() });
      },
    }),
  );

  if (collection.error) {
    const notFound = isDefinedError(collection.error) && collection.error.code === "NOT_FOUND";
    return (
      <Screen>
        <ErrorText>{notFound ? "This Collection doesn't exist." : "Couldn't load this Collection."}</ErrorText>
      </Screen>
    );
  }

  if (!collection.data) {
    return (
      <Screen>
        <Loading offline={isUnavailableOffline(collection)} />
      </Screen>
    );
  }

  const { name, itemValueSource } = collection.data;
  // Shown as chosen while the change is on its way.
  const source = setSource.isPending ? setSource.variables.source : itemValueSource;
  const sourceChoice = itemValueSourceChoices.find((c) => c.value === source);

  return (
    <Screen>
      <RenameField
        key={name}
        name={name}
        saving={rename.isPending}
        error={
          rename.error ? errorMessage(rename.error, { fallback: "Couldn't rename it.", badRequest: "Give it a name." }) : null
        }
        onSave={(newName) => rename.mutate({ id, name: newName })}
      />
      <Section title="Item value">
        <Hint>Which value represents each Item in lists.</Hint>
        <SingleChoice
          label="Item value"
          options={itemValueSourceChoices.map((c) => ({ value: c.value, label: c.label }))}
          value={source}
          disabled={setSource.isPending}
          onChange={(next) => setSource.mutate({ id, source: next })}
        />
        {sourceChoice ? <Hint>{sourceChoice.description}</Hint> : null}
        <ErrorText>
          {setSource.error ? errorMessage(setSource.error, { fallback: "Couldn't change it." }) : null}
        </ErrorText>
      </Section>
      <ConfirmDelete
        title={`Delete ${name}`}
        open={confirming}
        onOpen={() => setConfirming(true)}
        onCancel={() => {
          setConfirming(false);
          remove.reset();
        }}
        description={preview.data ? describeCollectionDelete(preview.data) : null}
        deleting={remove.isPending}
        error={
          preview.error
            ? errorMessage(preview.error, { fallback: "Couldn't check what would be deleted." })
            : remove.error
              ? errorMessage(remove.error, { fallback: "Couldn't delete it." })
              : null
        }
        // The user has read the preview, so this is their confirmation.
        onConfirm={() => remove.mutate({ id, confirmed: true })}
      />
    </Screen>
  );
}
