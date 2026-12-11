/** 统一管理聊天键盘、表情包与功能面板的互斥状态和占位高度。 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Keyboard, type KeyboardEvent } from 'react-native';

export type ChatComposerSurface = 'none' | 'keyboard' | 'stickers' | 'tools';

const DEFAULT_COMPOSER_SURFACE_HEIGHT = 300;

export function useChatComposerSurface() {
  const [activeSurface, setActiveSurface] = useState<ChatComposerSurface>('none');
  const [surfaceHeight, setSurfaceHeight] = useState(DEFAULT_COMPOSER_SURFACE_HEIGHT);
  const keyboardOffset = useRef(new Animated.Value(0)).current;
  const activeSurfaceRef = useRef(activeSurface);
  activeSurfaceRef.current = activeSurface;

  useEffect(() => {
    // 以 Android 实际键盘事件计算避让；表情和工具面板各自持有空间。
    const showSubscription = Keyboard.addListener('keyboardDidShow', (event: KeyboardEvent) => {
      const nextHeight = Math.round(event.endCoordinates.height);
      setSurfaceHeight(nextHeight);
      const ownsAvoidance = activeSurfaceRef.current === 'none' || activeSurfaceRef.current === 'keyboard';
      if (activeSurfaceRef.current === 'none') setActiveSurface('keyboard');
      keyboardOffset.setValue(ownsAvoidance ? nextHeight : 0);
    });
    const hideSubscription = Keyboard.addListener('keyboardDidHide', () => {
      keyboardOffset.setValue(0);
      if (activeSurfaceRef.current === 'keyboard') setActiveSurface('none');
    });

    return () => {
      Keyboard.dismiss();
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, [keyboardOffset]);

  const dismiss = useCallback(() => {
    Keyboard.dismiss();
    setActiveSurface('none');
  }, []);

  return {
    activeSurface,
    setActiveSurface,
    dismiss,
    keyboardOffset,
    surfaceHeight,
  };
}
