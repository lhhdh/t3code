import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { loadOrCreateAgentAwarenessDeviceId, loadPreferences } from "../../persistence/imperative";
import { appAtomRegistry } from "../../state/atom-registry";
import { pushEnvironment } from "../../state/push";
import { environmentServerConfigsAtom } from "../../state/server";
import { supportsAgentAwarenessPush } from "./capabilities";
import { makeRelayDeviceRegistrationRequest, resolveApsEnvironment } from "./registrationPayload";

const REFRESH_ON_FOREGROUND_MIN_INTERVAL_MS = 15_000;

let pushTokenSubscription: { remove: () => void } | null = null;
let appStateSubscription: { remove: () => void } | null = null;
let environmentSubscription: (() => void) | null = null;
let lastPushToken: string | null = null;
let lastRefreshAt = 0;
let refreshInFlight: Promise<void> | null = null;

function iosMajorVersion(): number {
  const version = Platform.Version;
  if (typeof version === "number") return Math.floor(version);
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  return Number.isFinite(major) ? major : 18;
}

function canRegister(): boolean {
  return Platform.OS === "ios" && supportsAgentAwarenessPush();
}

function logDirectRegistrationError(context: string, error: unknown): void {
  if (!__DEV__) return;
  console.warn(`[agent-awareness] ${context}`, error);
}

async function readPushToken(): Promise<string | null> {
  const permissions = await Notifications.getPermissionsAsync();
  if (!permissions.granted) {
    // The relay settings screen is unavailable without T3 Connect, so a direct
    // server has to ask for notification permission itself.
    if (!permissions.canAskAgain) return null;
    try {
      const requested = await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: true, allowSound: true },
      });
      if (!requested.granted) return null;
    } catch (error) {
      logDirectRegistrationError("direct notification permission request failed", error);
      return null;
    }
  }
  try {
    const token = await Notifications.getDevicePushTokenAsync();
    if (token.type === "ios" && typeof token.data === "string" && token.data.trim().length > 0) {
      lastPushToken = token.data.trim();
    }
  } catch (error) {
    logDirectRegistrationError("direct push token lookup failed", error);
  }
  return lastPushToken;
}

async function registerWithDirectEnvironments(): Promise<void> {
  if (!canRegister()) return;
  const environments = appAtomRegistry.get(environmentServerConfigsAtom);
  if (environments.size === 0) return;
  const pushToken = await readPushToken();
  if (!pushToken) return;
  const [deviceId, preferences] = await Promise.all([
    loadOrCreateAgentAwarenessDeviceId(),
    loadPreferences(),
  ]);
  const bundleId = Constants.expoConfig?.ios?.bundleIdentifier?.trim();
  const payload = makeRelayDeviceRegistrationRequest({
    deviceId,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Device label stored on the server and shown to every client.
    label: Constants.deviceName?.trim() || "iOS device",
    platform: "ios",
    iosMajorVersion: iosMajorVersion(),
    appVersion: Constants.expoConfig?.version,
    ...(bundleId ? { bundleId } : {}),
    apsEnvironment: resolveApsEnvironment(Constants.expoConfig?.extra?.appVariant),
    pushToken,
    notificationsEnabled: true,
    preferences,
  });

  for (const environmentId of environments.keys()) {
    const result = await runAtomCommand(
      appAtomRegistry,
      pushEnvironment.registerDevice,
      {
        environmentId,
        input: payload,
      },
      { reportFailure: false, reportDefect: false },
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      logDirectRegistrationError(
        `direct push registration failed for ${environmentId}`,
        squashAtomCommandFailure(result),
      );
    }
  }
}

export function refreshDirectServerPushRegistration(force = false): Promise<void> {
  if (!canRegister()) return Promise.resolve();
  const now = Date.now();
  if (!force && now - lastRefreshAt < REFRESH_ON_FOREGROUND_MIN_INTERVAL_MS) {
    return Promise.resolve();
  }
  if (refreshInFlight) return refreshInFlight;
  lastRefreshAt = now;
  refreshInFlight = registerWithDirectEnvironments()
    .catch((error: unknown) => {
      logDirectRegistrationError("direct push registration failed", error);
    })
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

export function installDirectServerPushRegistration(): () => void {
  if (!canRegister() || pushTokenSubscription !== null) {
    return () => undefined;
  }

  const refresh = () => {
    void refreshDirectServerPushRegistration();
  };

  pushTokenSubscription = Notifications.addPushTokenListener((token) => {
    if (token.type === "ios" && typeof token.data === "string" && token.data.trim().length > 0) {
      lastPushToken = token.data.trim();
      void refreshDirectServerPushRegistration(true);
    }
  });
  appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state === "active") refresh();
  });
  environmentSubscription = appAtomRegistry.subscribe(environmentServerConfigsAtom, () => {
    void refreshDirectServerPushRegistration(true);
  });
  refresh();

  return () => {
    pushTokenSubscription?.remove();
    pushTokenSubscription = null;
    appStateSubscription?.remove();
    appStateSubscription = null;
    environmentSubscription?.();
    environmentSubscription = null;
  };
}
