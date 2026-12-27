/**
 * @fileoverview 视图切换器组件
 */

import React from 'react';
import { SegmentedTabs } from '@shared/ui';
import type { ViewType } from '../../historyTypes';

interface ViewSwitcherProps {
  currentView: ViewType;
  onChange: (view: ViewType) => void;
}

const VIEW_OPTIONS: { value: ViewType; label: string }[] = [
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'year', label: '年' },
];

export function ViewSwitcher({ currentView, onChange }: ViewSwitcherProps) {
  return <SegmentedTabs options={VIEW_OPTIONS} value={currentView} onChange={onChange} />;
}
