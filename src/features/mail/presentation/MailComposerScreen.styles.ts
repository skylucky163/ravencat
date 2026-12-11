import { StyleSheet } from 'react-native';
import type { PresentationTheme } from '@shared/theme';

export const createMailComposerStyles = (theme: PresentationTheme) => StyleSheet.create({
  screen: { flex: 1 },
  loading: { flex: 1, justifyContent: 'center' },
  form: { padding: theme.spacing.lg, gap: theme.spacing.lg },
  addressCard: {
    padding: theme.spacing.lg,
    borderRadius: theme.radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    gap: theme.spacing.lg,
  },
  recipientSection: {
    paddingBottom: theme.spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  replyRecipient: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.sm, minHeight: 36,
  },
  recipientName: { ...theme.typography.bodySmall, color: theme.colors.text.primary, flexShrink: 1 },
  label: { ...theme.typography.bodySmall, fontWeight: '500', color: theme.colors.text.secondary },
  replySubject: { gap: theme.spacing.sm },
  subject: { ...theme.typography.titleSmall, color: theme.colors.text.primary },
  letterCard: {
    padding: theme.spacing.lg,
    borderRadius: theme.radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
  },
  field: { marginBottom: 0 },
  bodyInput: { minHeight: 216, maxHeight: 360, lineHeight: 24 },
  footer: {
    padding: theme.spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
    gap: theme.spacing.sm,
  },
  error: { ...theme.typography.bodySmall, color: theme.colors.feedback.error },
});
