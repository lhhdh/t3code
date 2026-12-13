import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { RelayDeviceRegistrationRequest } from "./relay.ts";

export const PushDeviceRegistrationRequest = RelayDeviceRegistrationRequest;
export type PushDeviceRegistrationRequest = typeof PushDeviceRegistrationRequest.Type;

export const PushDeviceUnregistrationRequest = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
});
export type PushDeviceUnregistrationRequest = typeof PushDeviceUnregistrationRequest.Type;

export const PushDeviceRegistrationResult = Schema.Struct({
  ok: Schema.Boolean,
});
export type PushDeviceRegistrationResult = typeof PushDeviceRegistrationResult.Type;

export class PushDeviceRegistrationError extends Schema.TaggedError<PushDeviceRegistrationError>()(
  "PushDeviceRegistrationError",
  {
    operation: Schema.Literals(["register", "unregister"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} this device for push notifications.`;
  }
}
