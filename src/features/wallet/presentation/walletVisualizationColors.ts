/** 从统一主题派生 Wallet 图表与金额语义颜色。 */

import { getThemeById } from '@shared/theme';

const { feedback } = getThemeById('default-light').colors;

/** 支出文字/标记色 */
export const EXPENSE_COLOR = feedback.error;

/** 收入文字/标记色 */
export const INCOME_COLOR = feedback.success;

