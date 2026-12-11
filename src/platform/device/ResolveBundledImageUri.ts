import { ANDROID_EMBEDDED_URL_BASE_RESOURCE, Asset } from 'expo-asset';
import { ImageFileReadError } from './InspectLocalImage';

/** 将界面使用的打包资源交给需要读取实际文件的消费者。 */
export async function resolveBundledImageUri(moduleId: number): Promise<string> {
  const asset = Asset.fromModule(moduleId);
  // Android 正式包把 drawable 名称也标记为已下载。显式交给 Expo 提取，并按资源内容版本区分缓存。
  const source = asset.localUri !== null && !asset.localUri.includes(':')
    ? Asset.fromURI(`${ANDROID_EMBEDDED_URL_BASE_RESOURCE}drawable/${asset.localUri}.${asset.type}?hash=${asset.hash}`)
    : asset;
  try {
    const { localUri } = await source.downloadAsync();
    return localUri!;
  } catch (error) {
    throw new ImageFileReadError('无法读取应用内置图片。', { cause: error });
  }
}
