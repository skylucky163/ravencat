/** AI 个人主页与资料读取外壳的主题样式；列表与字段编辑复用 shared/ui。 */
import { StyleSheet } from 'react-native';
import type { PresentationTheme } from '@shared/theme';

export const createAssistantProfileStyles = (theme: PresentationTheme) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background.screen },
  profileScroll: { flex: 1, backgroundColor: theme.colors.background.screen },
  profileContent: { paddingBottom: 48 },
  cover: { height: 190 },
  profileBody: { alignItems: 'center', paddingHorizontal: theme.spacing.xxl, paddingBottom: theme.spacing.xl },
  profileAvatar: { width: 80, height: 80, marginTop: -40, borderRadius: 40, borderWidth: 3, borderColor: theme.colors.brand.onPrimary, backgroundColor: theme.colors.brand.onPrimary, alignItems: 'center', justifyContent: 'center', ...theme.shadow.md },
  nameRow: { marginTop: theme.spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.spacing.xs, maxWidth: '100%' },
  name: { flexShrink: 1, color: theme.colors.text.primary, fontSize: 26, fontWeight: '600', textAlign: 'center' },
  footer: {
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.light,
  },
  signature: { marginTop: theme.spacing.sm, color: theme.colors.text.secondary, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  profileSections: { gap: theme.spacing.md, ...(theme.effects.glass.enabled ? { paddingHorizontal: theme.spacing.lg } : {}) },
  empty: { color: theme.colors.text.tertiary, fontSize: 14, lineHeight: 24, textAlign: 'center' },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: theme.spacing.lg },
});
