import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import type { RecentComposerPhoto } from "./useRecentComposerPhoto";

export function ComposerRecentPhotoSuggestion(props: {
  readonly photo: RecentComposerPhoto;
  readonly disabled: boolean;
  readonly onAttach: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  return (
    <View className="mb-1 flex-row items-center gap-1">
      <Pressable
        accessibilityHint={gt`Adds this photo to the message`}
        accessibilityLabel={gt`Attach recent photo`}
        accessibilityRole="button"
        className="min-w-0 flex-1 flex-row items-center gap-3 rounded-2xl bg-subtle/80 px-3 py-2 active:opacity-70"
        disabled={props.disabled}
        onPress={props.onAttach}
      >
        <Image
          contentFit="cover"
          source={{ uri: props.photo.thumbnailUri }}
          style={{ width: 38, height: 38, borderRadius: 10 }}
        />
        <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
          {gt`Attach recent photo`}
        </Text>
      </Pressable>
      <Pressable
        accessibilityLabel={gt`Dismiss recent photo`}
        accessibilityRole="button"
        className="size-9 items-center justify-center rounded-full active:bg-subtle"
        onPress={props.onDismiss}
      >
        <SymbolView
          name="xmark"
          size={13}
          type="monochrome"
          tintColorClassName="accent-icon-muted"
        />
      </Pressable>
    </View>
  );
}
