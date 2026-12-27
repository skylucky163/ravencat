/** 向界面暴露全体 AI 日程的设置与启停事实，隐藏具体仓储实现。 */

import {
  extractUserProtectedPackages,
} from '@features/phoneTools';
import type {
  CompanionSettings,
  UpdateCompanionSettingsInput,
} from '../domain/CompanionSettings';
import type { CompanionState } from '../domain/CompanionState';
import type { CompanionErrorCode } from './CompanionError';
import { getCompanionRuntimeDependencies } from './CompanionRuntimeDependencies';
import {
  activateCompanionScheduling,
  disableCompanionScheduling,
  reconcileAIScheduleProjections,
} from './AIScheduleProjectionOwner';
import { refreshLongingAfterSchedule } from './LongingEngine';

export interface CompanionProductState {
  settings: CompanionSettings;
  state: CompanionState;
}

export async function loadCompanionProductState(): Promise<CompanionProductState> {
  const dependencies = getCompanionRuntimeDependencies();
  const repositories = dependencies.repositories;
  const [settings, persistedState] = await Promise.all([
    repositories.companionSettings.ensureDefault(),
    repositories.companionState.ensureDefault(),
  ]);
  let state = persistedState;
  if (state.activationStatus === 'disabling') {
    state = await disableCompanionScheduling({
      failureCode: persistedState.lastFailureCode,
    });
  }
  return { settings, state };
}

export async function updateCompanionProductSettings(
  updates: UpdateCompanionSettingsInput,
): Promise<CompanionSettings> {
  const settings = await getCompanionRuntimeDependencies().repositories.companionSettings.update(
    updates.userScreenCaptureBlacklist === undefined
      ? updates
      : {
          ...updates,
          userScreenCaptureBlacklist: extractUserProtectedPackages(
            updates.userScreenCaptureBlacklist,
          ),
        },
  );
  if (updates.followUpEnabled !== undefined || updates.followUpIntervalMinutes !== undefined) {
    await reconcileAIScheduleProjections();
    if (updates.followUpEnabled === false) {
      await refreshLongingAfterSchedule();
    }
  }
  return settings;
}

export async function loadCompanionUserScreenCaptureBlacklist(): Promise<string[]> {
  const settings = await getCompanionRuntimeDependencies()
    .repositories.companionSettings.ensureDefault();
  return extractUserProtectedPackages(
    settings.userScreenCaptureBlacklist,
  );
}

export async function updateCompanionUserScreenCaptureBlacklist(
  packageNames: string[],
): Promise<string[]> {
  const settings = await updateCompanionProductSettings({
    userScreenCaptureBlacklist: packageNames,
  });
  return settings.userScreenCaptureBlacklist.slice();
}

/** 开启只提交用户意图。 */
export async function activateCompanionProductState(): Promise<CompanionState> {
  return activateCompanionScheduling();
}

export interface DisableCompanionInput {
  failureCode?: CompanionErrorCode | null;
}

/** 关闭时暂停日程投影，保留计划和历史；开启后不补跑错过的机会。 */
export async function disableCompanionProductState(
  input: DisableCompanionInput = {},
): Promise<CompanionState> {
  return disableCompanionScheduling({
    failureCode: input.failureCode ?? null,
  });
}
