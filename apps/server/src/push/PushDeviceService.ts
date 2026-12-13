import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { PushDeviceRegistrationRequest } from "@t3tools/contracts";

import * as PushDevices from "../persistence/PushDevices.ts";

export class PushDeviceOperationError extends Schema.TaggedError<PushDeviceOperationError>()(
  "PushDeviceOperationError",
  {
    operation: Schema.Literals(["register", "unregister", "list", "remove-token"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} a push notification device.`;
  }
}

export class PushDeviceService extends Context.Service<
  PushDeviceService,
  {
    readonly register: (
      input: PushDeviceRegistrationRequest,
    ) => Effect.Effect<{ readonly ok: true }, PushDeviceOperationError>;
    readonly unregister: (
      deviceId: string,
    ) => Effect.Effect<{ readonly ok: true }, PushDeviceOperationError>;
    readonly listReady: () => Effect.Effect<
      ReadonlyArray<PushDevices.PushDeviceRecord>,
      PushDeviceOperationError
    >;
    readonly removeByToken: (pushToken: string) => Effect.Effect<number, PushDeviceOperationError>;
  }
>()("t3/push/PushDeviceService") {}

const make = Effect.gen(function* () {
  const devices = yield* PushDevices.PushDeviceRepository;

  const register: PushDeviceService["Service"]["register"] = Effect.fn(
    "PushDeviceService.register",
  )(function* (input) {
    const updatedAt = yield* DateTime.now;
    yield* devices
      .upsert({
        deviceId: input.deviceId,
        label: input.label,
        platform: input.platform,
        iosMajorVersion: input.platform === "ios" ? input.iosMajorVersion : null,
        androidApiLevel: input.platform === "android" ? (input.androidApiLevel ?? null) : null,
        appVersion: input.appVersion ?? null,
        bundleId: input.bundleId ?? null,
        apsEnvironment:
          input.platform === "ios" ? (input.apsEnvironment ?? "production") : "production",
        pushToken: input.pushToken ?? null,
        preferences: {
          notificationsEnabled: input.preferences.notificationsEnabled,
          notifyOnApproval: input.preferences.notifyOnApproval,
          notifyOnInput: input.preferences.notifyOnInput,
          notifyOnCompletion: input.preferences.notifyOnCompletion,
          notifyOnFailure: input.preferences.notifyOnFailure,
        },
        updatedAt,
      })
      .pipe(
        Effect.mapError((cause) => new PushDeviceOperationError({ operation: "register", cause })),
      );
    return { ok: true as const };
  });

  const unregister: PushDeviceService["Service"]["unregister"] = Effect.fn(
    "PushDeviceService.unregister",
  )(function* (deviceId) {
    yield* devices
      .remove(deviceId)
      .pipe(
        Effect.mapError(
          (cause) => new PushDeviceOperationError({ operation: "unregister", cause }),
        ),
      );
    return { ok: true as const };
  });

  const listReady: PushDeviceService["Service"]["listReady"] = Effect.fn(
    "PushDeviceService.listReady",
  )(function* () {
    return yield* devices
      .listReady()
      .pipe(Effect.mapError((cause) => new PushDeviceOperationError({ operation: "list", cause })));
  });

  const removeByToken: PushDeviceService["Service"]["removeByToken"] = Effect.fn(
    "PushDeviceService.removeByToken",
  )(function* (pushToken) {
    return yield* devices
      .removeByToken(pushToken)
      .pipe(
        Effect.mapError(
          (cause) => new PushDeviceOperationError({ operation: "remove-token", cause }),
        ),
      );
  });

  return PushDeviceService.of({ register, unregister, listReady, removeByToken });
});

export const layer = Layer.effect(PushDeviceService, make);
