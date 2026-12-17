import {
  GlobalPromptRuleId,
  type GlobalPromptRule,
  type GlobalPromptRuleScope,
} from "@t3tools/contracts";
import {
  deleteGlobalPromptRule,
  isLocalGlobalPromptProjectKey,
  resolveGlobalPromptProjectKey,
  SCRATCH_GLOBAL_PROMPT_PROJECT_KEY,
  upsertGlobalPromptRule,
} from "@t3tools/shared/globalPrompts";
import { part, plural, T, useGT, Var } from "gt-react";
import {
  BookTextIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  WifiIcon,
  WifiOffIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";

import { randomUUID } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import {
  persistGlobalPromptsToOnlineEnvironments,
  triggerGlobalPromptsPeerSync,
  useGlobalPromptSyncSummary,
} from "../../state/globalPromptsSync";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

interface LogicalProjectOption {
  readonly key: string;
  readonly label: string;
  readonly subtitle: string | null;
  readonly isLocalOnly: boolean;
  readonly isOfflineOnly: boolean;
}

function buildLogicalProjectOptions(
  projects: ReturnType<typeof useProjects>,
  selectedKeys: readonly string[],
  scratchLabel: string,
): readonly LogicalProjectOption[] {
  const byKey = new Map<string, LogicalProjectOption>();
  for (const project of projects) {
    const key = resolveGlobalPromptProjectKey({
      isScratch: project.isScratch,
      repositoryIdentity: project.repositoryIdentity,
      workspaceRoot: project.workspaceRoot,
    });
    if (byKey.has(key)) continue;
    const isLocalOnly = isLocalGlobalPromptProjectKey(key);
    const label = project.isScratch
      ? scratchLabel
      : (project.repositoryIdentity?.displayName ?? project.title);
    const subtitle = project.isScratch
      ? null
      : (project.repositoryIdentity?.canonicalKey ?? project.workspaceRoot);
    byKey.set(key, {
      key,
      label,
      subtitle,
      isLocalOnly,
      isOfflineOnly: false,
    });
  }

  for (const key of selectedKeys) {
    if (byKey.has(key)) continue;
    const isLocalOnly = isLocalGlobalPromptProjectKey(key);
    byKey.set(key, {
      key,
      label: key === SCRATCH_GLOBAL_PROMPT_PROJECT_KEY ? scratchLabel : key,
      subtitle: null,
      isLocalOnly,
      isOfflineOnly: key !== SCRATCH_GLOBAL_PROMPT_PROJECT_KEY,
    });
  }

  return [...byKey.values()].sort((left, right) => {
    if (left.key === SCRATCH_GLOBAL_PROMPT_PROJECT_KEY) return 1;
    if (right.key === SCRATCH_GLOBAL_PROMPT_PROJECT_KEY) return -1;
    return left.label.localeCompare(right.label);
  });
}

function createRuleId(): GlobalPromptRule["id"] {
  return GlobalPromptRuleId.make(randomUUID());
}

type EditorMode =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly rule: GlobalPromptRule };

export function GlobalPromptsSettingsPanel() {
  const gt = useGT();
  const summary = useGlobalPromptSyncSummary();
  const projects = useProjects();
  const [editorSession, setEditorSession] = useState<{
    readonly mode: EditorMode;
    readonly id: number;
  } | null>(null);
  const editorCounter = useRef(0);
  const [deletingRule, setDeletingRule] = useState<GlobalPromptRule | null>(null);
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);

  const canEdit = summary.eligibleOnline.length > 0;
  const openEditor = (mode: EditorMode) => {
    setEditorSession({ mode, id: ++editorCounter.current });
  };

  const persistWithFeedback = async (
    nextRules: readonly GlobalPromptRule[],
    successTitle: string,
  ): Promise<boolean> => {
    const result = await persistGlobalPromptsToOnlineEnvironments(nextRules);
    if (result.savedCount === 0) {
      toastManager.add({
        type: "error",
        title: gt`Could not save global prompts`,
        description: gt`Connect an environment with settings permission to save changes.`,
      });
      return false;
    }
    if (result.failedLabels.length > 0) {
      toastManager.add({
        type: "warning",
        title: successTitle,
        description: gt`Failed to sync to: ${{ environments: result.failedLabels.join(", ") }}`,
      });
      return true;
    }
    return true;
  };

  const handleToggleRule = async (rule: GlobalPromptRule, nextEnabled: boolean) => {
    if (!canEdit) return;
    setBusyRuleId(rule.id);
    try {
      const now = new Date().toISOString();
      const nextRules = upsertGlobalPromptRule(summary.mergedRules, {
        ...rule,
        enabled: nextEnabled,
        updatedAt: now,
      });
      await persistWithFeedback(
        nextRules,
        nextEnabled ? gt`Global prompt enabled` : gt`Global prompt disabled`,
      );
    } finally {
      setBusyRuleId((current) => (current === rule.id ? null : current));
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingRule || !canEdit) return;
    const target = deletingRule;
    setBusyRuleId(target.id);
    try {
      const now = new Date().toISOString();
      const nextRules = deleteGlobalPromptRule(summary.mergedRules, target.id, now);
      const ok = await persistWithFeedback(nextRules, gt`Global prompt deleted`);
      if (ok) {
        setDeletingRule(null);
      }
    } finally {
      setBusyRuleId((current) => (current === target.id ? null : current));
    }
  };

  const scopeBadgeLabel = (rule: GlobalPromptRule): string => {
    const count = rule.projectKeys.length;
    switch (rule.scope) {
      case "all":
        return gt`All projects`;
      case "include":
        return gt`${plural({ count }, { one: part`Only ${{ count }} project`, other: part`Only ${{ count }} projects` })}`;
      case "exclude":
        return gt`${plural({ count }, { one: part`All except ${{ count }} project`, other: part`All except ${{ count }} projects` })}`;
    }
  };

  const onlineCount = summary.eligibleOnline.length;
  const offlineCount = summary.offlineEnvironments.length;
  const staleCount = summary.staleEnvironmentIds.length;

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="global-prompts"
        title={gt`Global prompts`}
        description={gt`Reusable rules injected into new main-thread sessions across your projects. Synced peer-to-peer across your online environments without cloud storage.`}
        headerAction={
          <Button size="sm" disabled={!canEdit} onClick={() => openEditor({ kind: "add" })}>
            <PlusIcon className="size-3.5" />
            <T>Add prompt</T>
          </Button>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-4 py-3 text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-muted-foreground">
            {onlineCount > 0 ? (
              <span className="inline-flex items-center gap-1.5 text-foreground">
                <WifiIcon className="size-3.5 text-success-foreground" />
                {gt`${plural({ count: onlineCount }, { one: part`${{ count: onlineCount }} online environment synced`, other: part`${{ count: onlineCount }} online environments synced` })}`}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-foreground">
                <WifiOffIcon className="size-3.5 text-muted-foreground" />
                <T>No writable environment online</T>
              </span>
            )}
            {offlineCount > 0 ? (
              <span>
                ·{" "}
                {gt`${plural({ count: offlineCount }, { one: part`${{ count: offlineCount }} offline (will sync on reconnect)`, other: part`${{ count: offlineCount }} offline (will sync on reconnect)` })}`}
              </span>
            ) : null}
          </div>
          {staleCount > 0 ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                triggerGlobalPromptsPeerSync();
              }}
            >
              <RefreshCwIcon className="size-3" />
              <T>Sync now</T>
            </Button>
          ) : null}
        </div>

        {summary.visibleRules.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <BookTextIcon className="size-6 text-muted-foreground/70" />
            <p className="text-sm font-medium text-foreground">
              <T>No global prompts yet</T>
            </p>
            <p className="max-w-md text-xs text-muted-foreground">
              <T>
                Add rules you want agents to follow across projects, such as coding conventions,
                response language, or safety guidelines. Changes apply to new threads and new
                sessions.
              </T>
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {summary.visibleRules.map((rule) => {
              const isBusy = busyRuleId === rule.id;
              return (
                <div
                  key={rule.id}
                  className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {rule.name || gt`Untitled prompt`}
                      </span>
                      <Badge variant={rule.enabled ? "secondary" : "outline"} size="sm">
                        {scopeBadgeLabel(rule)}
                      </Badge>
                    </div>
                    <p className="line-clamp-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                      {rule.content}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Switch
                      checked={rule.enabled}
                      disabled={!canEdit || isBusy}
                      aria-label={gt`Toggle ${{ name: rule.name || gt`Untitled prompt` }}`}
                      onCheckedChange={(checked) => {
                        void handleToggleRule(rule, checked);
                      }}
                    />
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={!canEdit || isBusy}
                      aria-label={gt`Edit ${{ name: rule.name || gt`Untitled prompt` }}`}
                      onClick={() => openEditor({ kind: "edit", rule })}
                    >
                      <PencilIcon className="size-3.5" />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={!canEdit || isBusy}
                      aria-label={gt`Delete ${{ name: rule.name || gt`Untitled prompt` }}`}
                      onClick={() => setDeletingRule(rule)}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      <Dialog
        open={editorSession !== null}
        onOpenChange={(open) => {
          if (!open) setEditorSession(null);
        }}
      >
        <DialogPopup className="max-w-xl">
          {editorSession === null ? null : (
            <GlobalPromptEditorForm
              key={editorSession.id}
              mode={editorSession.mode}
              existingRules={summary.mergedRules}
              projects={projects}
              onSaved={() =>
                setEditorSession((current) => (current?.id === editorSession.id ? null : current))
              }
              onCancel={() =>
                setEditorSession((current) => (current?.id === editorSession.id ? null : current))
              }
            />
          )}
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={deletingRule !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingRule(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete global prompt?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes{" "}
                <strong className="font-medium text-foreground">
                  <Var>{deletingRule?.name ?? ""}</Var>
                </strong>{" "}
                from all online environments and propagates the deletion to offline devices when
                they reconnect.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busyRuleId !== null}
              onClick={() => {
                void handleConfirmDelete();
              }}
            >
              <T>Delete</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}

function GlobalPromptEditorForm({
  mode,
  existingRules,
  projects,
  onSaved,
  onCancel,
}: {
  readonly mode: EditorMode;
  readonly existingRules: readonly GlobalPromptRule[];
  readonly projects: ReturnType<typeof useProjects>;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const nameInputId = useId();
  const contentInputId = useId();
  const projectSearchId = useId();

  const initialRule = mode.kind === "edit" ? mode.rule : null;
  const [name, setName] = useState(initialRule?.name ?? "");
  const [content, setContent] = useState(initialRule?.content ?? "");
  const [scope, setScope] = useState<GlobalPromptRuleScope>(initialRule?.scope ?? "all");
  const [projectKeys, setProjectKeys] = useState<readonly string[]>(initialRule?.projectKeys ?? []);
  const [projectSearch, setProjectSearch] = useState("");
  const [saving, setSaving] = useState(false);

  const scratchLabel = gt`No project`;
  const allOptions = buildLogicalProjectOptions(projects, projectKeys, scratchLabel);
  const normalizedQuery = projectSearch.trim().toLowerCase();
  const filteredOptions =
    normalizedQuery.length === 0
      ? allOptions
      : allOptions.filter(
          (option) =>
            option.label.toLowerCase().includes(normalizedQuery) ||
            (option.subtitle?.toLowerCase().includes(normalizedQuery) ?? false) ||
            option.key.toLowerCase().includes(normalizedQuery),
        );

  const selectedSet = new Set(projectKeys);
  const toggleProjectKey = (key: string, checked: boolean) => {
    setProjectKeys((current) =>
      checked
        ? current.includes(key)
          ? current
          : [...current, key]
        : current.filter((candidate) => candidate !== key),
    );
  };

  const trimmedName = name.trim();
  const trimmedContent = content.trim();
  const needsProjectSelection = scope === "include" && projectKeys.length === 0;
  const canSubmit =
    !saving && trimmedName.length > 0 && trimmedContent.length > 0 && !needsProjectSelection;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const nextRule: GlobalPromptRule = {
        id: initialRule?.id ?? createRuleId(),
        name: trimmedName,
        content,
        enabled: initialRule?.enabled ?? true,
        scope,
        projectKeys: scope === "all" ? [] : [...projectKeys],
        createdAt: initialRule?.createdAt ?? now,
        updatedAt: now,
      };
      const nextRules = upsertGlobalPromptRule(existingRules, nextRule);
      const result = await persistGlobalPromptsToOnlineEnvironments(nextRules);
      if (result.savedCount === 0) {
        toastManager.add({
          type: "error",
          title: gt`Could not save global prompt`,
          description: gt`Connect an environment with settings permission to save changes.`,
        });
        return;
      }
      if (result.failedLabels.length > 0) {
        toastManager.add({
          type: "warning",
          title: mode.kind === "add" ? gt`Global prompt added` : gt`Global prompt updated`,
          description: gt`Failed to sync to: ${{ environments: result.failedLabels.join(", ") }}`,
        });
      }
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {mode.kind === "add" ? <T>Add global prompt</T> : <T>Edit global prompt</T>}
        </DialogTitle>
        <DialogDescription>
          <T>
            Applied when opening new main-thread sessions. Existing sessions keep the instructions
            they started with.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={nameInputId}>
              <T>Name</T>
            </Label>
            <Input
              id={nameInputId}
              value={name}
              maxLength={160}
              placeholder={gt`e.g. Response language & code style`}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={contentInputId}>
                <T>Prompt instructions</T>
              </Label>
              <span className="text-xs text-muted-foreground tabular-nums">
                {content.length.toLocaleString()} / 32,000
              </span>
            </div>
            <Textarea
              id={contentInputId}
              value={content}
              maxLength={32_000}
              rows={7}
              placeholder={gt`Write instructions agents should follow across projects...`}
              onChange={(event) => setContent(event.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label>
              <T>Project scope</T>
            </Label>
            <div>
              <ToggleGroup
                value={[scope]}
                onValueChange={(values) => {
                  const next = values[0] as GlobalPromptRuleScope | undefined;
                  if (next) setScope(next);
                }}
              >
                <ToggleGroupItem value="all">
                  <T>All projects</T>
                </ToggleGroupItem>
                <ToggleGroupItem value="include">
                  <T>Only selected</T>
                </ToggleGroupItem>
                <ToggleGroupItem value="exclude">
                  <T>Exclude selected</T>
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
            <p className="text-xs text-muted-foreground">
              {scope === "all" ? (
                <T>Applies to every project on all synced devices.</T>
              ) : scope === "include" ? (
                <T>Applies only to the selected logical projects across synced devices.</T>
              ) : (
                <T>Applies to all projects except the selected ones across synced devices.</T>
              )}
            </p>
          </div>

          {scope !== "all" ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={projectSearchId}>
                  {scope === "include" ? <T>Included projects</T> : <T>Excluded projects</T>}
                </Label>
                <span className="text-xs text-muted-foreground">
                  {gt`${plural({ count: projectKeys.length }, { one: part`${{ count: projectKeys.length }} selected`, other: part`${{ count: projectKeys.length }} selected` })}`}
                </span>
              </div>
              {allOptions.length > 5 ? (
                <Input
                  id={projectSearchId}
                  value={projectSearch}
                  placeholder={gt`Filter projects...`}
                  onChange={(event) => setProjectSearch(event.target.value)}
                />
              ) : null}
              <div className="max-h-48 overflow-y-auto rounded-md border border-border/70 divide-y divide-border/50">
                {filteredOptions.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                    <T>No matching projects found.</T>
                  </p>
                ) : (
                  filteredOptions.map((option) => {
                    const checked = selectedSet.has(option.key);
                    return (
                      <label
                        key={option.key}
                        className="flex cursor-pointer items-start gap-2.5 px-3 py-2 text-xs hover:bg-accent/40"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(nextChecked) =>
                            toggleProjectKey(option.key, nextChecked === true)
                          }
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                            <span className="truncate">{option.label}</span>
                            {option.isLocalOnly ? (
                              <Badge variant="outline" size="sm">
                                <T>Local only</T>
                              </Badge>
                            ) : null}
                            {option.isOfflineOnly ? (
                              <Badge variant="outline" size="sm">
                                <T>Other device</T>
                              </Badge>
                            ) : null}
                          </span>
                          {option.subtitle ? (
                            <span className="block truncate text-2xs text-muted-foreground">
                              {option.subtitle}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
              {needsProjectSelection ? (
                <p className="text-xs text-destructive">
                  <T>Select at least one project when using &ldquo;Only selected&rdquo;.</T>
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </DialogPanel>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {mode.kind === "add" ? <T>Add prompt</T> : <T>Save changes</T>}
        </Button>
      </DialogFooter>
    </form>
  );
}
