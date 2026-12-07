// The one keyboard-avoiding wrapper. Use it instead of React Native's KeyboardAvoidingView.
//
// Why: the app draws edge to edge (app.config.js `edgeToEdgeEnabled`), and in that mode Android does NOT shrink the
// window when the keyboard opens, whatever `windowSoftInputMode` says. Screens that relied on that resize
// (`behavior={undefined}` on Android) kept their full height, so the keyboard covered the field being typed in and
// the button under it; `behavior="height"` measures against a window that no longer changes and lifted by the wrong
// amount on some screens. "padding" is measured from the view's own bottom edge to the keyboard's top, so it is
// right in both modes: it adds exactly the overlap, and 0 if the system ever does resize the window.
import React from "react";
import { KeyboardAvoidingView, Platform, type StyleProp, type ViewStyle } from "react-native";

export type KeyboardAvoiderProps = {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Height of anything fixed ABOVE this view that iOS must count (a header outside it). Android ignores it. */
  iosOffset?: number;
  /** False leaves the content alone (a screen that lifts its own dock). Default true. */
  enabled?: boolean;
  testID?: string;
};

export function KeyboardAvoider({ children, style, iosOffset = 0, enabled = true, testID }: KeyboardAvoiderProps) {
  return (
    <KeyboardAvoidingView
      style={style ?? FLEX}
      behavior="padding"
      enabled={enabled}
      keyboardVerticalOffset={Platform.OS === "ios" ? iosOffset : 0}
      testID={testID}
    >
      {children}
    </KeyboardAvoidingView>
  );
}

const FLEX: ViewStyle = { flex: 1 };
