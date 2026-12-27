import { requireNativeViewManager } from 'expo-modules-core';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';

export const OverflowPasteView = requireNativeViewManager<ViewProps & {
  inlineLimit: number;
  attachmentByteLimit: number;
  onOverflowPaste: (event: NativeSyntheticEvent<{ fileUri?: string; byteSize?: number; tooLarge?: boolean }>) => void;
}>('NativeTextSelection', 'OverflowPasteView');
