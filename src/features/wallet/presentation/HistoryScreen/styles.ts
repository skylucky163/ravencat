/**
 * @fileoverview HistoryScreen 样式
 */

import { StyleSheet } from 'react-native';
import { useThemedStyles } from '@shared/theme';
import type { PresentationTheme } from '@shared/theme';
import { EXPENSE_COLOR, INCOME_COLOR } from '../walletVisualizationColors';

const createStyles = (theme: PresentationTheme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background.screen,
    },
    content: {
      flex: 1,
    },
    // CardList 样式
    listContainer: {
      paddingHorizontal: theme.spacing.lg,
      paddingBottom: 20,
    },
    // 卡片通用样式
    card: {
      backgroundColor: theme.colors.surface.default,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border.default,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.lg,
      marginBottom: 10,
    },
    cardHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 8,
    },
    cardTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text.primary,
    },
    cardSubtitle: {
      fontSize: 12,
      color: theme.colors.text.tertiary,
    },
    cardBody: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    cardAmount: {
      fontSize: 18,
      fontWeight: '600',
    },
    expenseText: {
      color: EXPENSE_COLOR,
    },
    incomeText: {
      color: INCOME_COLOR,
    },
    emptyText: {
      fontSize: 14,
      color: theme.colors.text.tertiary,
    },
    // 加载状态
    loadingContainer: {
      paddingVertical: 20,
      alignItems: 'center',
    },
  });

export const useHistoryStyles = () => useThemedStyles(createStyles);
