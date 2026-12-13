import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";

import type { ThreadId } from "@t3tools/contracts";
import { projectThreadAwarenessV2 } from "@t3tools/shared/agentAwareness";

import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type { PushDeviceRecord } from "../persistence/PushDevices.ts";
import {
  makeAgentAwarenessPublishWorker,
  shouldPublishAgentAwarenessEvent,
} from "../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../serverActivation.ts";
import * as ApnsPushClient from "./ApnsPushClient.ts";
import * as PushDeviceService from "./PushDeviceService.ts";

const MAX_NOTIFICATION_TEXT_LENGTH = 120;
const PERMANENT_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
]);

function truncate(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= MAX_NOTIFICATION_TEXT_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_NOTIFICATION_TEXT_LENGTH - 3).trimEnd()}...`;
}

function isAlertablePhase(
  phase: string,
): phase is "waiting_for_approval" | "waiting_for_input" | "completed" | "failed" {
  return (
    phase === "waiting_for_approval" ||
    phase === "waiting_for_input" ||
    phase === "completed" ||
    phase === "failed"
  );
}

function preferenceAllows(
  device: PushDeviceRecord,
  phase: "waiting_for_approval" | "waiting_for_input" | "completed" | "failed",
): boolean {
  const preferences = device.preferences;
  if (!preferences.notificationsEnabled) return false;
  switch (phase) {
    case "waiting_for_approval":
      return preferences.notifyOnApproval;
    case "waiting_for_input":
      return preferences.notifyOnInput;
    case "completed":
      return preferences.notifyOnCompletion;
    case "failed":
      return preferences.notifyOnFailure;
  }
}

export class LocalPushNotifier extends Context.Service<
  LocalPushNotifier,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/push/LocalPushNotifier") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const devices = yield* PushDeviceService.PushDeviceService;
  const apns = yield* ApnsPushClient.ApnsPushClient;
  const startedAt = (yield* DateTime.now).epochMilliseconds;
  const lastNotifiedByThread = new Map<ThreadId, string>();

  const notifyThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const thread = (yield* threads.getAgentAwarenessSnapshot(threadId)).threads[0] ?? null;
    if (thread === null || thread.archivedAt !== null) return;
    const project = yield* projects.getById(thread.projectId);
    if (Option.isNone(project)) return;
    const state = projectThreadAwarenessV2({
      environmentId,
      project: project.value,
      thread,
    });
    if (state === null || !isAlertablePhase(state.phase)) return;
    if (
      (state.phase === "completed" || state.phase === "failed") &&
      (thread.latestRunCompletedAt === null ||
        DateTime.toEpochMillis(thread.latestRunCompletedAt) <= startedAt)
    ) {
      return;
    }

    const identity = [
      state.phase,
      thread.latestRunId ?? "",
      thread.pendingRuntimeRequest?.id ?? "",
    ].join(":");
    if (lastNotifiedByThread.get(threadId) === identity) return;

    const readyDevices = (yield* devices.listReady()).filter((device) =>
      preferenceAllows(device, state.phase),
    );
    if (readyDevices.length === 0) return;

    const notification = {
      title: truncate(state.headline),
      body: truncate(`${state.threadTitle} · ${state.projectTitle}`),
      environmentId,
      threadId,
      deepLink: state.deepLink,
    };
    lastNotifiedByThread.set(threadId, identity);

    yield* Effect.forEach(
      readyDevices,
      (device) =>
        apns
          .send(
            {
              token: device.pushToken!,
              environment: device.apsEnvironment,
              ...(device.bundleId === null ? {} : { bundleId: device.bundleId }),
            },
            notification,
          )
          .pipe(
            Effect.flatMap((result) => {
              if (
                !result.ok &&
                (result.status === 410 ||
                  (result.reason !== undefined && PERMANENT_TOKEN_REASONS.has(result.reason)))
              ) {
                return devices.removeByToken(device.pushToken!);
              }
              return Effect.succeed(0);
            }),
            Effect.tap((removed) =>
              removed === 0
                ? Effect.void
                : Effect.logInfo("Removed unregistered APNs device token", {
                    deviceId: device.deviceId,
                  }),
            ),
            Effect.tapError((cause) =>
              Effect.logWarning("Local push notification failed", {
                threadId,
                deviceId: device.deviceId,
                cause,
              }),
            ),
            Effect.catchCause(() => Effect.void),
          ),
      { concurrency: 4, discard: true },
    );
    yield* Effect.logInfo("Sent local agent push notification", {
      threadId,
      environmentId,
      phase: state.phase,
      devices: readyDevices.length,
    });
  });

  const worker = yield* makeAgentAwarenessPublishWorker(notifyThread);

  const start: LocalPushNotifier["Service"]["start"] = Effect.fn("LocalPushNotifier.start")(
    function* () {
      if (!apns.isConfigured) {
        yield* Effect.logInfo(
          "Local push notifications disabled; APNs key configuration is incomplete",
        );
        return;
      }
      yield* forkParked(
        Stream.runForEach(threads.streamDomainEvents, (event) => {
          if (!shouldPublishAgentAwarenessEvent(event)) return Effect.void;
          return worker.enqueue(event.threadId);
        }),
      );
      yield* Effect.logInfo("Local APNs push notifications enabled");
    },
  );

  return LocalPushNotifier.of({ start });
});

export const layer = Layer.effect(LocalPushNotifier, make);
