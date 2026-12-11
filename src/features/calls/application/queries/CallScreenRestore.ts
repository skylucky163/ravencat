import type { CallSession } from '../../domain/CallSession';
import { isCallTerminalState } from '../runtime/CallRuntimeHelpers';

/** 自有通话页覆盖响铃与执行期，终态地址不能再次进入。 */
export function shouldRestoreCallScreen(call: CallSession): boolean {
  return !isCallTerminalState(call.state);
}
