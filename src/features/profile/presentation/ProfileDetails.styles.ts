import { StyleSheet } from 'react-native';
import type { PresentationTheme } from '@shared/theme';

export const createProfileDetailsStyles = (theme: PresentationTheme) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background.screen },
  loading: { padding: theme.spacing.xl },
  loadingError: { color: theme.colors.feedback.error, marginBottom: theme.spacing.md },
});
