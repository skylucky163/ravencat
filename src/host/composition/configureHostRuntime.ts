/** 只执行一次的前台宿主运行时装配入口。 */
import { configureChatCallGateway } from '@features/chat/composition';
import { getActiveCallSnapshot, subscribeActiveCall, startOutgoingCall } from '@features/calls';
import { configureWalletRuntime } from '@features/wallet';

import { createWalletChatReplyGateway } from './createWalletChatReplyGateway';
import { configureBackgroundExecutionRuntime } from './configureBackgroundExecutionRuntime';
import { configureAuxiliaryModelInitializationRuntime } from './configureAuxiliaryModelInitialization';
import { configureStickerAnnotationQueue } from '../runtime/StickerAnnotationQueueCoordinator';
import { configureStickerEmbeddingQueue } from '../runtime/StickerEmbeddingQueueCoordinator';
import { configureMomentsRuntime } from './configureMomentsRuntime';

let configured = false;

export function configureHostRuntime(): void {
  if (configured) {
    return;
  }
  configured = true;

  // 自定义 JS 入口已在路由加载前装配共用能力。这里复用同一入口，再补齐界面所需依赖。
  configureBackgroundExecutionRuntime();

  configureAuxiliaryModelInitializationRuntime();
  configureMomentsRuntime();
  configureStickerAnnotationQueue();
  configureStickerEmbeddingQueue();
  configureChatCallGateway({
    getActiveCallSnapshot,
    subscribeActiveCall,
    startOutgoingCall,
  });
  configureWalletRuntime(createWalletChatReplyGateway());
}
