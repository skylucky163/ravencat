package com.skylucky.kimiphone.accessibility.core.screenshot

import android.graphics.Bitmap

data class CapturedScreenshotBitmap(
  val bitmap: Bitmap,
  val capturedAtEpochMs: Long,
)

/**
 * 跨进程截图结果只携带元数据；图片本体写入调用方持有的私有文件描述符，
 * 不经过 Binder parcel，助手侧也不落盘、不持有 uri。
 */
data class CapturedScreenshotMetadata(
  val width: Int,
  val height: Int,
  val capturedAtEpochMs: Long,
  val packageName: String?,
  val windowId: Int?,
  val source: String,
) {
  fun toMap(): Map<String, Any?> {
    return mapOf(
      "width" to width,
      "height" to height,
      "capturedAtEpochMs" to capturedAtEpochMs,
      "packageName" to packageName,
      "windowId" to windowId,
      "source" to source,
    )
  }
}
