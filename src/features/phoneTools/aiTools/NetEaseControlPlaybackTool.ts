/** 向网易云当前活动播放会话派发控制请求，不自动观察最终状态。 */

import type { Tool, ToolContext } from '@shared/aiTools';
import {
  type controlNetEasePlayback,
  NetEasePlaybackError,
} from '../application/NetEasePlayback';
import type { NetEasePlaybackCommand } from '../application/NetEasePlaybackRuntimeDependencies';
import {
  netEaseToolFailure,
  netEaseToolSuccess,
  runNetEaseToolAsCurrentHost,
} from './NetEaseToolExecution';

export interface NetEaseControlPlaybackArgs {
  command: NetEasePlaybackCommand;
}

export const netEaseControlPlaybackDefinition = {
  name: 'netease_control_playback',
  description: '暂停、继续或切歌。发出指令后想知道结果，再用 netease_get_playback_state 看一眼。',
  parameters: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        enum: ['pause', 'resume', 'next', 'previous'],
        description: '想做的操作',
      },
    },
    required: ['command'],
    additionalProperties: false,
  },
} as const;

export type ControlNetEasePlaybackCapability = typeof controlNetEasePlayback;

export function createNetEaseControlPlaybackTool(
  controlPlayback: ControlNetEasePlaybackCapability,
): Tool<NetEaseControlPlaybackArgs, ToolContext> {
  return {
    name: netEaseControlPlaybackDefinition.name,
    definition: netEaseControlPlaybackDefinition,
    execute: (args, context) => runNetEaseToolAsCurrentHost(context, async () => {
      try {
        const result = await controlPlayback(args.command);
        return netEaseToolSuccess(
          'playback_command_dispatched: 播放控制请求已经派发给网易云；最终播放状态尚未重新确认。',
          result,
        );
      } catch (error) {
        if (!(error instanceof NetEasePlaybackError)) throw error;
        return netEaseToolFailure({ code: error.reason, message: error.message });
      }
    }),
  };
}
