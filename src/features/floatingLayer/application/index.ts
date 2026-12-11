/** 悬浮交互设置页面使用的应用层入口。 */
export {
  loadFloatingInteractionState,
  reconcileFloatingInteraction,
  FloatingInteractionOverlayPermissionError,
  setFloatingInteractionEnabled,
} from './FloatingInteractionFacade';
export type {
  FloatingInteractionState,
} from './FloatingInteractionFacade';

export {
  deleteBubbleSkin,
  importBubbleSkin,
  listBubbleSkins,
  renameBubbleSkin,
  selectBubbleSkin,
  updateBubbleSkinImage,
  setBubbleSize,
} from './BubbleSkinFacade';
