import { getArchiveTransferModule } from '../../../modules/zip-reader';

function requireArchiveTransfer() {
  const transfer = getArchiveTransferModule();
  if (!transfer) throw new Error('当前安装版本无法导出文件，请更新 RavenCat 后重试。');
  return transfer;
}

/**
 * 将清单与原始图片流式写入 targetUri 指向的标准 UTF-8 ZIP。
 * targetUri 只接受应用缓存目录内的 file URI；缺图或写入失败会拒绝并清理半成品，成功后目标文件归调用方所有。
 */
export async function writeZipArchive(
  targetUri: string,
  manifest: { path: string; text: string },
  files: readonly { path: string; sourceUri: string }[],
): Promise<void> {
  await requireArchiveTransfer().writeZipArchive({
    targetUri,
    manifestPath: manifest.path,
    manifestText: manifest.text,
    files: files.map(({ path, sourceUri }) => ({ path, sourceUri })),
  });
}

/**
 * 通过系统「另存为」界面保存本次生成的缓存文件。
 * 写完并关闭后返回 saved，取消返回 cancelled；源文件在成功、取消与失败时都仍归调用方清理。
 */
export async function saveCachedFile(
  sourceUri: string,
  displayName: string,
  mimeType: string,
): Promise<'saved' | 'cancelled'> {
  return requireArchiveTransfer().saveCachedFile(sourceUri, displayName, mimeType);
}

/**
 * 用系统选择器分享本次生成的缓存文件，拉起成功即返回；是否真正发送由接收方决定。
 * 成功后平台接管源文件与暂存副本：暂存位于 cache/archive-share，接收方读取不受选择器关闭影响，
 * 超过保留期后在后续导出操作时回收；失败时清理暂存，源文件仍归调用方清理。
 */
export async function shareCachedFile(
  sourceUri: string,
  displayName: string,
  mimeType: string,
): Promise<void> {
  await requireArchiveTransfer().shareCachedFile(sourceUri, displayName, mimeType);
}
