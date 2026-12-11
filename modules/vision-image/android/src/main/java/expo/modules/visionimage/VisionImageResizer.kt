package expo.modules.visionimage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.util.Base64
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

/**
 * 大图缩小的解码预算归这里：先读边界再按采样率解码，EXIF 方向烘进像素后精确缩放。
 * 输入输出都只在内存中传递，不产生需要清理的临时文件。
 */
internal object VisionImageResizer {
  private const val VALIDATION_EDGE = 256
  // 帧解码有独立的设备像素预算，避免在转换成 PNG 时先分配超大位图。
  private const val FIRST_FRAME_MAX_PIXELS = 8 * 1024 * 1024

  data class Result(val base64: String, val width: Int, val height: Int, val byteSize: Int)

  fun validate(source: ImageDecoder.Source) {
    decodeFile(source, VALIDATION_EDGE, VALIDATION_EDGE * VALIDATION_EDGE).recycle()
  }

  /** Bitmap 解码只读取首帧，PNG 输出继续保留透明通道。 */
  fun readFirstFrame(source: ImageDecoder.Source): Result {
    val bitmap = decodeFile(source, Int.MAX_VALUE, FIRST_FRAME_MAX_PIXELS)
    try {
      return encode(bitmap, Bitmap.CompressFormat.PNG, 100)
    } finally {
      bitmap.recycle()
    }
  }

  private fun decodeFile(source: ImageDecoder.Source, maxEdge: Int, maxPixels: Int): Bitmap =
    ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
      val target = SampledVisionResize.targetSize(info.size.width, info.size.height, maxEdge, maxPixels)
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      decoder.setTargetSize(target.width, target.height)
    }

  fun resize(source: ByteArray, format: Bitmap.CompressFormat, quality: Int, maxEdge: Int, maxPixels: Int): Result {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(source, 0, source.size, bounds)
    require(bounds.outWidth > 0 && bounds.outHeight > 0) { "图片无法解码，可能已损坏" }

    val orientation = runCatching {
      ExifInterface(ByteArrayInputStream(source))
        .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
    val (target, sampleSize) = SampledVisionResize.plan(bounds.outWidth, bounds.outHeight, orientation, maxEdge, maxPixels)

    val options = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    var bitmap = requireNotNull(BitmapFactory.decodeByteArray(source, 0, source.size, options)) { "图片无法解码，可能已损坏" }
    try {
      SampledVisionResize.orientationMatrix(orientation)?.let { matrix ->
        val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
        bitmap.recycle()
        bitmap = rotated
      }
      val scaled = Bitmap.createScaledBitmap(bitmap, target.width, target.height, true)
      if (scaled != bitmap) bitmap.recycle()
      bitmap = scaled
      return encode(bitmap, format, quality)
    } finally {
      bitmap.recycle()
    }
  }

  private fun encode(bitmap: Bitmap, format: Bitmap.CompressFormat, quality: Int): Result {
    val output = ByteArrayOutputStream()
    check(bitmap.compress(format, quality, output)) { "图片重新编码失败" }
    val bytes = output.toByteArray()
    return Result(Base64.encodeToString(bytes, Base64.NO_WRAP), bitmap.width, bitmap.height, bytes.size)
  }
}
