import { clerkFrontendApiHostnameFromPublishableKey } from "@t3tools/shared/relayAuth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { cleanUpManagedRelayAccount } from "~/cloud/managedAuth";
import {
  getStoredRuntimeConnectConfig,
  resolveCloudPublicConfig,
  saveRuntimeConnectConfig,
} from "~/cloud/publicConfig";
import { configuredHostedAppUrl } from "~/hostedPairing";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SettingsSection } from "./settingsLayout";

function parseClerkHost(publishableKey: string): string | null {
  const trimmed = publishableKey.trim();
  if (!trimmed) return null;
  try {
    return clerkFrontendApiHostnameFromPublishableKey(trimmed);
  } catch {
    return null;
  }
}

export function SelfHostedConnectSettings() {
  const gt = useGT();
  const initialStored = getStoredRuntimeConnectConfig();
  const initialEffective = resolveCloudPublicConfig();

  const [relayUrl, setRelayUrl] = useState(
    initialStored?.relayUrl ?? initialEffective.relayUrl ?? "",
  );
  const [clerkPublishableKey, setClerkPublishableKey] = useState(
    initialStored?.clerkPublishableKey ?? initialEffective.clerkPublishableKey ?? "",
  );
  const [clerkJwtTemplate, setClerkJwtTemplate] = useState(
    initialStored?.clerkJwtTemplate ?? initialEffective.clerkJwtTemplate ?? "t3-relay",
  );
  const [hostedAppUrl, setHostedAppUrl] = useState(
    initialStored?.hostedAppUrl ??
      (configuredHostedAppUrl() === "https://app.t3.codes" ? "" : configuredHostedAppUrl()),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const resolvedClerkHost = parseClerkHost(clerkPublishableKey);
  const isDesktop = typeof window !== "undefined" && window.desktopBridge !== undefined;

  async function handleSave() {
    setError(null);
    const nextRelay = relayUrl.trim();
    const nextKey = clerkPublishableKey.trim();
    const nextTemplate = clerkJwtTemplate.trim();
    const nextHosted = hostedAppUrl.trim();

    if (!nextRelay && !nextKey && !nextHosted) {
      await handleClear();
      return;
    }

    const normalizedRelay = normalizeSecureRelayUrl(nextRelay);
    if (!normalizedRelay) {
      setError(
        gt`Relay URL must be a valid https:// origin (for example https://relay.example.com).`,
      );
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
    if (nextHosted) {
      try {
        const parsed = new URL(nextHosted);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          setError(gt`Hosted App URL must start with https:// or http://.`);
          return;
        }
      } catch {
        setError(gt`Hosted App URL is not a valid URL.`);
        return;
      }
    }

    setSaving(true);
    try {
      await cleanUpManagedRelayAccount().catch(() => undefined);
      await saveRuntimeConnectConfig({
        relayUrl: normalizedRelay,
        clerkPublishableKey: nextKey,
        clerkJwtTemplate: nextTemplate,
        ...(nextHosted ? { hostedAppUrl: nextHosted } : {}),
      });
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
      await cleanUpManagedRelayAccount().catch(() => undefined);
      setRelayUrl("");
      setClerkPublishableKey("");
      setClerkJwtTemplate("t3-relay");
      setHostedAppUrl("");
      await saveRuntimeConnectConfig(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Failed to reset Connect configuration.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection
      id="self-hosted-connect"
      title={gt`Self-hosted T3 Connect`}
      description={
        isDesktop
          ? gt`Configure your own Clerk instance and T3 Relay at runtime. Leave empty to stay local-only. Saving restarts the app.`
          : gt`Configure your own Clerk instance and T3 Relay at runtime. Leave empty to stay local-only. Saving reloads the page.`
      }
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="self-hosted-relay-url">
            <T>Relay URL</T>
          </Label>
          <Input
            id="self-hosted-relay-url"
            type="url"
            placeholder="https://relay.example.com"
            value={relayUrl}
            onChange={(event) => setRelayUrl(event.target.value)}
            disabled={saving}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="self-hosted-clerk-key">
            <T>Clerk Publishable Key</T>
          </Label>
          <Input
            id="self-hosted-clerk-key"
            type="text"
            placeholder={gt`pk_live_... or pk_test_...`}
            value={clerkPublishableKey}
            onChange={(event) => setClerkPublishableKey(event.target.value)}
            disabled={saving}
          />
          {resolvedClerkHost ? (
            <p className="text-xs text-muted-foreground">
              <T>
                Clerk Frontend API: <Var>{resolvedClerkHost}</Var>
              </T>
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="self-hosted-clerk-template">
            <T>Clerk JWT Template</T>
          </Label>
          <Input
            id="self-hosted-clerk-template"
            type="text"
            placeholder="t3-relay"
            value={clerkJwtTemplate}
            onChange={(event) => setClerkJwtTemplate(event.target.value)}
            disabled={saving}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="self-hosted-app-url">
            <T>Hosted App URL (optional)</T>
          </Label>
          <Input
            id="self-hosted-app-url"
            type="url"
            placeholder="https://app.example.com"
            value={hostedAppUrl}
            onChange={(event) => setHostedAppUrl(event.target.value)}
            disabled={saving}
          />
        </div>

        {error ? <p className="text-xs text-destructive">{error}</p> : null}

        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => void handleSave()} disabled={saving}>
            {isDesktop ? <T>Save & restart</T> : <T>Save & reload</T>}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void handleClear()} disabled={saving}>
            <T>Clear / local-only</T>
          </Button>
        </div>
      </div>
    </SettingsSection>
  );
}
