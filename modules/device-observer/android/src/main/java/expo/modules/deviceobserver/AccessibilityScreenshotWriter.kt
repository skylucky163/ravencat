package expo.modules.deviceobserver

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.skylucky.kimiphone.accessibility.core.screenshot.CapturedScreenshotBitmap
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileOutputStream

internal class DeviceScreenshotException(
  val reason: String,
  message: String,
  cause: Throwable? = null,
) : CodedException(
  "ERR_DEVICE_SCREENSHOT_${reason.uppercase()}",
  message,
  cause,
)

/** 一次跨进程截图的本地文件所有权：主应用建临时文件，助手经描述符写入。 */
internal class PreparedScreenshotCapture(
  val tempFile: File,
  val output: ParcelFileDescriptor,
  val safeRequestId: String,
)

/**
 * 截图文件的 owner：临时文件创建、成功收尾改名与失败清理都在主应用完成。
 * 图片像素由无障碍助手经 ParcelFileDescriptor 直接写入，不经过 Binder parcel。
 */
internal class AccessibilityScreenshotWriter(
  private val context: Context,
) {
  /** 内置 Provider：bitmap 已在主进程，直接编码写入正式缓存名。 */
  fun write(
    requestId: String,
    captured: CapturedScreenshotBitmap,
    packageName: String?,
    windowId: Int?,
    source: String,
  ): DeviceScreenshot {
    val directory = screenshotDirectory()
    if (!directory.exists() && !directory.mkdirs()) {
      captured.bitmap.recycle()
      throw DeviceScreenshotException(
        "image_write_failed",
        "无法创建设备观察截图缓存目录",
      )
    }
    cleanupExpiredFiles(directory)

    val screenshotFile = File(
      directory,
      "${sanitizeRequestId(requestId)}_${captured.capturedAtEpochMs}.png",
    )
    try {
      FileOutputStream(screenshotFile).use { output ->
        if (!captured.bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) {
          throw DeviceScreenshotException(
            "image_write_failed",
            "Android 无法编码设备观察截图",
          )
        }
      }
      return DeviceScreenshot(
        uri = Uri.fromFile(screenshotFile).toString(),
        width = captured.bitmap.width,
        height = captured.bitmap.height,
        mimeType = "image/png",
        capturedAtEpochMs = captured.capturedAtEpochMs,
        packageName = packageName,
        windowId = windowId,
        source = source,
      )
    } catch (error: DeviceScreenshotException) {
      screenshotFile.delete()
      throw error
    } catch (error: Exception) {
      screenshotFile.delete()
      throw DeviceScreenshotException(
        "image_write_failed",
        "设备观察截图写入失败",
        error,
      )
    } finally {
      captured.bitmap.recycle()
    }
  }

  fun prepareCapture(requestId: String): PreparedScreenshotCapture {
    val directory = screenshotDirectory()
    if (!directory.exists() && !directory.mkdirs()) {
      throw DeviceScreenshotException(
        "image_write_failed",
        "无法创建设备观察截图缓存目录",
      )
    }
    cleanupExpiredFiles(directory)

    val safeRequestId = sanitizeRequestId(requestId)
    val tempFile = File(
      directory,
      "${safeRequestId}_incoming_${System.currentTimeMillis()}.png.tmp",
    )
    val output = try {
      ParcelFileDescriptor.open(
        tempFile,
        ParcelFileDescriptor.MODE_WRITE_ONLY or
          ParcelFileDescriptor.MODE_CREATE or
          ParcelFileDescriptor.MODE_TRUNCATE,
      )
    } catch (error: Exception) {
      tempFile.delete()
      throw DeviceScreenshotException(
        "image_write_failed",
        "无法创建设备观察截图临时文件",
        error,
      )
    }
    return PreparedScreenshotCapture(tempFile, output, safeRequestId)
  }

  /** 助手已成功写入：本地副本描述符关闭，临时文件改成正式缓存名。 */
  fun commitCapture(
    prepared: PreparedScreenshotCapture,
    metadata: Map<String, Any?>,
  ): DeviceScreenshot {
    runCatching { prepared.output.close() }
    val capturedAtEpochMs = (metadata["capturedAtEpochMs"] as? Number)?.toLong()
      ?: run {
        prepared.tempFile.delete()
        throw DeviceScreenshotException(
          "assistant_unavailable",
          "无障碍助手没有返回截图时间",
        )
      }
    val screenshotFile = File(
      screenshotDirectory(),
      "${prepared.safeRequestId}_${capturedAtEpochMs}.png",
    )
    if (!prepared.tempFile.renameTo(screenshotFile)) {
      prepared.tempFile.delete()
      throw DeviceScreenshotException(
        "image_write_failed",
        "设备观察截图写入失败",
      )
    }
    return DeviceScreenshot(
      uri = Uri.fromFile(screenshotFile).toString(),
      width = (metadata["width"] as? Number)?.toInt()
        ?: throw DeviceScreenshotException("assistant_unavailable", "无障碍助手没有返回截图宽度"),
      height = (metadata["height"] as? Number)?.toInt()
        ?: throw DeviceScreenshotException("assistant_unavailable", "无障碍助手没有返回截图高度"),
      mimeType = "image/png",
      capturedAtEpochMs = capturedAtEpochMs,
      packageName = metadata["packageName"] as? String,
      windowId = (metadata["windowId"] as? Number)?.toInt(),
      source = metadata["source"] as? String ?: "accessibility_display",
    )
  }

  /** 取消、断连或失败：关闭描述符并删除临时文件，不留下半成品。 */
  fun abortCapture(prepared: PreparedScreenshotCapture) {
    runCatching { prepared.output.close() }
    prepared.tempFile.delete()
  }

  fun delete(uri: String) {
    val target = ManagedScreenshotFile.resolve(screenshotDirectory(), uri)
      ?: throw DeviceScreenshotException(
        "image_write_failed",
        "只能删除 App 私有缓存中的设备观察截图",
      )

    if (target.exists() && !target.delete()) {
      throw DeviceScreenshotException(
        "image_write_failed",
        "设备观察截图删除失败",
      )
    }
  }

  private fun sanitizeRequestId(requestId: String): String {
    return requestId
      .replace(UNSAFE_FILE_SEGMENT, "_")
      .take(MAX_REQUEST_ID_LENGTH)
      .ifBlank { "capture" }
  }

  private fun screenshotDirectory(): File {
    return ManagedScreenshotFile.directory(context)
  }

  private fun cleanupExpiredFiles(directory: File) {
    val expiresBefore = System.currentTimeMillis() - SCREENSHOT_CACHE_TTL_MS
    directory.listFiles()
      ?.filter { file -> file.isFile && file.lastModified() < expiresBefore }
      ?.forEach { file -> file.delete() }
  }

  companion object {
    private const val SCREENSHOT_CACHE_TTL_MS = 24 * 60 * 60 * 1000L
    private const val MAX_REQUEST_ID_LENGTH = 64
    private val UNSAFE_FILE_SEGMENT = Regex("[^a-zA-Z0-9._-]")
  }
}
