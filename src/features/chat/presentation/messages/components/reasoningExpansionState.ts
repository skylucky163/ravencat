/** 展开意图归会话列表所有，尺寸仍归可回收的卡片实例所有。 */
import { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { useRecyclingState } from '@shopify/flash-list';
import { releaseTextSelectionFocus } from '@platform/device';

export const ReasoningExpansionContext = createContext<Set<string | number> | null>(null);

export function useReasoningExpansion(key: string | number): [boolean, () => Promise<void>] {
  const expandedKeys = useContext(ReasoningExpansionContext)!;
  const [expanded, setExpanded] = useRecyclingState(() => expandedKeys.has(key), [expandedKeys, key]);
  const toggleRequest = useRef(0);

  useLayoutEffect(() => () => {
    // 列表项回收或思维链随行动卡卸载后，迟到的原生响应不能再改写展开意图。
    toggleRequest.current += 1;
  }, [expandedKeys, key]);

  const toggle = useCallback(async () => {
    const request = ++toggleRequest.current;
    if (expanded) {
      // 先释放原生焦点，再卸载可选正文。
      await releaseTextSelectionFocus();
      if (request !== toggleRequest.current) return;
      expandedKeys.delete(key);
    } else {
      expandedKeys.add(key);
    }
    setExpanded(!expanded);
  }, [expanded, expandedKeys, key, setExpanded]);

  return [expanded, toggle];
}
