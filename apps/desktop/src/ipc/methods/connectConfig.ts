import { DesktopConnectConfigSchema } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopClerk from "../../app/DesktopClerk.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../DesktopIpc.ts";

export const getConnectConfig = makeSyncIpcMethod({
  channel: IpcChannels.GET_CONNECT_CONFIG_CHANNEL,
  result: Schema.NullOr(DesktopConnectConfigSchema),
  handler: Effect.fn("desktop.ipc.connectConfig.get")(function* () {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const settings = yield* appSettings.get;
    return DesktopClerk.resolveEffectiveDesktopConnectConfig(settings.connectConfig);
  }),
});

export const setConnectConfig = makeIpcMethod({
  channel: IpcChannels.SET_CONNECT_CONFIG_CHANNEL,
  payload: Schema.NullOr(DesktopConnectConfigSchema),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.connectConfig.set")(function* (config) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;

    const previous = DesktopClerk.resolveEffectiveDesktopConnectConfig(
      (yield* appSettings.get).connectConfig,
    );
    const change = yield* appSettings.setConnectConfig(config);
    if (!change.changed) return;

    const next = DesktopClerk.resolveEffectiveDesktopConnectConfig(change.settings.connectConfig);
    if ((previous?.clerkPublishableKey ?? "") !== (next?.clerkPublishableKey ?? "")) {
      const clerkTokenDir = path.resolve(environment.stateDir, "clerk");
      yield* fileSystem.remove(clerkTokenDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }

    yield* lifecycle.relaunch("connectConfig changed");
  }),
});
