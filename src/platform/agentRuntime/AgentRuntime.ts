/** 创建并运行无业务依赖的 Agent 状态机，执行生命周期仅存在于当前宿主进程。 */
import type { AgentTask } from '@shared/aiTools';
import type { ModelHistoryItem } from '@platform/ai';
import {
  AgentBudgetGuard,
  type AgentClock,
  validateAgentTaskBudget,
  AgentOperationGuard,
} from './AgentRuntimeGuards';
import type { AgentRunEventSink } from './AgentRunEvent';
import {
  AgentRuntimeTerminalError,
  createInitialAgentRunState,
  markRunRunning,
  markStepCompleted,
  markRunTerminal,
  terminalCodeForAgentCancellation,
  toAgentRunResult,
  type AgentRunResult,
  type AgentRunState,
} from './AgentRunState';
import {
  AgentRunLoop,
  type AgentDeferredToolPackageHint,
  type AgentRunLoopContext,
  type AgentRunModelGateway,
} from './AgentRunLoop';
import { AgentToolExecutor } from './AgentToolExecutor';
import type { AgentToolRegistry } from './AgentToolRegistry';

export interface AgentRuntimeDependencies {
  modelGateway: AgentRunModelGateway;
  registry: AgentToolRegistry;
  clock?: AgentClock;
}

export interface AgentRuntimeRequest {
  runId: string;
  task: AgentTask;
  initialHistory: readonly ModelHistoryItem[];
  signal?: AbortSignal;
  eventSink?: AgentRunEventSink;
  resolveVisibleToolNames?: () => readonly string[];
  resolveDeferredToolPackage?: (toolName: string) => AgentDeferredToolPackageHint | undefined;
}

export class AgentRuntime {
  private readonly clock: AgentClock;
  private readonly runLoop: AgentRunLoop;
  private readonly activeRunIds = new Set<string>();

  constructor(dependencies: AgentRuntimeDependencies) {
    this.clock = dependencies.clock ?? { now: () => Date.now() };
    const budgetGuard = new AgentBudgetGuard();
    this.runLoop = new AgentRunLoop({
      modelGateway: dependencies.modelGateway,
      registry: dependencies.registry,
      budgetGuard,
      operationGuard: new AgentOperationGuard(budgetGuard, this.clock),
      toolExecutor: new AgentToolExecutor(dependencies.registry),
      clock: this.clock,
    });
  }

  async run(request: AgentRuntimeRequest): Promise<AgentRunResult> {
    validateAgentTaskBudget(request.task);
    const { runId, task, initialHistory, eventSink, resolveVisibleToolNames, resolveDeferredToolPackage } = request;
    if (this.activeRunIds.has(runId)) {
      throw new Error(`Agent run ${runId} is already active`);
    }
    this.activeRunIds.add(runId);

    try {
      const state = createInitialAgentRunState(runId, task, initialHistory, this.clock.now());
      markRunRunning(state, this.clock.now());
      return await this.executeState(state, {
        signal: request.signal ?? new AbortController().signal,
        eventSink,
        resolveVisibleToolNames,
        resolveDeferredToolPackage,
      });
    } finally {
      this.activeRunIds.delete(runId);
    }
  }

  private async executeState(
    state: AgentRunState,
    context: AgentRunLoopContext,
  ): Promise<AgentRunResult> {
    let executionError: Error | undefined;
    try {
      await this.runLoop.execute(state, context);
      if (context.signal.aborted) {
        throw new AgentRuntimeTerminalError(terminalCodeForAgentCancellation(context.signal));
      }
    } catch (error) {
      const terminalCode = error instanceof AgentRuntimeTerminalError ? error.code
        : context.signal.aborted ? terminalCodeForAgentCancellation(context.signal) : 'RUNTIME_UNAVAILABLE';
      if (error instanceof AgentRuntimeTerminalError && error.terminalError) {
        executionError = error.terminalError;
      } else if (!(error instanceof AgentRuntimeTerminalError) && !context.signal.aborted) {
        executionError = error instanceof Error ? error : new Error(String(error));
      }
      const step = state.steps[state.steps.length - 1];
      if (step && step.completedAt === null) {
        markStepCompleted(step, this.clock.now());
        await context.eventSink?.({
          type: 'step_completed',
          runId: state.runId,
          stepIndex: step.stepIndex,
          toolCallCount: step.toolCalls.length,
        });
      }
      markRunTerminal(state, terminalCode, state.finalText, this.clock.now());
    }

    const result = toAgentRunResult(state);
    if (executionError) result.error = executionError;
    if (context.eventSink) {
      await context.eventSink({ type: 'run_completed', runId: state.runId, result });
    }
    return result;
  }
}
