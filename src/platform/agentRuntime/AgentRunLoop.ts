/** 执行唯一的模型 turn 与串行工具批次状态机，不拥有业务或持久化实现。 */
import type {
  AgentToolDescriptor,
  AgentTask,
  ModelTransportMode,
} from '@shared/aiTools';
import { aiHttpDiagnostics } from '@platform/ai';
import type {
  ModelEvent,
  ModelHistoryItem,
  ModelToolCall,
  ModelTurnResult,
} from '@platform/ai';
import type { PromptToolInstructions } from '@shared/prompt';
import {
  AgentBudgetGuard,
  type AgentClock,
  AGENT_TOOL_BATCH_TIMEOUT_MS,
  AgentModelTurnTimeoutError,
  AgentToolExecutionTimeoutError,
  AgentOperationGuard,
} from './AgentRuntimeGuards';
import type { AgentRunEventSink } from './AgentRunEvent';
import {
  appendModelHistory,
  AgentRuntimeTerminalError,
  markStepCompleted,
  terminalCodeForAgentCancellation,
  appendToolResultHistory,
  type AgentToolOutcome,
  type AgentRunState,
  type AgentStepRecord,
} from './AgentRunState';
import { AgentToolExecutor } from './AgentToolExecutor';
import type { AgentToolRegistry } from './AgentToolRegistry';

export interface AgentModelTurnRequest {
  task: AgentTask;
  history: readonly ModelHistoryItem[];
  tools: readonly AgentToolDescriptor[];
  toolBudget: {
    remainingToolCalls: number;
    maxToolCallsPerStep: number;
    forceFinalResponse: boolean;
  };
  transport: ModelTransportMode;
  /** Host 固定的已授权用途目录与本次请求的展开状态。 */
  toolInstructions?: PromptToolInstructions;
  signal: AbortSignal;
  runId?: string;
  stepIndex?: number;
}
export interface AgentRunModelGateway {
  runTurn(
    request: AgentModelTurnRequest,
    emitModelEvent?: (event: ModelEvent) => void | Promise<void>
  ): Promise<ModelTurnResult>;
}
export interface AgentDeferredToolPackageHint {
  packageId: string;
  loaderToolName: string;
}
interface ToolCorrection {
  code: 'TOOL_NOT_FOUND' | 'TOOL_PACKAGE_NOT_OPEN';
  modelContent: string;
}
export interface AgentRunLoopContext {
  signal: AbortSignal;
  eventSink?: AgentRunEventSink;
  /** 每次请求的可见集合；只能从 task 已授权工具中收窄。 */
  resolveVisibleToolNames?: () => readonly string[];
  /** 已授权但需先按需拆包的工具包提示；未授权或未知工具返回 undefined。 */
  resolveDeferredToolPackage?: (toolName: string) => AgentDeferredToolPackageHint | undefined;
}
export interface AgentRunLoopDependencies {
  modelGateway: AgentRunModelGateway;
  registry: AgentToolRegistry;
  budgetGuard: AgentBudgetGuard;
  operationGuard: AgentOperationGuard;
  toolExecutor: AgentToolExecutor;
  clock: AgentClock;
}
export class AgentRunLoop {
  constructor(private readonly dependencies: AgentRunLoopDependencies) {}
  async execute(
    state: AgentRunState,
    context: AgentRunLoopContext,
  ): Promise<void> {
    await emitAgentEvent(context, { type: 'run_started', runId: state.runId, taskId: state.task.id });
    let toolAccessClosed = false;
    while (state.status === 'running') {
      this.dependencies.budgetGuard.assertNotCancelled(context.signal);
      const forceFinalResponse = toolAccessClosed || this.dependencies.budgetGuard.shouldForceFinalResponse(state);
      const stepIndex = state.stepCount + 1;
      await emitAgentEvent(context, { type: 'model_turn_started', runId: state.runId, stepIndex });

      const visibleNames = context.resolveVisibleToolNames?.();
      const authorizedNames = state.task.allowedToolNames;
      const effectiveNames = visibleNames
        ? authorizedNames.filter((name) => visibleNames.includes(name))
        : authorizedNames;
      const effectiveTools = forceFinalResponse
        ? []
        : this.dependencies.registry.listAllowed(
            effectiveNames,
          );
      const turn = await this.runModelTurn(
        state,
        context,
        stepIndex,
        effectiveTools,
        forceFinalResponse,
      );
      // 模型已返回的回合先留在运行结果中，方便失败后诊断；记录不代表允许提案或执行。
      const step = this.recordModelTurn(state, turn, stepIndex);
      const exposedToolNames = new Set(effectiveTools.map((tool) => tool.name));
      const corrections = new Map<string, ToolCorrection>();
      for (const { name } of turn.toolCalls) {
        if (exposedToolNames.has(name)) continue;
        if (effectiveTools.length === 0) {
          void aiHttpDiagnostics.attachProtocolRejection({
            runId: state.runId,
            stepIndex,
            reason: forceFinalResponse ? 'tool_call_in_forced_final_step' : 'tool_call_with_no_exposed_tools',
          });
          throw new AgentRuntimeTerminalError('MODEL_PROTOCOL_ERROR');
        }
        // 调用结构已由模型适配器校验。猜错名字可由模型改正，不能由宿主猜测目标并代执行。
        if (!this.dependencies.registry.get(name)) {
          corrections.set(name, {
            code: 'TOOL_NOT_FOUND',
            modelContent: `工具 ${name} 不可用，整批未执行。请从当前工具中选择并严格按定义填写参数：${[...exposedToolNames].join('、')}。`,
          });
          continue;
        }
        if (!context.resolveVisibleToolNames) continue;
        const deferred = state.task.allowedToolNames.includes(name)
          ? context.resolveDeferredToolPackage?.(name) : undefined;
        if (!deferred || !exposedToolNames.has(deferred.loaderToolName)) {
          void aiHttpDiagnostics.attachProtocolRejection({
            runId: state.runId,
            stepIndex,
            reason: 'tool_package_not_open_unresolvable',
          });
          throw new AgentRuntimeTerminalError('MODEL_PROTOCOL_ERROR');
        }
        corrections.set(name, {
          code: 'TOOL_PACKAGE_NOT_OPEN',
          modelContent: `${name} 尚未加载，本次调用未执行。请先调用 ${deferred.loaderToolName} 加载 ${deferred.packageId}，下一步按工具定义重新调用。`,
        });
      }
      await emitAgentEvent(context, {
        type: 'model_turn_completed',
        runId: state.runId,
        stepIndex,
        hasToolCalls: turn.toolCalls.length > 0,
        ...(corrections.size ? { hasUnexposedTools: true } : {}),
      });
      if (turn.toolCalls.length === 0) {
        markStepCompleted(step, this.dependencies.clock.now());
        await emitStepCompleted(state, step, context);
        if (turn.assistantText.length === 0 && turn.reasoningText.length === 0 && !hasToolProducedUserVisibleOutput(state)) {
          void aiHttpDiagnostics.attachProtocolRejection({
            runId: state.runId,
            stepIndex,
            reason: 'empty_final_turn',
          });
          throw new AgentRuntimeTerminalError('MODEL_PROTOCOL_ERROR');
        }
      } else {
        const batchRejection = this.dependencies.budgetGuard.inspectToolBatch(state, turn.toolCalls);
        if (batchRejection) {
          await rejectAgentToolBatch(
            this.dependencies,
            state,
            step,
            turn.toolCalls,
            batchRejection,
            context
          );
          toolAccessClosed = toolAccessClosed || batchRejection.closeToolAccess;
          markStepCompleted(step, this.dependencies.clock.now());
          await emitStepCompleted(state, step, context);
          continue;
        }
        if (corrections.size > 0) {
          // 依据发出本次模型请求时的暴露快照整批拦截，拆包永远从下一次模型请求生效。
          await rejectUnexposedToolBatch(
            this.dependencies,
            state,
            step,
            turn.toolCalls,
            corrections,
            context,
          );
          markStepCompleted(step, this.dependencies.clock.now());
          await emitStepCompleted(state, step, context);
          continue;
        }

        const batchResult = await executeAgentToolBatch(
          this.dependencies,
          state,
          step,
          turn.toolCalls,
          context
        );
        toolAccessClosed = toolAccessClosed || batchResult.closeToolAccess;
        markStepCompleted(step, this.dependencies.clock.now());
        await emitStepCompleted(state, step, context);
        if (!shouldCompleteAfterToolBatch(step)) {
          continue;
        }
      }

      state.finalText = turn.assistantText;
      this.dependencies.budgetGuard.assertNotCancelled(context.signal);
      throw new AgentRuntimeTerminalError('COMPLETED');
    }
  }

  private async runModelTurn(
    state: AgentRunState,
    context: AgentRunLoopContext,
    stepIndex: number,
    effectiveTools: readonly AgentToolDescriptor[],
    forceFinalResponse: boolean,
  ): Promise<ModelTurnResult> {
    try {
      const turn = await this.dependencies.operationGuard.runModelTurn(
        context.signal,
        (operationSignal) => this.dependencies.modelGateway.runTurn(
          {
            task: state.task,
            history: state.history,
            tools: effectiveTools,
            toolBudget: {
              remainingToolCalls: this.dependencies.budgetGuard.remainingToolCalls(state),
              maxToolCallsPerStep: state.task.maxToolCallsPerStep,
              forceFinalResponse,
            },
            transport: state.task.modelTransport,
            signal: operationSignal,
            runId: state.runId,
            stepIndex,
          },
          (event) => emitModelEvent(context, state.runId, stepIndex, event)
        )
      );
      if (context.signal.aborted || turn.finishReason === 'cancelled') {
        throw new AgentRuntimeTerminalError(terminalCodeForAgentCancellation(context.signal));
      }
      return turn;
    } catch (error) {
      if (error instanceof AgentRuntimeTerminalError) {
        throw error;
      }
      if (error instanceof AgentModelTurnTimeoutError) {
        throw new AgentRuntimeTerminalError('MODEL_REQUEST_FAILED', error);
      }
      if (context.signal.aborted) {
        throw new AgentRuntimeTerminalError(terminalCodeForAgentCancellation(context.signal));
      }
      throw new AgentRuntimeTerminalError('MODEL_REQUEST_FAILED');
    }
  }
  private recordModelTurn(
    state: AgentRunState,
    turn: ModelTurnResult,
    stepIndex: number
  ): AgentStepRecord {
    const now = this.dependencies.clock.now();
    appendModelHistory(state, turn.historyItems, now);
    state.stepCount = stepIndex;
    const step: AgentStepRecord = {
      stepIndex,
      modelTurn: turn,
      toolCalls: [],
      startedAt: new Date(now).toISOString(),
      completedAt: null,
    };
    state.steps.push(step);
    return step;
  }
}

/**
 * Runtime 只认工具结果的显式 contract，不解释业务 data。真正的可见输出仍由
 * 对应 owner 在 terminal commit 中投影；普通空回复继续保持协议错误。
 */
function hasToolProducedUserVisibleOutput(state: AgentRunState): boolean {
  return state.steps.some((step) => step.toolCalls.some(({ outcome }) => (
    outcome.status === 'success' && outcome.metadata?.fulfillsUserVisibleOutput === true
  )));
}

/** 结束意图只在整批完成后生效；不能截断后续工具，也不能隐藏同批错误。 */
function shouldCompleteAfterToolBatch(step: AgentStepRecord): boolean {
  const lastOutcome = step.toolCalls[step.toolCalls.length - 1].outcome;
  return lastOutcome.status === 'success'
    && lastOutcome.metadata?.completionIntent === 'finish'
    && step.toolCalls.every(({ outcome }) => outcome.status === 'success');
}

async function emitAgentEvent(
  context: AgentRunLoopContext,
  event: import('./AgentRunEvent').AgentRunEvent
): Promise<void> {
  if (context.eventSink) {
    await context.eventSink(event);
  }
}

async function emitModelEvent(
  context: AgentRunLoopContext,
  runId: string,
  stepIndex: number,
  event: ModelEvent
): Promise<void> {
  if (event.type === 'reasoning_delta' || event.type === 'assistant_text_delta') {
    await emitAgentEvent(context, { ...event, runId, stepIndex });
  }
  if (event.type === 'tool_call_started') {
    await emitAgentEvent(context, { type: 'model_tool_request_started', runId, stepIndex,
      toolCallId: event.toolCallId, toolName: event.toolName });
  }
}

async function emitToolCompleted(
  state: AgentRunState,
  step: AgentStepRecord,
  toolCallId: string,
  toolName: string,
  outcome: AgentToolOutcome,
  context: AgentRunLoopContext
): Promise<void> {
  await emitAgentEvent(context, {
    type: 'tool_call_completed',
    runId: state.runId,
    stepIndex: step.stepIndex,
    toolCallId,
    toolName,
    outcome,
  });
}

async function emitStepCompleted(
  state: AgentRunState,
  step: AgentStepRecord,
  context: AgentRunLoopContext
): Promise<void> {
  await emitAgentEvent(context, {
    type: 'step_completed',
    runId: state.runId,
    stepIndex: step.stepIndex,
    toolCallCount: step.toolCalls.length,
  });
}

function modelContentForOutcome(outcome: AgentToolOutcome): string {
  return outcome.modelContent;
}

async function executeAgentToolBatch(
  dependencies: AgentRunLoopDependencies,
  state: AgentRunState,
  step: AgentStepRecord,
  toolCalls: readonly ModelToolCall[],
  context: AgentRunLoopContext
): Promise<{ closeToolAccess: boolean }> {
  let closeToolAccess = false;
  const batchDeadlineAt = dependencies.clock.now() + AGENT_TOOL_BATCH_TIMEOUT_MS;
  for (const toolCall of toolCalls.slice(step.toolCalls.length)) {
    dependencies.budgetGuard.assertNotCancelled(context.signal);

    await emitAgentEvent(context, {
      type: 'tool_call_proposed',
      runId: state.runId,
      stepIndex: step.stepIndex,
      toolCallId: toolCall.id,
      toolName: toolCall.name,
    });
    state.toolCallCount += 1;

    if (closeToolAccess) {
      const outcome: AgentToolOutcome = {
        status: 'error',
        code: 'TOOL_NOT_EXECUTED',
        retryable: false,
        modelContent: `工具阶段已结束，工具 ${toolCall.name} 未执行。`,
      };
      recordToolOutcome(state, step, toolCall, outcome, null, dependencies.clock);
      await emitToolCompleted(state, step, toolCall.id, toolCall.name, outcome, context);
      continue;
    }

    const preparation = dependencies.toolExecutor.prepare(toolCall, state.task);
    if (preparation.status === 'rejected') {
      recordToolOutcome(state, step, toolCall, preparation.outcome, null, dependencies.clock);
      await emitToolCompleted(
        state,
        step,
        toolCall.id,
        toolCall.name,
        preparation.outcome,
        context
      );
      closeToolAccess = closeToolAccess || preparation.closeToolAccess;
      continue;
    }
    await emitAgentEvent(context, {
      type: 'tool_call_started',
      runId: state.runId,
      stepIndex: step.stepIndex,
      toolCallId: toolCall.id,
      toolName: toolCall.name,
    });
    const toolStartedAt = dependencies.clock.now();
    let outcome: AgentToolOutcome;
    try {
      outcome = await dependencies.operationGuard.runToolExecution(
        context.signal,
        batchDeadlineAt,
        (operationSignal) => dependencies.toolExecutor.execute(preparation, {
          runId: state.runId,
          task: state.task,
          toolCallId: toolCall.id,
          abortSignal: operationSignal,
        })
      );
    } catch (error) {
      if (!(error instanceof AgentToolExecutionTimeoutError)) {
        throw error;
      }
      outcome = {
        status: 'error',
        code: 'TOOL_EXECUTION_TIMEOUT',
        retryable: false,
        modelContent: `工具 ${toolCall.name} 运行超时，结果未知，请勿自动重试。`,
      };
      recordToolOutcome(state, step, toolCall, outcome, toolStartedAt, dependencies.clock);
      await emitToolCompleted(state, step, toolCall.id, toolCall.name, outcome, context);
      closeToolAccess = true;
      continue;
    }
    recordToolOutcome(state, step, toolCall, outcome, toolStartedAt, dependencies.clock);
    await emitToolCompleted(state, step, toolCall.id, toolCall.name, outcome, context);
    dependencies.budgetGuard.assertNotCancelled(context.signal);
  }
  return { closeToolAccess };
}

async function rejectUnexposedToolBatch(
  dependencies: AgentRunLoopDependencies,
  state: AgentRunState,
  step: AgentStepRecord,
  toolCalls: readonly ModelToolCall[],
  corrections: ReadonlyMap<string, ToolCorrection>,
  context: AgentRunLoopContext,
): Promise<void> {
  for (const toolCall of toolCalls) {
    dependencies.budgetGuard.assertNotCancelled(context.signal);
    await emitAgentEvent(context, {
      type: 'tool_call_proposed',
      runId: state.runId,
      stepIndex: step.stepIndex,
      toolCallId: toolCall.id,
      toolName: toolCall.name,
    });
    state.toolCallCount += 1;
    const outcome: AgentToolOutcome = {
      status: 'error',
      retryable: true,
      metadata: { currentRunOnly: true },
      ...(corrections.get(toolCall.name) ?? {
        code: 'TOOL_NOT_EXECUTED',
        modelContent: '同批包含不可用的工具，整批未执行。请修正后重新组织调用。',
      }),
    };
    recordToolOutcome(state, step, toolCall, outcome, null, dependencies.clock);
    await emitToolCompleted(state, step, toolCall.id, toolCall.name, outcome, context);
  }
}

async function rejectAgentToolBatch(
  dependencies: AgentRunLoopDependencies,
  state: AgentRunState,
  step: AgentStepRecord,
  toolCalls: readonly ModelToolCall[],
  rejection: import('./AgentRuntimeGuards').AgentToolBatchRejection,
  context: AgentRunLoopContext
): Promise<void> {
  for (const toolCall of toolCalls) {
    await emitAgentEvent(context, {
      type: 'tool_call_proposed',
      runId: state.runId,
      stepIndex: step.stepIndex,
      toolCallId: toolCall.id,
      toolName: toolCall.name,
    });
    const outcome: AgentToolOutcome = {
      status: 'error',
      code: rejection.code,
      retryable: !rejection.closeToolAccess,
      modelContent: rejection.modelContent,
    };
    recordToolOutcome(state, step, toolCall, outcome, null, dependencies.clock);
    await emitToolCompleted(state, step, toolCall.id, toolCall.name, outcome, context);
  }
}

function recordToolOutcome(
  state: AgentRunState,
  step: AgentStepRecord,
  toolCall: ModelToolCall,
  outcome: AgentToolOutcome,
  startedAt: number | null,
  clock: AgentClock
): void {
  appendToolResultHistory(state, toolCall, modelContentForOutcome(outcome), clock.now(),
    outcome.status === 'success' ? outcome.modelImages : undefined);
  const completedAt = clock.now();
  step.toolCalls.push({
    toolCall,
    outcome,
    startedAt: startedAt === null ? null : new Date(startedAt).toISOString(),
    completedAt: new Date(completedAt).toISOString(),
  });
}
