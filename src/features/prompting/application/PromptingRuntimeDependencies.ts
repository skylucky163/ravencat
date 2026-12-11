/** 保存由 Host 注入的只读提示词目录能力。 */

import type { PromptDefaultsRepository } from '../domain/PromptDefaults';
import { createRuntimeSlot } from '@shared/runtime/RuntimeSlot';
import type { PromptCatalogReader } from '../domain/PromptCatalogReader';
import type {
  PromptBindingRepository,
  PromptCustomBlockRepository,
  PromptPresetRepository,
  AssistantPromptConfigurationRepository,
} from '../domain/PromptingRepositories';
import type {
  PromptPresetDefinition,
  PromptScenarioId,
} from '@shared/prompt';

export interface SystemPromptPresetReader {
  get(scenarioId: PromptScenarioId): PromptPresetDefinition;
}

export interface PromptAssistantSummary {
  id: string;
  name: string;
  nickname?: string | null;
  model: string;
  avatar: string | null;
  persona: string;
  enableTools: boolean;
  allowMultipleBubbles: boolean;
  isHostAI: boolean;
  isInHostCooldown?: boolean;
}

/** 选择编辑对象只需要身份与主理标记，不读取模型密钥或人设正文。 */
export interface PromptAssistantOption {
  id: string;
  name: string;
  isHostAI: boolean;
  isInHostCooldown?: boolean;
}

export interface PromptingRuntimeDependencies {
  defaults: PromptDefaultsRepository;
  catalog: PromptCatalogReader;
  systemPresets: SystemPromptPresetReader;
  customBlocks: PromptCustomBlockRepository;
  presets: PromptPresetRepository;
  bindings: PromptBindingRepository;
  assistantPrompts: AssistantPromptConfigurationRepository;
  assistants: {
    listOptions(): Promise<PromptAssistantOption[]>;
    list(): Promise<PromptAssistantSummary[]>;
  };
  summary: {
    getGenerationState(assistantId: string): Promise<{ primaryEnabled: boolean; secondaryEnabled: boolean }>;
  };
  tools: {
    list(assistantId?: string): Promise<{
      name: string;
      description: string;
      defaultEnabled: boolean;
      mutating: boolean;
      callOnly: boolean;
      owner: string;
      hostOnly: boolean;
      cooldownOnly?: boolean;
      packageId?: string;
      unavailableReason?: string;
    }[]>;
    listOverrides(assistantId: string): Promise<{ toolName: string; enabled: boolean }[]>;
    set(assistantId: string, toolName: string, enabled: boolean): Promise<void>;
  };
}

const promptingRuntimeSlot = createRuntimeSlot<PromptingRuntimeDependencies>('Prompting');

export function configurePromptingRuntimeDependencies(
  dependencies: PromptingRuntimeDependencies
): void {
  promptingRuntimeSlot.configure(dependencies);
}

export function getPromptingRuntimeDependencies(): PromptingRuntimeDependencies {
  return promptingRuntimeSlot.get();
}
