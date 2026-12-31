import { Icon } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Modal, Pressable, View } from "react-native";

const SHADE = "rgba(0,0,0,0.6)";

/**
 * A whole screen for the picture on iOS and Android, where the frame cannot go full screen itself.
 * A landscape video on an upright phone is turned to fill the screen, also with rotation locked.
 */
export function Fullscreen({
  aspect,
  closeLabel,
  onClose,
  controls,
  children,
}: {
  aspect: number;
  closeLabel: string;
  onClose(): void;
  /** Shown over the lower edge with the close button; null while the picture should be clear. */
  controls: ReactNode;
  children: ReactNode;
}) {
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  const turned = !!area && aspect !== 1 && aspect > 1 !== area.width > area.height;
  const box = area && turned ? { width: area.height, height: area.width } : area;
  return (
    <Modal visible animationType="fade" supportedOrientations={["portrait", "landscape"]} statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View
        style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#000" }}
        onLayout={(event) => setArea({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
      >
        {box ? (
          <View style={[box, turned && { transform: [{ rotate: "90deg" }] }]}>
            {children}
            {controls ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={closeLabel}
                  onPress={onClose}
                  style={{ position: "absolute", left: turned ? 48 : 16, top: turned ? 16 : 48, width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: SHADE }}
                >
                  <Icon name="Minimize" size={20} color="#fff" />
                </Pressable>
                <View style={{ position: "absolute", left: turned ? 48 : 16, right: turned ? 48 : 16, bottom: turned ? 20 : 48, padding: 8, borderRadius: 10, backgroundColor: SHADE }}>
                  {controls}
                </View>
              </>
            ) : null}
          </View>
        ) : null}
      </View>
    </Modal>
  );
}
