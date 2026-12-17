import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { waitForThreadShell, watchShownPage } from "./threadForkNavigation";

/** Forks a thread at its latest stable point and opens the new thread. */
export function useForkThread() {
  const gt = useGT();
  const forkThread = useAtomCommand(threadEnvironment.forkThread, "fork thread");
  const selectDetail = useSelectWorkspaceDetail();
  return (thread: EnvironmentThreadShell) => {
    const targetThreadId = ThreadId.make(uuidv4());
    const stillOnSourcePage = watchShownPage();
    void Haptics.selectionAsync();
    void forkThread({
      environmentId: thread.environmentId,
      input: {
        sourceThreadId: thread.id,
        targetThreadId,
        title: gt`${{ title: thread.title }} fork`,
        creationSource: "mobile",
      },
    }).then(async (result) => {
      if (isAtomCommandInterrupted(result)) return;
      if (result._tag !== "Success") {
        Dialog.alert(
          gt`Could not confirm fork`,
          gt`Reconnect and check the thread list before trying again.`,
        );
        return;
      }
      const targetThreadReady = await waitForThreadShell(
        scopeThreadRef(thread.environmentId, targetThreadId),
      );
      if (!targetThreadReady) {
        Dialog.alert(
          gt`Fork created`,
          gt`Its thread data did not reach this client. Reconnect and try opening it from the thread list.`,
        );
        return;
      }
      if (!stillOnSourcePage()) return;
      selectDetail({
        name: "Thread",
        params: { environmentId: thread.environmentId, threadId: targetThreadId },
      });
    });
  };
}
