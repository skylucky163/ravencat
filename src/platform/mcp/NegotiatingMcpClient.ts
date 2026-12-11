/** MCP era 协商客户端：auto 先 probe modern，明确 legacy 证据后进入一次 initialize。 */

import { isMcpClientError, McpClientError } from './McpClientError';
import type { McpClientPort, McpToolCallOptions } from './McpClientPort';
import type {
  McpConnectionInfo,
  McpListToolsResult,
  McpProtocolSelection,
  McpToolCallResult,
} from './McpProtocolTypes';
import {
  LegacyMcpClientAdapter,
} from './legacy/LegacyMcpClientAdapter';
import {
  isModernProbeLegacyError,
  ModernMcpClientAdapter,
} from './modern/ModernMcpClientAdapter';

export interface NegotiatingMcpClientOptions {
  url: string;
  bearerToken?: string;
  /** 运行期观测只按已验证的地址、凭据引用和协议共享，不保存 Token。 */
  credentialRef?: string | null;
  timeoutMs?: number;
  /**
   * 整个连接测试（含 era negotiation）的绝对截止时间戳（epoch ms）；
   * 每个网络请求 timer 只使用剩余时间，不逐请求重置完整预算。
   */
  deadlineAt?: number;
  /** tools/list 最大页数，超过即失败。 */
  maxListPages?: number;
  /** tools/list 最大工具总数，超过即失败。 */
  maxListTools?: number;
  /** 单次 HTTP 响应体上限（字节）。 */
  maxResponseBytes?: number;
  /**
   * 最近一次成功连接的精确 era/revision：
   * - legacy：跳过 modern probe，直接 initialize，并要求本次协商 revision 完全一致；
   * - modern：不发 probe，直接采用 Modern adapter；后续请求失败由调用方显式刷新连接测试。
   */
  knownProtocol?: McpProtocolSelection;
}

export class NegotiatingMcpClient implements McpClientPort {
  private readonly options: NegotiatingMcpClientOptions;
  /** 协商选中的 adapter；connect 成功前为 null。 */
  private selected: McpClientPort | null = null;
  private closed = false;

  constructor(options: NegotiatingMcpClientOptions) {
    this.options = options;
  }

  async connect(signal: AbortSignal): Promise<McpConnectionInfo> {
    this.assertOpen();
    if (this.selected !== null) {
      // 幂等：委托已选中 adapter，其自身保证返回同一协商结果的不可变副本。
      return this.selected.connect(signal);
    }
    if (this.options.knownProtocol !== undefined) {
      const protocol = this.options.knownProtocol;
      return this.observeConnection(signal, () => this.connectKnownProtocol(signal, protocol), false);
    }
    return this.connectAuto(signal);
  }

  private async connectKnownProtocol(
    signal: AbortSignal,
    knownProtocol: McpProtocolSelection
  ): Promise<McpConnectionInfo> {
    if (knownProtocol.protocolEra === 'legacy') {
      const legacy = new LegacyMcpClientAdapter({
        ...this.options,
        expectedProtocolVersion: knownProtocol.protocolVersion,
      });
      const info = await legacy.connect(signal);
      this.selected = legacy;
      return info;
    }
    const modern = new ModernMcpClientAdapter({
      ...this.options,
      assumeConnected: true,
      protocolVersion: knownProtocol.protocolVersion,
    });
    const info = await modern.connect(signal);
    this.selected = modern;
    return info;
  }

  /** auto：Modern adapter 自己运行纯 classifier；只有明确 legacy verdict 才进入一次 initialize。 */
  private async connectAuto(signal: AbortSignal): Promise<McpConnectionInfo> {
    const modern = new ModernMcpClientAdapter(this.options);
    try {
      const info = await modern.connect(signal);
      this.selected = modern;
      return info;
    } catch (error) {
      if (isModernProbeLegacyError(error)) {
        const legacy = new LegacyMcpClientAdapter(this.options);
        const info = await legacy.connect(signal);
        this.selected = legacy;
        return info;
      }
      throw error;
    }
  }

  async listAllTools(signal: AbortSignal): Promise<McpListToolsResult> {
    this.assertOpen();
    return this.selectedAdapter().listAllTools(signal);
  }

  /** 使用已选协议做一次真实交互；新版协议恢复缓存的 connect 本身不联网。 */
  async checkConnection(signal: AbortSignal): Promise<void> {
    await this.connect(signal);
    if (this.selected instanceof ModernMcpClientAdapter) {
      await this.selected.checkConnection(signal);
    }
  }

  async callTool(
    name: string,
    args: unknown,
    signal: AbortSignal,
    options: McpToolCallOptions
  ): Promise<McpToolCallResult> {
    this.assertOpen();
    const adapter = this.selectedAdapter();
    return this.observeConnection(signal, () => adapter.callTool(name, args, signal, options), true);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.selected !== null) {
      await this.selected.close();
    }
  }

  private selectedAdapter(): McpClientPort {
    if (this.selected === null) {
      throw new McpClientError('PROTOCOL_ERROR', 'MCP client 尚未完成协议协商');
    }
    return this.selected;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new McpClientError('TRANSPORT_FAILED', 'MCP client 已关闭');
    }
  }

  private async observeConnection<T>(signal: AbortSignal, run: () => Promise<T>, observeSuccess: boolean): Promise<T> {
    const { url, knownProtocol, credentialRef } = this.options;
    if (knownProtocol === undefined || credentialRef === undefined) return run();

    const endpoint = { url, credentialRef, ...knownProtocol };
    const record = beginMcpConnectionObservation();
    try {
      const result = await run();
      if (observeSuccess && !signal.aborted) record(endpoint, 'reachable');
      return result;
    } catch (error) {
      const status = getMcpConnectionFailure(error, signal);
      if (status !== null) record(endpoint, status);
      throw error;
    }
  }
}

export interface McpVerifiedEndpoint extends McpProtocolSelection {
  url: string;
  credentialRef: string | null;
}

export type McpConnectionObservationStatus = 'reachable' | 'failed' | 'authentication_required';

interface McpConnectionObservation {
  status: McpConnectionObservationStatus;
  checkedAt: number;
}

export const MCP_CONNECTION_OBSERVATION_MAX_AGE_MS = 60_000;

const observations = new Map<string, McpConnectionObservation & { order: number }>();
const observationListeners = new Set<() => void>();
let observationOrder = 0;
let observationRevision = 0;

export function getMcpConnectionKey(endpoint: McpVerifiedEndpoint): string {
  return JSON.stringify([endpoint.url, endpoint.credentialRef, endpoint.protocolEra, endpoint.protocolVersion]);
}

export function getMcpConnectionObservation(key: string, now = Date.now()): McpConnectionObservation | undefined {
  const observation = observations.get(key);
  if (observation && now - observation.checkedAt < MCP_CONNECTION_OBSERVATION_MAX_AGE_MS) return observation;
}

export function subscribeMcpConnectionObservations(listener: () => void): () => void {
  observationListeners.add(listener);
  return () => { observationListeners.delete(listener); };
}

export function getMcpConnectionObservationRevision(): number {
  return observationRevision;
}

/** 旧请求迟到时，保留较新探测或工具调用的结果。 */
export function beginMcpConnectionObservation(): (
  endpoint: McpVerifiedEndpoint,
  status: McpConnectionObservationStatus
) => void {
  const order = ++observationOrder;
  const startedAt = Date.now();
  return (endpoint, status) => {
    const checkedAt = Date.now();
    if (checkedAt - startedAt >= MCP_CONNECTION_OBSERVATION_MAX_AGE_MS) return;
    const key = getMcpConnectionKey(endpoint);
    if ((observations.get(key)?.order ?? 0) > order) return;
    for (const [previousKey, previous] of observations) {
      if (checkedAt - previous.checkedAt >= MCP_CONNECTION_OBSERVATION_MAX_AGE_MS) observations.delete(previousKey);
    }
    observations.set(key, { order, status, checkedAt });
    observationRevision += 1;
    for (const listener of observationListeners) listener();
  };
}

/** 工具业务错误与取消不代表连接故障。 */
export function getMcpConnectionFailure(error: unknown, signal: AbortSignal): McpConnectionObservationStatus | null {
  if (signal.aborted || !isMcpClientError(error)) return null;
  switch (error.code) {
    case 'AUTH_REQUIRED': return 'authentication_required';
    case 'TRANSPORT_FAILED':
    case 'TIMEOUT':
    case 'HTTP_ERROR':
    case 'REDIRECT_NOT_ALLOWED':
    case 'PROTOCOL_VERSION_UNSUPPORTED': return 'failed';
    default: return null;
  }
}
