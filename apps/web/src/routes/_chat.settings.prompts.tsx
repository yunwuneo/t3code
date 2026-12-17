import { createFileRoute } from "@tanstack/react-router";

import { GlobalPromptsSettingsPanel } from "../components/settings/GlobalPromptsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/prompts")({
  component: GlobalPromptsSettingsPanel,
});
