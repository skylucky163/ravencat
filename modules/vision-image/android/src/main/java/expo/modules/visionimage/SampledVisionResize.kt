package expo.modules.visionimage

import android.graphics.Matrix
import android.media.ExifInterface

/** 缩放计划是纯计算：目标尺寸、解码采样率与 EXIF 方向矩阵，JVM 单测直接覆盖。 */
internal object SampledVisionResize {
  data class Target(val width: Int, val height: Int)
  data class Plan(val target: Target, val sampleSize: Int)

  fun plan(width: Int, height: Int, orientation: Int, maxEdge: Int, maxPixels: Int): Plan {
    val swapsAxes = swapsDimensions(orientation)
    val orientedWidth = if (swapsAxes) height else width
    val orientedHeight = if (swapsAxes) width else height
    val target = targetSize(orientedWidth, orientedHeight, maxEdge, maxPixels)
    // 采样在两个轴上按相同比例进行，因此源尺寸和目标尺寸可以在同一旋转后的坐标系计算。
    return Plan(target, sampleSize(orientedWidth, orientedHeight, target))
  }

  /** 与请求层同一规则：同时满足单边与总像素预算，等比、只缩小不放大。 */
  fun targetSize(width: Int, height: Int, maxEdge: Int, maxPixels: Int): Target {
    require(width > 0 && height > 0) { "源尺寸必须为正数" }
    require(maxEdge > 0 && maxPixels > 0) { "缩放预算必须为正数" }
    val scale = minOf(
      1.0,
      minOf(maxEdge, maxPixels).toDouble() / maxOf(width, height),
      Math.sqrt(maxPixels.toDouble() / (width.toDouble() * height)),
    )
    return Target(
      maxOf(1, Math.floor(width * scale).toInt()),
      maxOf(1, Math.floor(height * scale).toInt()),
    )
  }

  /** 采样率取 2 的幂：解码结果不缩到目标以下以保证质量，内存随采样率平方下降。 */
  fun sampleSize(width: Int, height: Int, target: Target): Int {
    var sample = 1
    while (width / (sample * 2) >= target.width && height / (sample * 2) >= target.height) {
      sample *= 2
    }
    return sample
  }

  fun swapsDimensions(orientation: Int): Boolean = orientation == ExifInterface.ORIENTATION_TRANSPOSE ||
    orientation == ExifInterface.ORIENTATION_ROTATE_90 ||
    orientation == ExifInterface.ORIENTATION_TRANSVERSE ||
    orientation == ExifInterface.ORIENTATION_ROTATE_270

  /** 输出图片不再携带 EXIF，方向必须烘进像素。 */
  fun orientationMatrix(orientation: Int): Matrix? = when (orientation) {
    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> Matrix().apply { setScale(-1f, 1f) }
    ExifInterface.ORIENTATION_ROTATE_180 -> Matrix().apply { setRotate(180f) }
    ExifInterface.ORIENTATION_FLIP_VERTICAL -> Matrix().apply { setScale(1f, -1f) }
    ExifInterface.ORIENTATION_TRANSPOSE -> Matrix().apply { setRotate(90f); postScale(-1f, 1f) }
    ExifInterface.ORIENTATION_ROTATE_90 -> Matrix().apply { setRotate(90f) }
    ExifInterface.ORIENTATION_TRANSVERSE -> Matrix().apply { setRotate(270f); postScale(-1f, 1f) }
    ExifInterface.ORIENTATION_ROTATE_270 -> Matrix().apply { setRotate(270f) }
    else -> null
  }
}
