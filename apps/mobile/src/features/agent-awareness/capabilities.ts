import { Platform } from "react-native";
import { supportsAndroidAgentNotifications } from "./androidNotifications";

export function supportsAgentAwarenessPush() {
  return Platform.OS === "android" ? supportsAndroidAgentNotifications() : Platform.OS === "ios";
}
