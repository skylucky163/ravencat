import React, { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { ActivityIndicator, BackHandler } from 'react-native';

import { useCallRuntime } from './CallRuntimeProvider';
import CallActiveScreen from './CallActiveScreen';
import CallIncomingScreen from './CallIncomingScreen';
import { aiCallRuntimeService } from '../application/runtime/AICallRuntimeService';
import type { CallSession } from '../domain/CallSession';
import { EmptyState } from '@shared/ui';

interface CallScreenProps {
  callId: string;
  admittedCall: CallSession | null;
  onClose: () => void;
  onMinimize: () => void;
}

export default function CallScreen({ callId, admittedCall, onClose, onMinimize }: CallScreenProps) {
  const runtime = useCallRuntime(callId);
  const incoming = useSyncExternalStore(
    subscribeIncomingPresentation,
    () => aiCallRuntimeService.getIncomingPresentation(callId),
  );
  const call = incoming ?? runtime?.call ?? admittedCall;
  const state = call?.state;
  const exitHandledRef = useRef(false);
  const close = useCallback(() => {
    if (exitHandledRef.current) return;
    exitHandledRef.current = true;
    onClose();
  }, [onClose]);

  // 接听时先保持原页面，直到媒体视图已投影真实的接通状态。
  const showIncoming = call?.direction === 'incoming' && (runtime?.call?.state !== 'active' || runtime.isLoading);

  const isTerminalState = state === 'ended' || state === 'missed' || state === 'rejected' || state === 'failed';

  // 系统返回键与左上角返回对齐：通话进行中最小化为悬浮窗，结束态/找不到通话时直接关闭。
  // 必须返回 true 阻止默认 pop，否则路由退出后 Host 的 restoreActiveCallScreen
  // 因未登记自动恢复抑制会立即重新挂载通话页。
  useEffect(() => {
    const onHardwareBackPress = () => {
      if (!showIncoming && !isTerminalState) {
        onMinimize();
      } else {
        close();
      }
      return true;
    };

    const subscription = BackHandler.addEventListener('hardwareBackPress', onHardwareBackPress);
    return () => subscription.remove();
  }, [close, isTerminalState, onMinimize, showIncoming]);

  useEffect(() => {
    // 终态即退出展示；媒体退场仍由 Headless 宿主等待，不阻塞返回原位置。
    if (isTerminalState || runtime?.shouldExit) {
      close();
    }
  }, [close, isTerminalState, runtime?.shouldExit]);

  if (isTerminalState || runtime?.shouldExit || exitHandledRef.current) {
    return null;
  }

  if (showIncoming) return <CallIncomingScreen call={call} />;

  if (!runtime) return <ActivityIndicator />;

  if (!runtime.isLoading && !runtime.call) {
    return (
      <EmptyState
        title="找不到这次通话"
        description="通话记录可能已被删除，或链接已经失效。"
        actionText="返回"
        onAction={close}
      />
    );
  }

  return <CallActiveScreen callId={callId} onMinimize={onMinimize} runtime={runtime} />;
}

function subscribeIncomingPresentation(listener: () => void): () => void {
  return aiCallRuntimeService.subscribeIncomingPresentation(listener);
}
