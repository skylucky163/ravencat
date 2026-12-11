export type {
  PresentationTheme,
  PresentationThemeId,
  PresentationThemeMode,
  ThemeColors,
  ThemeGlassMaterial,
  ThemeContextValue,
  ChatColorOverrides,
  ChatColorToken,
} from './types';

export { ThemeProvider } from './ThemeProvider';
export { useTheme, useThemeContext } from './useTheme';
export { GLASS_BLUR_RANGE } from './glassBlur';
export { useThemedStyles } from './useThemedStyles';
export { THEME_REGISTRY, DEFAULT_THEME_ID, getThemeById, isValidThemeId, AVAILABLE_THEMES } from './themeRegistry';
export {
  getChatInteractionProfile,
  getChatPresentationVariant,
  isMoonKimiTheme,
  isPaperNoteTheme,
  supportsChatBubbleSkins,
} from './themeVariants';
export {
  loadStoredThemeBackupState,
  parseStoredThemeBackupState,
  restoreStoredThemeBackupState,
} from './themeStorage';
export type { StoredThemeBackupState } from './themeStorage';
export type { ChatFooterSettings } from './chatFooterSettings';
export { DEFAULT_CHAT_FOOTER_SETTINGS } from './chatFooterSettings';

export type { ChatInteractionProfile } from './themeVariants';

export { ThemedSurface } from './components/ThemedSurface';
export { GlassSurface } from './components/GlassSurface';
export {
  APP_GLASS_SCENE_ID,
  GlassBackdrop,
  GlassSceneProvider,
  getChatGlassSceneId,
  useGlassSceneId,
} from './components/GlassScene';

export type {
  ChatWallpaperOverrides,
  WallpaperContextValue,
  WallpaperMode,
  WallpaperSelection,
  StoredWallpaperState,
} from './wallpaper';

export {
  AppBackground,
  DefaultGlassBackdrop,
  WallpaperProvider,
  useWallpaper,
} from './wallpaper';
