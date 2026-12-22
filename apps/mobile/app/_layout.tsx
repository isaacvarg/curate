import { product } from "@repo/shared/product";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { useFonts } from "expo-font";
import { Stack, ThemeProvider } from "expo-router";
import Storage from "expo-sqlite/kv-store";
import { StatusBar } from "expo-status-bar";
import { useMemo } from "react";
import { View } from "react-native";
import { SyncProvider } from "@/components/sync";
import { Loading, Text } from "@/components/ui";
import { queryClient } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { cachePersistOptions } from "@/lib/query-cache";
import { fontFiles, headerBackTitleStyle, headerTitleStyle, navigationTheme, useTheme } from "@/theme";

export default function RootLayout() {
  const { data: session, isPending } = authClient.useSession();
  const [fontsLoaded, fontError] = useFonts(fontFiles);
  const { dark, colors } = useTheme();
  // The query cache is kept on the phone for whoever is signed in. Signing out
  // or in as someone else throws the last user's away.
  const userId = session?.user.id ?? "";
  const persistOptions = useMemo(() => cachePersistOptions({ storage: Storage, userId }), [userId]);

  // Without the fonts the app still works in the system font, so a failed load doesn't block it.
  if (isPending || (!fontsLoaded && !fontError)) {
    return (
      <View style={{ flex: 1, justifyContent: "center", backgroundColor: colors.ground }}>
        <Loading />
      </View>
    );
  }

  const signedIn = Boolean(session);

  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      <SyncProvider userId={userId}>
        <ThemeProvider value={navigationTheme(dark)}>
          <StatusBar style="auto" />
          <Stack
            screenOptions={{
              headerShadowVisible: false,
              headerTitleStyle,
              headerBackTitleStyle,
              headerTintColor: colors.ink,
              contentStyle: { backgroundColor: colors.ground },
            }}
          >
            <Stack.Protected guard={signedIn}>
              <Stack.Screen
                name="index"
                options={{
                  title: "Collections",
                  // The wordmark is curate's only mark (DESIGN.md Identity).
                  headerTitle: () => (
                    <Text variant="wordmark" accessibilityRole="header">
                      {product.name}
                    </Text>
                  ),
                }}
              />
              <Stack.Screen name="collections/new" options={{ title: "New Collection" }} />
              <Stack.Screen name="collections/[id]" options={{ title: "" }} />
              <Stack.Screen name="collections/levels/[id]" options={{ title: "Level settings" }} />
              <Stack.Screen name="collections/edit/[id]" options={{ title: "Edit Collection" }} />
              <Stack.Screen name="browse/[id]" options={{ title: "" }} />
              <Stack.Screen name="fields/level/[id]" options={{ title: "Fields" }} />
              <Stack.Screen name="fields/new" options={{ title: "New Attribute" }} />
              <Stack.Screen name="fields/[id]" options={{ title: "Attribute" }} />
              <Stack.Screen name="items/[id]" options={{ title: "" }} />
              <Stack.Screen name="items/edit/[id]" options={{ title: "Edit Item" }} />
              <Stack.Screen name="sessions/new" options={{ title: "Log Session" }} />
              <Stack.Screen name="sessions/[id]" options={{ title: "Session" }} />
              <Stack.Screen name="guests/index" options={{ title: "Your Guests" }} />
              <Stack.Screen name="guests/[id]" options={{ title: "Guest" }} />
              <Stack.Screen name="needs-attention" options={{ title: "Needs attention" }} />
            </Stack.Protected>
            <Stack.Protected guard={!signedIn}>
              <Stack.Screen name="sign-in" options={{ title: "Sign in" }} />
              <Stack.Screen name="sign-up" options={{ title: "Create account" }} />
            </Stack.Protected>
          </Stack>
        </ThemeProvider>
      </SyncProvider>
    </PersistQueryClientProvider>
  );
}
