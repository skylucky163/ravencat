package expo.modules.visionimage

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/** 文件采样检查、静态帧读取和请求用图重编码。 */
class VisionImageModule : Module() {
  private fun source(uri: String): ImageDecoder.Source =
    ImageDecoder.createSource(requireNotNull(appContext.reactContext).contentResolver, Uri.parse(uri))

  override fun definition() = ModuleDefinition {
    Name("VisionImage")
    AsyncFunction("validateImageFile") { uri: String ->
      VisionImageResizer.validate(source(uri))
    }
    AsyncFunction("resizeStaticPng") { uri: String, maxEdge: Int, maxBytes: Int ->
      val target = File.createTempFile("resized-", ".png", requireNotNull(appContext.reactContext).cacheDir)
      try {
        val (width, height) = VisionImageResizer.writeStaticPng(source(uri), target, maxEdge, maxBytes)
        mapOf("uri" to Uri.fromFile(target).toString(), "width" to width, "height" to height, "byteSize" to target.length())
      } catch (error: Throwable) {
        target.delete()
        throw error
      }
    }
    AsyncFunction("readFirstFrame") { uri: String ->
      VisionImageResizer.readFirstFrame(source(uri)).toPayload()
    }
    AsyncFunction("resizeForVision") { base64: String, format: String, maxEdge: Int, maxPixels: Int ->
      val compressFormat = when (format) {
        "jpeg" -> Bitmap.CompressFormat.JPEG
        "png" -> Bitmap.CompressFormat.PNG
        else -> throw IllegalArgumentException("不支持的缩放输出格式：$format")
      }
      val bytes = Base64.decode(base64, Base64.DEFAULT)
      val quality = if (compressFormat == Bitmap.CompressFormat.JPEG) 92 else 100
      VisionImageResizer.resize(bytes, compressFormat, quality, maxEdge, maxPixels).toPayload()
    }
  }

  private fun VisionImageResizer.Result.toPayload() = mapOf(
    "base64" to base64,
    "width" to width,
    "height" to height,
    "byteSize" to byteSize,
  )
}
