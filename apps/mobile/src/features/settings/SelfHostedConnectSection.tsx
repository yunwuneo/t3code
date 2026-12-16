import { clerkFrontendApiHostnameFromPublishableKey } from "@t3tools/shared/relayAuth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Alert, Pressable, Text, TextInput, View } from "react-native";

import { deactivateCloudRelayAccount } from "../cloud/cloudAccountService";
import {
  readMobileRuntimeConnectConfig,
  resolveCloudPublicConfig,
  saveMobileRuntimeConnectConfig,
} from "../cloud/publicConfig";

function parseClerkHost(publishableKey: string): string | null {
  const trimmed = publishableKey.trim();
  if (!trimmed) return null;
  try {
    return clerkFrontendApiHostnameFromPublishableKey(trimmed);
  } catch {
    return null;
  }
}

export function SelfHostedConnectSection() {
  const gt = useGT();
  const initialStored = readMobileRuntimeConnectConfig();
  const initialEffective = resolveCloudPublicConfig();

  const [relayUrl, setRelayUrl] = useState(
    initialStored?.relayUrl ?? initialEffective.relay.url ?? "",
  );
  const [clerkPublishableKey, setClerkPublishableKey] = useState(
    initialStored?.clerkPublishableKey ?? initialEffective.clerk.publishableKey ?? "",
  );
  const [clerkJwtTemplate, setClerkJwtTemplate] = useState(
    initialStored?.clerkJwtTemplate ?? initialEffective.clerk.jwtTemplate ?? "t3-relay",
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const resolvedClerkHost = parseClerkHost(clerkPublishableKey);

  async function handleSave() {
    setError(null);
    const nextRelay = relayUrl.trim();
    const nextKey = clerkPublishableKey.trim();
    const nextTemplate = clerkJwtTemplate.trim();

    if (!nextRelay && !nextKey) {
      await handleClear();
      return;
    }

    const normalizedRelay = normalizeSecureRelayUrl(nextRelay);
    if (!normalizedRelay) {
      setError(gt`Relay URL must be a valid https:// origin.`);
      return;
    }
    if (!parseClerkHost(nextKey)) {
      setError(gt`Clerk Publishable Key is invalid (expected pk_live_... or pk_test_...).`);
      return;
    }
    if (!nextTemplate) {
      setError(gt`Clerk JWT Template is required (default: t3-relay).`);
      return;
    }

    setSaving(true);
    try {
      await saveMobileRuntimeConnectConfig({
        relayUrl: normalizedRelay,
        clerkPublishableKey: nextKey,
        clerkJwtTemplate: nextTemplate,
      });
      deactivateCloudRelayAccount();
      Alert.alert(
        gt`Connect configuration saved`,
        gt`Close and reopen the app to apply the new self-hosted Clerk and Relay settings.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Failed to save Connect configuration.`);
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    setError(null);
    setSaving(true);
    try {
      await saveMobileRuntimeConnectConfig(null);
      deactivateCloudRelayAccount();
      setRelayUrl("");
      setClerkPublishableKey("");
      setClerkJwtTemplate("t3-relay");
      Alert.alert(
        gt`Connect configuration cleared`,
        gt`Close and reopen the app to switch back to local-only mode.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Failed to clear Connect configuration.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <View collapsable={false} className="mt-6 gap-3">
      <View className="px-1">
        <Text className="text-sm font-t3-bold uppercase text-foreground-muted">
          <T>Self-hosted T3 Connect</T>
        </Text>
        <Text className="mt-1 text-xs text-foreground-muted">
          <T>
            Configure your own Clerk instance and T3 Relay at runtime. Leave empty for local-only
            mode.
          </T>
        </Text>
      </View>

      <View className="gap-3 rounded-2xl border border-border bg-surface p-4">
        <View className="gap-1">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Relay URL</T>
          </Text>
          <TextInput
            value={relayUrl}
            onChangeText={setRelayUrl}
            placeholder="https://relay.example.com"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!saving}
            className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          />
        </View>

        <View className="gap-1">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Clerk Publishable Key</T>
          </Text>
          <TextInput
            value={clerkPublishableKey}
            onChangeText={setClerkPublishableKey}
            placeholder={gt`pk_live_... or pk_test_...`}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!saving}
            className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          />
          {resolvedClerkHost ? (
            <Text className="text-xs text-foreground-muted">
              <T>
                Clerk Frontend API: <Var>{resolvedClerkHost}</Var>
              </T>
            </Text>
          ) : null}
        </View>

        <View className="gap-1">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Clerk JWT Template</T>
          </Text>
          <TextInput
            value={clerkJwtTemplate}
            onChangeText={setClerkJwtTemplate}
            placeholder="t3-relay"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!saving}
            className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          />
        </View>

        {error ? <Text className="text-xs text-destructive">{error}</Text> : null}

        <View className="flex-row gap-2 pt-1">
          <Pressable
            onPress={() => void handleSave()}
            disabled={saving}
            className="flex-1 items-center rounded-xl bg-accent px-4 py-2.5"
          >
            <Text className="text-sm font-t3-semibold text-accent-foreground">
              <T>Save</T>
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void handleClear()}
            disabled={saving}
            className="items-center rounded-xl border border-border px-4 py-2.5"
          >
            <Text className="text-sm font-t3-medium text-foreground">
              <T>Clear</T>
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
