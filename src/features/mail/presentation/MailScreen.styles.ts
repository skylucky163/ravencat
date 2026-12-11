import { StyleSheet } from 'react-native';
import { AVATAR_SIZE_MAP } from '@shared/avatar/avatarConstants';
import type { PresentationTheme } from '@shared/theme';

export const createMailStyles = (theme: PresentationTheme) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background.screen },
  list: { padding: theme.spacing.lg, gap: theme.spacing.md },
  round: {
    padding: theme.spacing.lg, borderRadius: theme.radius.lg, gap: theme.spacing.md,
    borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default,
  },
  letter: { gap: theme.spacing.sm },
  letterDivider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.border.default },
  replySource: {
    padding: theme.spacing.md, gap: theme.spacing.sm, borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface.muted,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.sm },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  headerAction: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sender: { ...theme.typography.body, color: theme.colors.text.primary, flexShrink: 1 },
  threadSubject: { ...theme.typography.titleLarge, color: theme.colors.text.primary },
  threadHeading: { gap: theme.spacing.md },
  body: { ...theme.typography.body, color: theme.colors.text.primary },
  secondary: { ...theme.typography.caption, color: theme.colors.text.secondary },
  unread: { height: 7, width: 7, borderRadius: 4, backgroundColor: theme.colors.brand.primary },
  error: { color: theme.colors.feedback.error },
  empty: { ...theme.typography.body, color: theme.colors.text.secondary, textAlign: 'center', marginTop: theme.spacing.xl },
  footer: { padding: theme.spacing.lg },
  inboxScreen: { flex: 1, backgroundColor: theme.colors.background.screen },
  avatarRail: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  avatarRailContent: {
    // 渐隐宽度与两端留白一致，滚到边缘时选中描边仍完整可见。
    flexDirection: 'row',
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  avatarRing: {
    padding: 2,
    borderRadius: theme.radius.round,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  selectedAvatarRing: { borderColor: '#3A9BEF' },
  avatarUnread: {
    position: 'absolute', top: 1, right: 1, width: 10, height: 10, borderRadius: theme.radius.round,
    backgroundColor: theme.colors.feedback.error,
  },
  avatarPlaceholder: {
    width: AVATAR_SIZE_MAP.medium.container,
    height: AVATAR_SIZE_MAP.medium.container,
    borderRadius: theme.radius.round,
    backgroundColor: theme.colors.surface.muted,
  },
  inboxList: { flex: 1 },
  previewRow: { paddingHorizontal: theme.spacing.lg, paddingVertical: theme.spacing.md, gap: theme.spacing.xs },
  previewPressed: { backgroundColor: theme.colors.surface.muted },
  previewDivider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.border.default, marginHorizontal: theme.spacing.lg },
  previewAddress: { ...theme.typography.bodySmall, color: theme.colors.text.secondary, flex: 1 },
  previewSubjectRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  previewSubject: { ...theme.typography.title, color: theme.colors.text.primary, flex: 1 },
  unreadSubject: { fontWeight: '700' },
  previewBody: { ...theme.typography.bodySmall, color: theme.colors.text.secondary },
});
