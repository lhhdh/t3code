import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { isListedThreadLineage } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef } from "react";

import { useAppActive } from "../../lib/appState";
import { useNowMinuteMs } from "../../lib/clock";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironmentServerConfig } from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectedThreadProjection } from "../../state/use-thread-detail";
import { useThreadSelection } from "../../state/use-thread-selection";
import { shouldAutoUpdateThreadTitle } from "./autoUpdateThreadTitle";

/**
 * Regenerates the selected thread's title in the background as its content evolves.
 * The server owns the text generation; this only sends the same command as Regenerate title.
 */
export function useAutoUpdateThreadTitle(input: { readonly busy: boolean }) {
  const { selectedThread } = useThreadSelection();
  const selectedThreadProjection = useSelectedThreadProjection();
  const messages = selectedThreadProjection?.projection.messages;
  const projectionThread = selectedThreadProjection?.projection.thread;
  const preferences = useAtomValue(mobilePreferencesAtom);
  const enabled =
    AsyncResult.isSuccess(preferences) && preferences.value.autoUpdateThreadTitles !== false;
  const focused = useIsFocused();
  const appActive = useAppActive();
  const serverConfig = useEnvironmentServerConfig(selectedThread?.environmentId ?? null);
  const regenerateTitle = useAtomCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const nowMinuteMs = useNowMinuteMs(enabled && focused && appActive);
  const inFlightThreadKeysRef = useRef(new Set<string>());
  const failureAtByThreadRef = useRef<Record<string, number>>({});
  const attemptAtByThreadRef = useRef<Record<string, number>>({});
  const threadKey = selectedThread
    ? scopedThreadKey(selectedThread.environmentId, selectedThread.id)
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the title regeneration command and records local cooldown state when the thread is eligible
  useEffect(() => {
    if (
      !selectedThread ||
      !projectionThread ||
      threadKey === null ||
      !messages ||
      messages.length === 0
    ) {
      return;
    }
    if (inFlightThreadKeysRef.current.has(threadKey)) return;
    const rawLast = projectionThread.lastTitleRegeneration ?? null;
    const shouldUpdate = shouldAutoUpdateThreadTitle({
      enabled,
      busy: input.busy,
      focused,
      appActive,
      serverReady: serverConfig !== null,
      thread: {
        titleRenamed: projectionThread.titleRenamed === true,
        titleRegenerationInFlight:
          projectionThread.titleRegeneration != null || selectedThread.titleRegeneration != null,
        archived: selectedThread.archivedAt !== null,
        listed: isListedThreadLineage(selectedThread.source.lineage),
        createdAtMs: DateTime.toEpochMillis(projectionThread.createdAt),
        lastTitleRegeneration: rawLast
          ? {
              status: rawLast.status,
              completedAtMs: DateTime.toEpochMillis(rawLast.completedAt),
            }
          : null,
      },
      messages: messages.map((message) => ({
        role: message.role,
        streaming: message.streaming,
        createdAtMs: DateTime.toEpochMillis(message.createdAt),
      })),
      nowMs: nowMinuteMs,
      localFailureAtMs: failureAtByThreadRef.current[threadKey] ?? null,
      localAttemptAtMs: attemptAtByThreadRef.current[threadKey] ?? null,
    });
    if (!shouldUpdate) return;
    inFlightThreadKeysRef.current.add(threadKey);
    attemptAtByThreadRef.current[threadKey] = Date.now();
    void regenerateTitle({
      environmentId: selectedThread.environmentId,
      input: { threadId: selectedThread.id },
    }).then(
      (result) => {
        inFlightThreadKeysRef.current.delete(threadKey);
        if (
          result._tag === "Failure" ||
          (result._tag === "Success" && result.value?.status === "failed")
        ) {
          failureAtByThreadRef.current[threadKey] = Date.now();
        } else {
          delete failureAtByThreadRef.current[threadKey];
        }
      },
      () => {
        inFlightThreadKeysRef.current.delete(threadKey);
        failureAtByThreadRef.current[threadKey] = Date.now();
      },
    );
  }, [
    appActive,
    enabled,
    focused,
    input.busy,
    messages,
    nowMinuteMs,
    projectionThread,
    regenerateTitle,
    selectedThread,
    serverConfig,
    threadKey,
  ]);
}
