import { nativeCallRingtone } from '../../../modules/call-ringtone';

export async function inspectCallRingtone(uri: string) {
  try {
    return await nativeCallRingtone.inspect(uri);
  } catch (cause) {
    throw new Error('手机无法播放这段音频。文件可能已加密、损坏或格式不受支持。请换一个未加密的 MP3 文件试试。', { cause });
  }
}

export const previewCallRingtone = (owner: string, uri: string | null, direction: 'incoming' | 'outgoing') =>
  nativeCallRingtone.preview(owner, uri, direction);
export const stopCallRingtonePreview = (owner: string) => nativeCallRingtone.stopPreview(owner);
