import { createRandomUUID, postApplicationExecution } from '@platform/device';
import { sanitizeUserFacingErrorMessage } from '@shared/errors/userFacingError';
import { generateImageForUser, saveUserGeneratedImage, type UserGeneratedImage } from './GenerateImageForUser';
import { releaseImageGenerationReference } from './ImageGenerationReference';
import type { ImageGenerationProgress, ImageGenerationRunOptions } from './PrepareGeneratedImage';

interface RunCanvas { ratio: number; ratioLabel: string }
interface GenerateRequest extends RunCanvas {
  prompt: string;
  modelId: string;
  options: Omit<ImageGenerationRunOptions, 'onProgress'>;
}
type SaveFailed = Extract<UserGeneratedImage, { status: 'save_failed' }>;
type Request = ({ kind: 'generate' } & GenerateRequest) | ({ kind: 'save'; result: SaveFailed } & RunCanvas);
type Snapshot =
  | { status: 'idle'; result: UserGeneratedImage | null; error: string | null }
  | ({ status: 'running'; startedAt: number; progress: ImageGenerationProgress } & RunCanvas);
interface Job {
  id: string;
  request: Request;
  controller: AbortController;
  startedAt: number;
  execution?: Promise<void>;
  detachedReference?: { uri: string };
}

// 给原有模型请求预算之外的图片下载、检查及保存留出时间。
const EXECUTION_BUDGET_MS = 300_000;
let snapshot: Snapshot = { status: 'idle', result: null, error: null };
let active: Job | null = null;
const listeners = new Set<() => void>();

export const getUserImageGeneration = (): Snapshot => snapshot;
export function subscribeUserImageGeneration(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(next: Snapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}
function finish(job: Job, result: UserGeneratedImage | null, error: string | null = null): void {
  if (job.detachedReference) releaseImageGenerationReference(job.detachedReference);
  active = null;
  publish({ status: 'idle', result, error });
}
async function dispatch(job: Job): Promise<void> {
  try {
    // 信箱只交给宿主一个 ID。提示词、参数和临时文件仍由本次进程内任务持有。
    if (!await postApplicationExecution('image_generation', { jobId: job.id }, EXECUTION_BUDGET_MS)) {
      throw new Error('应用后台执行宿主未接受任务');
    }
  } catch (error) {
    if (active === job && !job.execution) {
      finish(job, job.request.kind === 'save' ? job.request.result : null,
        `无法开始任务：${sanitizeUserFacingErrorMessage(error, '请稍后重试')}`);
    }
  }
}
function start(request: Request): void {
  const job: Job = { id: createRandomUUID(), request, controller: new AbortController(), startedAt: Date.now() };
  active = job;
  publish({ status: 'running', startedAt: job.startedAt, ratio: request.ratio, ratioLabel: request.ratioLabel,
    progress: { stage: request.kind === 'save' ? 'saving' : 'preparing' } });
  void dispatch(job);
}
export function startUserImageGeneration(request: GenerateRequest): boolean {
  if (snapshot.status === 'running' || snapshot.result?.status === 'save_failed') return false;
  start({ kind: 'generate', ...request });
  return true;
}
export function retryUserImageSave(): boolean {
  if (snapshot.status !== 'idle' || snapshot.result?.status !== 'save_failed') return false;
  const { result } = snapshot;
  const { width, height } = result.image;
  start({ kind: 'save', result, ratio: width / height, ratioLabel: `${width} × ${height}` });
  return true;
}
export function discardFailedUserImageSave(): void {
  if (snapshot.status !== 'idle' || snapshot.result?.status !== 'save_failed') return;
  snapshot.result.image.cleanup();
  publish({ status: 'idle', result: null, error: null });
}
export function cancelUserImageGeneration(): void {
  const job = active;
  if (!job) return;
  job.controller.abort();
  if (!job.execution) {
    if (job.request.kind === 'save') job.request.result.image.cleanup();
    finish(job, null);
  }
}

export function releaseUserImageDraftReference(reference: { uri: string }): void {
  if (active?.request.kind === 'generate' && active.request.options.reference?.uri === reference.uri) {
    // 页面放弃草稿之后，由仍可能读取副本的任务负责回收。
    active.detachedReference = reference;
  } else {
    releaseImageGenerationReference(reference);
  }
}

async function run(job: Job, executionSignal: AbortSignal): Promise<void> {
  const { controller, request } = job;
  const abort = () => controller.abort();
  executionSignal.addEventListener('abort', abort, { once: true });
  if (executionSignal.aborted) abort();
  let progress: ImageGenerationProgress = { stage: request.kind === 'save' ? 'saving' : 'preparing' };
  const onProgress = (next: ImageGenerationProgress) => {
    if (controller.signal.aborted) return;
    progress = { ...next, preview: next.preview ?? progress.preview };
    publish({ status: 'running', startedAt: job.startedAt, ratio: request.ratio, ratioLabel: request.ratioLabel, progress });
  };
  let result: UserGeneratedImage | null = null;
  let error: string | null = null;
  try {
    result = request.kind === 'save'
      ? await saveUserGeneratedImage(request.result.image, controller.signal, onProgress)
      : await generateImageForUser(request.prompt, request.modelId, controller.signal, { ...request.options, onProgress });
  } catch (failure) {
    if (!controller.signal.aborted) error = `生图失败：${sanitizeUserFacingErrorMessage(failure, '请稍后重试')}`;
  } finally {
    executionSignal.removeEventListener('abort', abort);
    if (controller.signal.aborted) {
      if (result?.status === 'save_failed') {
        result.image.cleanup();
        result = null;
      }
      // 已发布的相册文件以原生保存回执为准。
      if (!result && executionSignal.aborted) error = '生图任务等待超时，服务端可能仍在处理。';
    }
    finish(job, result, error);
  }
}

export function executeUserImageGeneration(jobId: string, signal: AbortSignal): Promise<void> | undefined {
  const job = active;
  if (job?.id !== jobId || job.execution) return;
  job.execution = Promise.resolve().then(() => run(job, signal));
  return job.execution;
}

export async function resetUserImageGeneration(): Promise<void> {
  const execution = active?.execution;
  cancelUserImageGeneration();
  await execution;
  discardFailedUserImageSave();
  publish({ status: 'idle', result: null, error: null });
}
