import { WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const pushEnvironment = {
  registerDevice: createEnvironmentRpcCommand(connectionAtomRuntime, {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Internal command label.
    label: "Register push device",
    tag: WS_METHODS.pushRegisterDevice,
  }),
  unregisterDevice: createEnvironmentRpcCommand(connectionAtomRuntime, {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Internal command label.
    label: "Unregister push device",
    tag: WS_METHODS.pushUnregisterDevice,
  }),
};
