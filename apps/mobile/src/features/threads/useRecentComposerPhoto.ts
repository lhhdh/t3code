import { requireNativeModule } from "expo";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

/** Keep the suggestion close enough to ChatGPT's "recent photo" shortcut. */
const RECENT_PHOTO_WINDOW_MS = 2 * 60 * 1000;

export interface RecentComposerPhoto {
  readonly id: string;
  readonly thumbnailUri: string;
  readonly filename: string;
}

let dismissedPhotoId: string | null = null;

const native = requireNativeModule<{
  latestScreenshot(windowMs: number): Promise<{ id: string; thumbnailUri?: string } | null>;
  attach(id: string): Promise<{ uri: string; filename: string; mimeType: string } | null>;
  addListener(event: "onChange", listener: () => void): { remove(): void };
}>("T3RecentPhoto");

/**
 * PhotoKit keeps working where expo-media-library could not: limited-library access,
 * screenshots still uploading to iCloud, and changes made while the app was suspended.
 */
export function useRecentComposerPhoto(enabled: boolean): {
  readonly photo: RecentComposerPhoto | null;
  readonly dismiss: (id: string) => void;
} {
  const [photo, setPhoto] = useState<RecentComposerPhoto | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(dismissedPhotoId);
  const dismiss = (id: string) => {
    dismissedPhotoId = id;
    setDismissedId(id);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the photo library and follows its change events while the composer is active
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    const refresh = async () => {
      try {
        const found = await native.latestScreenshot(RECENT_PHOTO_WINDOW_MS);
        if (cancelled) return;
        const thumbnailUri = found?.thumbnailUri;
        if (!thumbnailUri) {
          // Once surfaced, keep the suggestion until it is used, dismissed, or replaced.
          return;
        }
        setPhoto((current) =>
          current?.id === found.id
            ? current
            : {
                id: found.id,
                thumbnailUri,
                filename: "recent-photo.jpg",
              },
        );
      } catch {
        // Keep the current suggestion; a failed read should not remove it.
      }
    };

    void refresh();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const refreshSoon = () => {
      void refresh();
      // The screenshot can still be saving when the app comes back; look again once it lands.
      if (retry !== undefined) clearTimeout(retry);
      retry = setTimeout(() => void refresh(), 1500);
    };
    const subscription = native.addListener("onChange", refreshSoon);
    const appState = AppState.addEventListener("change", (next) => {
      if (next === "active") refreshSoon();
    });
    return () => {
      cancelled = true;
      if (retry !== undefined) clearTimeout(retry);
      subscription.remove();
      appState.remove();
    };
  }, [enabled]);

  return {
    photo: photo && photo.id !== dismissedId ? photo : null,
    dismiss,
  };
}

/** Exports the original asset, not the cached thumbnail, for upload. */
export async function attachRecentComposerPhoto(assetId: string): Promise<string | null> {
  try {
    const exported = await native.attach(assetId);
    return exported?.uri ?? null;
  } catch {
    return null;
  }
}
