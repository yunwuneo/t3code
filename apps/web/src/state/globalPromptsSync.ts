import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type GlobalPromptRule,
} from "@t3tools/contracts";
import {
  areGlobalPromptRuleListsEqual,
  mergeGlobalPromptRules,
  visibleGlobalPromptRules,
} from "@t3tools/shared/globalPrompts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

export interface GlobalPromptEnvironmentState {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isConnected: boolean;
  readonly canWrite: boolean;
  readonly generation: number;
  readonly rules: readonly GlobalPromptRule[] | null;
}

export interface GlobalPromptSyncSummary {
  readonly environments: readonly GlobalPromptEnvironmentState[];
  readonly eligibleOnline: readonly GlobalPromptEnvironmentState[];
  readonly offlineEnvironments: readonly GlobalPromptEnvironmentState[];
  readonly readOnlyOnline: readonly GlobalPromptEnvironmentState[];
  readonly mergedRules: readonly GlobalPromptRule[];
  readonly visibleRules: readonly GlobalPromptRule[];
  readonly staleEnvironmentIds: readonly EnvironmentId[];
}

export const globalPromptEnvironmentsAtom = Atom.make(
  (get): readonly GlobalPromptEnvironmentState[] => {
    const presentations = get(environmentPresentations.presentationsAtom);
    const entries: GlobalPromptEnvironmentState[] = [];
    for (const [environmentId, presentation] of presentations) {
      const isConnected = presentation.connection.phase === "connected";
      const settings = isConnected ? get(serverEnvironment.settingsValueAtom(environmentId)) : null;
      const canWrite =
        isConnected &&
        sessionHasScope(
          get(environmentSession.sessionStateAtom(environmentId)),
          AuthSettingsWriteScope,
        );
      const generation = Option.match(
        AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
        {
          onNone: () => 0,
          onSome: (connection) => connection.generation,
        },
      );
      entries.push({
        environmentId,
        label: presentation.entry.target.label,
        isConnected,
        canWrite,
        generation,
        rules: settings?.globalPrompts ?? null,
      });
    }
    return entries;
  },
).pipe(Atom.withLabel("web-global-prompts:environments"));

export const globalPromptSyncSummaryAtom = Atom.make((get): GlobalPromptSyncSummary => {
  const environments = get(globalPromptEnvironmentsAtom);
  const eligibleOnline = environments.filter(
    (environment) => environment.isConnected && environment.canWrite && environment.rules !== null,
  );
  const offlineEnvironments = environments.filter((environment) => !environment.isConnected);
  const readOnlyOnline = environments.filter(
    (environment) => environment.isConnected && !environment.canWrite,
  );
  const mergedRules =
    eligibleOnline.length === 0
      ? []
      : mergeGlobalPromptRules(eligibleOnline.map((environment) => environment.rules!));
  const visibleRules = visibleGlobalPromptRules(mergedRules);
  const staleEnvironmentIds =
    eligibleOnline.length < 2
      ? []
      : eligibleOnline
          .filter((environment) => !areGlobalPromptRuleListsEqual(environment.rules!, mergedRules))
          .map((environment) => environment.environmentId);
  return {
    environments,
    eligibleOnline,
    offlineEnvironments,
    readOnlyOnline,
    mergedRules,
    visibleRules,
    staleEnvironmentIds,
  };
}).pipe(Atom.withLabel("web-global-prompts:sync-summary"));

export function useGlobalPromptSyncSummary(): GlobalPromptSyncSummary {
  return useAtomValue(globalPromptSyncSummaryAtom);
}

const inFlightSignatureByEnvironment = new Map<EnvironmentId, string>();
const failedSyncByEnvironment = new Map<
  EnvironmentId,
  { readonly signature: string; readonly generation: number }
>();

function reconcileOnlineGlobalPrompts(force = false): void {
  const summary = appAtomRegistry.get(globalPromptSyncSummaryAtom);
  if (summary.eligibleOnline.length < 2 || summary.staleEnvironmentIds.length === 0) return;

  const signature = JSON.stringify(summary.mergedRules);
  const staleSet = new Set(summary.staleEnvironmentIds);

  for (const environment of summary.eligibleOnline) {
    if (!staleSet.has(environment.environmentId)) continue;
    if (inFlightSignatureByEnvironment.get(environment.environmentId) === signature) continue;
    if (!force) {
      const failed = failedSyncByEnvironment.get(environment.environmentId);
      if (failed?.signature === signature && failed.generation === environment.generation) {
        continue;
      }
    }
    inFlightSignatureByEnvironment.set(environment.environmentId, signature);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId: environment.environmentId,
        input: { patch: { globalPrompts: [...summary.mergedRules] } },
      },
      { reportFailure: false },
    ).then((outcome) => {
      if (inFlightSignatureByEnvironment.get(environment.environmentId) === signature) {
        inFlightSignatureByEnvironment.delete(environment.environmentId);
      }
      if (outcome._tag === "Success") {
        failedSyncByEnvironment.delete(environment.environmentId);
      } else {
        failedSyncByEnvironment.set(environment.environmentId, {
          signature,
          generation: environment.generation,
        });
      }
    });
  }
}

export function triggerGlobalPromptsPeerSync(): void {
  reconcileOnlineGlobalPrompts(true);
}

/**
 * Reconciles global prompt rules peer-to-peer across all connected writable environments
 * without storing prompt data in the cloud. Offline devices catch up on reconnect.
 */
export function startGlobalPromptsPeerSync(): () => void {
  const unsubscribe = appAtomRegistry.subscribe(globalPromptSyncSummaryAtom, () => {
    reconcileOnlineGlobalPrompts(false);
  });
  reconcileOnlineGlobalPrompts(false);
  return () => {
    unsubscribe();
    inFlightSignatureByEnvironment.clear();
    failedSyncByEnvironment.clear();
  };
}

export interface PersistGlobalPromptsResult {
  readonly savedCount: number;
  readonly failedLabels: readonly string[];
}

export async function persistGlobalPromptsToOnlineEnvironments(
  nextRules: readonly GlobalPromptRule[],
): Promise<PersistGlobalPromptsResult> {
  const summary = appAtomRegistry.get(globalPromptSyncSummaryAtom);
  const merged = mergeGlobalPromptRules([summary.mergedRules, nextRules]);
  const targets = summary.eligibleOnline;
  if (targets.length === 0) {
    return { savedCount: 0, failedLabels: [] };
  }

  const outcomes = await Promise.all(
    targets.map(async (environment) => {
      const outcome = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        {
          environmentId: environment.environmentId,
          input: { patch: { globalPrompts: [...merged] } },
        },
        { reportFailure: false },
      );
      return { environment, ok: outcome._tag === "Success" };
    }),
  );

  let savedCount = 0;
  const failedLabels: string[] = [];
  for (const result of outcomes) {
    if (result.ok) {
      savedCount += 1;
      failedSyncByEnvironment.delete(result.environment.environmentId);
    } else {
      failedLabels.push(result.environment.label);
    }
  }
  return { savedCount, failedLabels };
}
