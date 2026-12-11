package com.skylucky.kimiphone.accessibility.core.screenshot

import android.os.ParcelFileDescriptor
import com.skylucky.kimiphone.accessibility.core.service.AssistantIpcException

/**
 * 把截图 bitmap 以 PNG 写入调用方持有的私有文件描述符。
 * 写完即关闭描述符；Bitmap 的生命周期由截图调用方持有。
 */
object AssistantScreenshotWriter {
  fun write(captured: CapturedScreenshotBitmap, output: ParcelFileDescriptor) {
    ParcelFileDescriptor.AutoCloseOutputStream(output).use { stream ->
      if (!captured.bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, stream)) {
        throw AssistantIpcException(
          "image_write_failed",
          "Android 无法编码设备观察截图",
        )
      }
    }
  }
}
