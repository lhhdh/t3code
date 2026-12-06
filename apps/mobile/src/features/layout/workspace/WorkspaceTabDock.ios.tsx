import { StackActions, useNavigation } from "@react-navigation/native";
import { requireNativeView } from "expo";
import { View, type NativeSyntheticEvent, type ViewProps } from "react-native";

import { useControlTheme } from "../../../components/ui/useControlTheme";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useWorkspaceCompose } from "./useWorkspaceCompose";

type ComposeAction = "compose" | "folder" | "settings";

const NativeSidebarTabBar = requireNativeView<
  ViewProps & {
    tabs: readonly string[];
    selectedTab: string;
    selectedColor: string;
    appearance: string;
    showsCompose: boolean;
    compact?: boolean;
    onSelectionChange: (event: NativeSyntheticEvent<{ tab: string }>) => void;
    onCompose: () => void;
    onComposeAction: (event: NativeSyntheticEvent<{ action: ComposeAction }>) => void;
  }
>("T3NativeControls", "SidebarTabBar");

/**
 * Fork: the bar carries no tabs, so only its compose button draws — in the same
 * native glass style and corner position as before the tab items were removed.
 * Long-pressing it opens New chat / New folder / Settings.
 */
export function WorkspaceTabDock(_props: { readonly placement: "column" | "window" }) {
  const workspace = useWorkspaceTabs()!;
  const { colors, colorScheme } = useControlTheme();
  const compose = useWorkspaceCompose();
  const selectTab = useSelectWorkspaceTab();
  const navigation = useNavigation();
  if (!compose) return null;

  return (
    <View
      pointerEvents="box-none"
      style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 128 }}
    >
      <NativeSidebarTabBar
        tabs={[]}
        selectedTab={workspace.state.selectedTab}
        selectedColor={colors["--color-primary"]}
        appearance={colorScheme}
        showsCompose
        onCompose={() => compose.onPress()}
        onComposeAction={({ nativeEvent }) => {
          switch (nativeEvent.action) {
            case "folder":
              navigation.dispatch(StackActions.push("AddProjectNew", {}));
              break;
            case "settings":
              selectTab("settings");
              break;
            default:
              compose.onPress();
          }
        }}
        onSelectionChange={() => {}}
        style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 128 }}
      />
    </View>
  );
}
