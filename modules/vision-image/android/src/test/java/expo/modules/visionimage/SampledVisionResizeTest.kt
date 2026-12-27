package expo.modules.visionimage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.util.Base64
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.util.zip.CRC32
import java.util.zip.Deflater

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], manifest = Config.NONE)
class SampledVisionResizeTest {
  // ---- 目标尺寸：同时满足单边与总像素预算，等比、只缩小不放大 ----
  @Test fun targetSizeFitsEdgeAndPixelBudget() {
    val target = SampledVisionResize.targetSize(8256, 5504, 8192, 1300 * 1300)
    assertTrue(target.width <= 8192 && target.height <= 8192)
    assertTrue(target.width * target.height <= 1300 * 1300)
    assertEquals(8256.0 / 5504.0, target.width.toDouble() / target.height.toDouble(), 0.01)
  }

  @Test fun targetSizeKeepsSmallImage() {
    assertEquals(SampledVisionResize.Target(450, 450), SampledVisionResize.targetSize(450, 450, 8192, 1300 * 1300))
  }

  @Test fun targetSizeHonorsManyImageEdge() {
    val target = SampledVisionResize.targetSize(1080, 6000, 4096, 1300 * 1300)
    assertTrue(target.height <= 4096)
    assertTrue(target.width * target.height <= 1300 * 1300)
  }

  // ---- 采样率：2 的幂，解码结果不缩到目标以下 ----
  @Test fun sampleSizeIsPowerOfTwoAndKeepsDecodeAboveTarget() {
    val target = SampledVisionResize.targetSize(8256, 5504, 8192, 1300 * 1300)
    val sample = SampledVisionResize.sampleSize(8256, 5504, target)
    assertEquals(4, sample)
    assertTrue(8256 / sample >= target.width && 5504 / sample >= target.height)
    assertFalse(8256 / (sample * 2) >= target.width && 5504 / (sample * 2) >= target.height)
  }

  @Test fun sampleSizeStaysOneForNearTarget() {
    assertEquals(1, SampledVisionResize.sampleSize(1600, 1200, SampledVisionResize.Target(1500, 1100)))
  }

  @Test fun rotatedPhotoSamplesInTheSameAxesAsTheTarget() {
    val plan = SampledVisionResize.plan(8256, 5504, ExifInterface.ORIENTATION_ROTATE_90, 8192, 1300 * 1300)
    assertEquals(SampledVisionResize.Target(1061, 1592), plan.target)
    assertEquals(4, plan.sampleSize)
  }

  // ---- EXIF 方向：90/270 交换宽高，矩阵覆盖全部方向值 ----
  @Test fun orientationSwapsDimensionsOnlyForQuarterTurns() {
    assertFalse(SampledVisionResize.swapsDimensions(ExifInterface.ORIENTATION_NORMAL))
    for (orientation in intArrayOf(ExifInterface.ORIENTATION_FLIP_HORIZONTAL,
      ExifInterface.ORIENTATION_ROTATE_180, ExifInterface.ORIENTATION_FLIP_VERTICAL)) {
      assertFalse(SampledVisionResize.swapsDimensions(orientation))
      assertNotNull(SampledVisionResize.orientationMatrix(orientation))
    }
    for (orientation in intArrayOf(ExifInterface.ORIENTATION_TRANSPOSE, ExifInterface.ORIENTATION_ROTATE_90,
      ExifInterface.ORIENTATION_TRANSVERSE, ExifInterface.ORIENTATION_ROTATE_270)) {
      assertTrue(SampledVisionResize.swapsDimensions(orientation))
      assertNotNull(SampledVisionResize.orientationMatrix(orientation))
    }
    assertNull(SampledVisionResize.orientationMatrix(ExifInterface.ORIENTATION_NORMAL))
    assertNull(SampledVisionResize.orientationMatrix(ExifInterface.ORIENTATION_UNDEFINED))
  }

  // ---- 真实字节：边界解码与采样缩放作用于编码尺寸 ----
  // Android 单测没有 java.awt；用标准库 zip 手写最小 PNG 编码器。
  private fun pngChunk(type: String, data: ByteArray): ByteArray {
    val output = ByteArrayOutputStream()
    output.write(ByteBuffer.allocate(4).putInt(data.size).array())
    val typeBytes = type.toByteArray(Charsets.US_ASCII)
    output.write(typeBytes)
    output.write(data)
    val crc = CRC32()
    crc.update(typeBytes)
    crc.update(data)
    output.write(ByteBuffer.allocate(4).putInt(crc.value.toInt()).array())
    return output.toByteArray()
  }

  private fun png(width: Int, height: Int): ByteArray {
    val ihdr = ByteBuffer.allocate(13).apply {
      putInt(width)
      putInt(height)
      put(8) // 位深
      put(6) // RGBA
      put(0); put(0); put(0)
    }.array()
    val raw = ByteArrayOutputStream()
    val row = ByteArray(1 + width * 4) // 每行：过滤字节 0 + 全零像素
    repeat(height) { raw.write(row) }
    val deflater = Deflater()
    deflater.setInput(raw.toByteArray())
    deflater.finish()
    val idat = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (!deflater.finished()) {
      val count = deflater.deflate(buffer)
      idat.write(buffer, 0, count)
    }
    deflater.end()
    val output = ByteArrayOutputStream()
    output.write(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10))
    output.write(pngChunk("IHDR", ihdr))
    output.write(pngChunk("IDAT", idat.toByteArray()))
    output.write(pngChunk("IEND", ByteArray(0)))
    return output.toByteArray()
  }

  private fun pngSize(bytes: ByteArray): Pair<Int, Int> {
    val header = ByteBuffer.wrap(bytes)
    return header.getInt(16) to header.getInt(20)
  }

  @Test fun resizeDecodesWithSampleBudgetAndReportsTarget() {
    val result = VisionImageResizer.resize(png(4000, 2000), Bitmap.CompressFormat.PNG, 100, 2000, 100_000_000)
    assertEquals(2000, result.width)
    assertEquals(1000, result.height)
    assertTrue(result.byteSize > 0)
    val encoded = Base64.decode(result.base64, Base64.DEFAULT)
    assertEquals(2000 to 1000, pngSize(encoded))
  }

  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  @Test fun screenshotFitsLongEdgeWithoutCroppingOrFlatteningTransparency() {
    val target = File.createTempFile("screenshot", ".png")
    try {
      val source = ImageDecoder.createSource(ByteBuffer.wrap(png(1080, 2400)))
      val dimensions = VisionImageResizer.writeStaticPng(source, target, 2048, 5 * 1024 * 1024)
      assertEquals(921 to 2048, dimensions)
      assertEquals(dimensions, pngSize(target.readBytes()))
      val bitmap = BitmapFactory.decodeFile(target.path)
      assertEquals(Color.TRANSPARENT, bitmap.getPixel(0, 0))
      bitmap.recycle()
    } finally {
      target.delete()
    }
  }

  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  @Test fun noisyImageFitsEncodedByteBudget() {
    val input = Bitmap.createBitmap(640, 640, Bitmap.Config.ARGB_8888)
    val pixels = java.util.Random(42).ints(640L * 640).toArray()
    input.setPixels(pixels, 0, 640, 0, 0, 640, 640)
    val bytes = ByteArrayOutputStream()
    input.compress(Bitmap.CompressFormat.PNG, 100, bytes)
    input.recycle()
    val target = File.createTempFile("noisy", ".png")
    try {
      val limit = 256 * 1024
      assertTrue(bytes.size() > limit)
      val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes.toByteArray()))
      val dimensions = VisionImageResizer.writeStaticPng(source, target, 2048, limit)
      assertEquals(dimensions, pngSize(target.readBytes()))
      assertTrue(target.length() in 1L..limit.toLong())
    } finally {
      target.delete()
    }
  }

  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  @Test fun fileDecoderRejectsInvalidImageData() {
    val source = ImageDecoder.createSource(ByteBuffer.wrap(byteArrayOf(1, 2, 3)))
    assertThrows(ImageDecoder.DecodeException::class.java) { VisionImageResizer.validate(source) }
  }

  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  @Test fun animatedGifProducesItsFirstFrameAsPng() {
    // 两帧分别为红色和蓝色，验证输出带有首帧像素。
    val gif = Base64.decode("R0lGODlhAwACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAwACAAAIBgABCBwYEAAh+QQBCgABACwAAAAAAwACAIEAAP8AAAAAAAAAAAAIBgABCBwYEAA7", Base64.DEFAULT)
    val source = ImageDecoder.createSource(ByteBuffer.wrap(gif))
    VisionImageResizer.validate(source)
    val result = VisionImageResizer.readFirstFrame(source)
    val encoded = Base64.decode(result.base64, Base64.DEFAULT)
    assertEquals(3 to 2, pngSize(encoded))
    assertEquals(encoded.size, result.byteSize)
    val frame = BitmapFactory.decodeByteArray(encoded, 0, encoded.size)
    try {
      assertEquals(Color.RED, frame.getPixel(0, 0))
    } finally {
      frame.recycle()
    }
  }

  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  @Test fun jpegMissingOnlyItsEndMarkerCanBeCompletedWithoutReencoding() {
    val source = Bitmap.createBitmap(320, 240, Bitmap.Config.ARGB_8888)
    val output = ByteArrayOutputStream()
    try {
      source.eraseColor(Color.GREEN)
      assertTrue(source.compress(Bitmap.CompressFormat.JPEG, 90, output))
    } finally {
      source.recycle()
    }
    val jpeg = output.toByteArray()
    val missingEnd = jpeg.copyOf(jpeg.size - 2)
    assertThrows(ImageDecoder.DecodeException::class.java) {
      VisionImageResizer.validate(ImageDecoder.createSource(ByteBuffer.wrap(missingEnd)))
    }
    val endMarker = byteArrayOf(0xff.toByte(), 0xd9.toByte())
    VisionImageResizer.validate(ImageDecoder.createSource(ByteBuffer.wrap(missingEnd + endMarker)))
    assertThrows(ImageDecoder.DecodeException::class.java) {
      VisionImageResizer.validate(ImageDecoder.createSource(ByteBuffer.wrap(jpeg.copyOf(400) + endMarker)))
    }
  }
}
