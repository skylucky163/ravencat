/** 执行通话占用、拉黑、模型配置和 Android 权限预检。 */

import { getIncomingCallUnavailableReason, requestNotificationPermission } from '@platform/device';
import type { ICallRepository } from '../../domain/CallRepository';
import type { CallAIConfig } from '../../domain/CallAIConfig';
import type { CallDirection } from '../../domain/CallSession';
import type { CallPreflightOptions, CallPreflightResult } from './CallRuntimeTypes';
import { getCallRuntimeDependencies } from './CallRuntimeDependencies';

export async function readPrivateCallBlockReason(assistantId: string, direction: CallDirection): Promise<string | null> {
  const { userAt, assistantAt } = await getCallRuntimeDependencies().getPrivateContactBlock(assistantId);
  if (userAt !== null && assistantAt !== null) return '双方已互相拉黑，无法通话';
  if (userAt !== null) return direction === 'incoming' ? '用户已拉黑你，无法发起来电' : '你已拉黑该 AI，无法通话';
  if (assistantAt !== null) return direction === 'incoming' ? '你已拉黑用户，无法发起来电' : '该 AI 已拉黑你，无法通话';
  return null;
}

export async function runCallPreflight(
  callRepository: ICallRepository,
  aiConfig: CallAIConfig,
  direction: CallDirection,
  options: CallPreflightOptions
): Promise<CallPreflightResult> {
  const blockReason = aiConfig.isBlocked ? '该 AI 当前不可接通' : await readPrivateCallBlockReason(aiConfig.id, direction);
  if (blockReason !== null) {
    return { ok: false, errorMessage: blockReason, endReason: 'blocked' };
  }

  if (options.requiresActiveDevice) {
    const deviceUnavailableReason = await getIncomingCallUnavailableReason();
    if (deviceUnavailableReason) {
      return {
        ok: false,
        errorMessage: deviceUnavailableReason === 'deviceLocked'
          ? '手机当前处于锁屏状态，本次未发起来电。'
          : '手机当前熄屏或处于休眠状态，本次未发起来电。',
        endReason: null,
        deviceUnavailableReason,
      };
    }
  }

  if (await callRepository.getActiveSession()) {
    return { ok: false, errorMessage: '当前已有通话正在进行', endReason: 'busy' };
  }

  if (!aiConfig.apiBaseUrl || !aiConfig.apiKey || !aiConfig.model) {
    return {
      ok: false,
      errorMessage: direction === 'outgoing' ? '对方暂时无法接通' : '来电链路未配置完整',
      endReason: 'preflightFailed',
    };
  }

  if (options.requiresNotification && !(await requestNotificationPermission())) {
    return {
      ok: false,
      errorMessage: '通知权限未开启，无法显示 AI 来电提示',
      endReason: 'permissionDenied',
    };
  }

  if (options.requiresCamera && !(await getCallRuntimeDependencies().native.requestCallCameraPermission()).granted) {
    return {
      ok: false,
      errorMessage: '相机权限未开启，无法启用视频画面',
      endReason: 'permissionDenied',
    };
  }

  return { ok: true, errorMessage: null, endReason: null };
}
