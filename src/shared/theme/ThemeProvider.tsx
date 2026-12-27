import React, { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  ChatColorOverrides,
  ChatColorToken,
  PresentationTheme,
  PresentationThemeId,
  ThemeContextValue,
} from './types';
import { DEFAULT_THEME_ID, getThemeById, getThemeSelectionDisabledReason, AVAILABLE_THEMES } from './themeRegistry';
import {
  loadChatColorOverrides,
  loadStoredThemeId,
  loadGlassBlurRadius,
  saveChatColorOverrides,
  saveThemeId,
  saveGlassBlurRadius,
} from './themeStorage';
import {
  DEFAULT_CHAT_FOOTER_SETTINGS,
  loadChatFooterSettings,
  saveChatFooterSettings,
  type ChatFooterImageRef,
  type ChatFooterSettings,
} from './chatFooterSettings';

export const ThemeContext = createContext<ThemeContextValue | null>(null);

interface ThemeProviderProps {
  children: ReactNode;
}

/** 将覆盖层合并到主题的 chat 颜色上，返回新的主题对象。 */
function applyChatColorOverrides(
  base: PresentationTheme,
  overrides: ChatColorOverrides
): PresentationTheme {
  if (Object.keys(overrides).length === 0) {
    return base;
  }
  return {
    ...base,
    colors: {
      ...base.colors,
      chat: {
        ...base.colors.chat,
        ...overrides,
      },
    },
  };
}

interface ThemeSelection {
  themeId: PresentationThemeId;
  chatColorOverrides: ChatColorOverrides;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({ children }) => {
  const [selection, setSelection] = useState<ThemeSelection>({ themeId: DEFAULT_THEME_ID, chatColorOverrides: {} });
  const currentSelection = useRef(selection);
  const switchRequest = useRef(0);
  const [glassBlurRadius, setGlassBlurRadiusState] = useState<number>();
  const [chatFooter, setChatFooterState] = useState<ChatFooterSettings>(DEFAULT_CHAT_FOOTER_SETTINGS);

  const updateSelection = useCallback((next: ThemeSelection) => {
    currentSelection.current = next;
    setSelection(next);
  }, []);

  useEffect(() => {
    let isMounted = true;

    const init = async () => {
      const [storedId, storedBlurRadius, storedChatFooter] = await Promise.all([
        loadStoredThemeId(), loadGlassBlurRadius(), loadChatFooterSettings(),
      ]);
      const storedOverrides = await loadChatColorOverrides(storedId);
      if (isMounted) {
        if (switchRequest.current === 0 && currentSelection.current === initialSelection) {
          updateSelection({ themeId: storedId, chatColorOverrides: storedOverrides });
        }
        setGlassBlurRadiusState(storedBlurRadius);
        setChatFooterState(storedChatFooter);
      }
    };

    const initialSelection = currentSelection.current;
    void init();

    return () => {
      isMounted = false;
    };
  }, [updateSelection]);

  const setThemeId = useCallback(async (nextId: PresentationThemeId) => {
    const disabledReason = getThemeSelectionDisabledReason(nextId);
    if (disabledReason) {
      throw new Error(disabledReason);
    }
    const request = ++switchRequest.current;
    if (nextId !== currentSelection.current.themeId) {
      const storedOverrides = await loadChatColorOverrides(nextId);
      // 外观页一次发布主题及其配色，后发的选择不能被较晚返回的读取覆盖。
      if (request !== switchRequest.current) return;
      updateSelection({ themeId: nextId, chatColorOverrides: storedOverrides });
    }
    await saveThemeId(nextId);
  }, [updateSelection]);

  const updateChatColorOverride = useCallback(async (token: ChatColorToken, color?: string) => {
    const { themeId, chatColorOverrides } = currentSelection.current;
    const nextOverrides = { ...chatColorOverrides };
    if (color === undefined) delete nextOverrides[token];
    else nextOverrides[token] = color;
    updateSelection({ themeId, chatColorOverrides: nextOverrides });
    await saveChatColorOverrides(themeId, nextOverrides);
  }, [updateSelection]);

  const resetChatColorOverride = useCallback(
    (token: ChatColorToken) => updateChatColorOverride(token),
    [updateChatColorOverride]
  );

  const setGlassBlurRadius = useCallback(async (radius: number) => {
    setGlassBlurRadiusState(radius);
    await saveGlassBlurRadius(radius);
  }, []);

  const setChatFooterText = useCallback(async (text: string | null) => {
    const next: ChatFooterSettings = {
      ...chatFooter,
      text: text && text.trim() ? text : null,
    };
    setChatFooterState(next);
    await saveChatFooterSettings(next);
  }, [chatFooter]);

  const setChatFooterImage = useCallback(async (image: ChatFooterImageRef | null) => {
    const next: ChatFooterSettings = { ...chatFooter, image };
    setChatFooterState(next);
    await saveChatFooterSettings(next);
  }, [chatFooter]);

  const { themeId, chatColorOverrides } = selection;
  const theme = useMemo<PresentationTheme>(() => {
    const baseTheme = applyChatColorOverrides(getThemeById(themeId), chatColorOverrides);
    if (!baseTheme.effects.glass.enabled || glassBlurRadius === undefined) return baseTheme;
    return {
      ...baseTheme,
      effects: {
        ...baseTheme.effects,
        glass: { ...baseTheme.effects.glass, blurRadius: glassBlurRadius },
      },
    };
  }, [themeId, chatColorOverrides, glassBlurRadius]);

  const value: ThemeContextValue = {
    theme,
    themeId,
    setThemeId,
    availableThemes: AVAILABLE_THEMES,
    chatColorOverrides,
    setChatColorOverride: updateChatColorOverride,
    resetChatColorOverride,
    setGlassBlurRadius,
    chatFooter,
    setChatFooterText,
    setChatFooterImage,
  };

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
};
