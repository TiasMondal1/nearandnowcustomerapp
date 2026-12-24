// CategoryArt — a category's picture on its pastel ground, for every category tile (Home, Categories tab). Several
// live categories have no picture or a dead link, which used to leave a blank tile: the category's own glyph
// (constants/categoryTints.ts, chosen by name) shows until the picture has loaded, and stays when it cannot.
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Image } from "expo-image";
import React, { useState } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { categoryIcon, categoryTint } from "../../constants/categoryTints";
import { C } from "../../constants/colors";
import { motion, radius } from "../../constants/ui";
import { cdnImage } from "../../lib/imageUrl";

export type CategoryArtProps = {
  id: string;
  name: string;
  imageUrl?: string | null;
  /** Position in the grid: picks the pastel, so neighbours differ. */
  index: number;
  glyphSize?: number;
  /** The art fills its parent's width as a square; pass margins or a width here. */
  style?: StyleProp<ViewStyle>;
};

/** `cdnImage` width hint: a quarter column on a phone is 80-95 pt wide. */
const IMAGE_WIDTH_HINT = 200;

export function CategoryArt({ id, name, imageUrl, index, glyphSize = 30, style }: CategoryArtProps): React.JSX.Element {
  const uri = cdnImage(imageUrl ?? undefined, IMAGE_WIDTH_HINT);
  // The uri is kept, not a boolean: a recycled tile with another picture starts clean.
  const [loadedUri, setLoadedUri] = useState<string | null>(null);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showImage = !!uri && failedUri !== uri;

  return (
    <View style={[styles.art, { backgroundColor: categoryTint(index) }, style]}>
      {showImage && loadedUri === uri ? null : (
        <MaterialCommunityIcons name={categoryIcon(name, index)} size={glyphSize} color={C.primaryDark} />
      )}
      {showImage ? (
        <Image
          source={{ uri }}
          style={styles.fill}
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={motion.imageFade}
          recyclingKey={id}
          priority="low"
          onLoad={() => setLoadedUri(uri)}
          onError={() => setFailedUri(uri)}
          accessibilityIgnoresInvertColors
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Clips the picture to r16; flat (no shadow), so the clip is safe on Android.
  art: {
    width: "100%",
    aspectRatio: 1,
    borderRadius: radius.card,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  fill: { ...StyleSheet.absoluteFillObject },
});
