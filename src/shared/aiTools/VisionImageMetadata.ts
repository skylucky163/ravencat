/**
 * 文件边界已确认、与实际待发送图片对应的元数据。
 * 动图转 PNG 单帧等准备完成后，描述的是准备产物而不是原始文件。
 * 只在进程内传递；组装最终 HTTP 请求前必须移除，不得出现在出站报文里。
 */
export interface VisionImageSourceMetadata {
  mimeType: string;
  width: number;
  height: number;
  byteSize: number;
}

/** 工具结果进入 Agent history 的视觉输入：数据地址与对应的已确认元数据。 */
export interface ModelImageInput {
  url: string;
  sourceMetadata?: VisionImageSourceMetadata;
}
