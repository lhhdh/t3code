export const AUTO_UPDATE_TITLE_EVERY_USER_MESSAGES = 5;
export const AUTO_UPDATE_TITLE_AFTER_MS = 60 * 60 * 1000;
export const AUTO_UPDATE_TITLE_FAILURE_COOLDOWN_MS = 30 * 60 * 1000;
export const AUTO_UPDATE_TITLE_ATTEMPT_GRACE_MS = 30 * 1000;

export interface AutoUpdateThreadTitleMessage {
  readonly role: "user" | "assistant" | "system";
  readonly streaming: boolean;
  readonly createdAtMs: number;
}

export interface AutoUpdateThreadTitleThread {
  readonly titleRenamed: boolean;
  readonly titleRegenerationInFlight: boolean;
  readonly archived: boolean;
  readonly listed: boolean;
  readonly createdAtMs: number;
  readonly lastTitleRegeneration: {
    readonly status: "renamed" | "unchanged" | "failed";
    readonly completedAtMs: number;
  } | null;
}

export function shouldAutoUpdateThreadTitle(input: {
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly focused: boolean;
  readonly appActive: boolean;
  readonly serverReady: boolean;
  readonly thread: AutoUpdateThreadTitleThread | null;
  readonly messages: ReadonlyArray<AutoUpdateThreadTitleMessage>;
  readonly nowMs: number;
  readonly localFailureAtMs?: number | null;
  readonly localAttemptAtMs?: number | null;
}): boolean {
  if (!input.enabled || input.busy || !input.focused || !input.appActive || !input.serverReady) {
    return false;
  }
  const thread = input.thread;
  if (
    !thread ||
    thread.archived ||
    !thread.listed ||
    thread.titleRenamed ||
    thread.titleRegenerationInFlight
  ) {
    return false;
  }
  if (
    input.localAttemptAtMs != null &&
    input.nowMs - input.localAttemptAtMs < AUTO_UPDATE_TITLE_ATTEMPT_GRACE_MS
  ) {
    return false;
  }
  const last = thread.lastTitleRegeneration;
  const lastFailureAtMs = Math.max(
    last?.status === "failed" ? last.completedAtMs : 0,
    input.localFailureAtMs ?? 0,
  );
  if (
    lastFailureAtMs > 0 &&
    input.nowMs - lastFailureAtMs < AUTO_UPDATE_TITLE_FAILURE_COOLDOWN_MS
  ) {
    return false;
  }
  const baselineMs =
    last?.status === "failed" ? thread.createdAtMs : (last?.completedAtMs ?? thread.createdAtMs);
  let userMessagesSince = 0;
  let hasNewMessage = false;
  for (const message of input.messages) {
    if (message.streaming || message.createdAtMs <= baselineMs) continue;
    hasNewMessage = true;
    if (message.role === "user") {
      userMessagesSince += 1;
    }
  }
  if (userMessagesSince >= AUTO_UPDATE_TITLE_EVERY_USER_MESSAGES) return true;
  return hasNewMessage && input.nowMs - baselineMs >= AUTO_UPDATE_TITLE_AFTER_MS;
}
