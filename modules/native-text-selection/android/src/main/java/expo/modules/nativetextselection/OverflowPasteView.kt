package expo.modules.nativetextselection

import android.content.Context
import android.net.Uri
import android.view.ContentInfo
import android.view.View
import android.widget.EditText
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import kotlin.math.abs

internal data class OverflowPasteResult(
  val fileUri: String? = null,
  val byteSize: Long = 0,
  val tooLarge: Boolean = false
)

/** 在 EditText 修改草稿之前处理系统剪贴板粘贴。 */
class OverflowPasteView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var inlineLimit = 0
  var attachmentByteLimit = 0
  private val onOverflowPaste by EventDispatcher()

  // RN 分别测量和布局容器与输入框。即使跳过 onLayout，LinearLayout 的默认测量
  // 仍会按短草稿的宽度重建文字排版，因此这里只接收 RN 分给容器的尺寸。
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    if (child is EditText) {
      child.interceptOverflowPaste({ inlineLimit }, { attachmentByteLimit }) { result ->
        onOverflowPaste(
          buildMap {
            result.fileUri?.let { put("fileUri", it) }
            put("byteSize", result.byteSize.toDouble())
            if (result.tooLarge) put("tooLarge", true)
          }
        )
      }
    }
  }

  override fun onViewRemoved(child: View) {
    if (child is EditText) child.setOnReceiveContentListener(null, null)
    super.onViewRemoved(child)
  }
}

internal fun EditText.interceptOverflowPaste(
  inlineLimit: () -> Int,
  attachmentByteLimit: () -> Int,
  onOverflow: (OverflowPasteResult) -> Unit
) {
  setOnReceiveContentListener(arrayOf("text/*")) { _, payload ->
    val limit = inlineLimit()
    if (limit <= 0 || payload.source != ContentInfo.SOURCE_CLIPBOARD) {
      return@setOnReceiveContentListener payload
    }
    val clip = payload.clip
    val items = (0 until clip.itemCount).map { clip.getItemAt(it).text ?: return@setOnReceiveContentListener payload }
    val pastedLength = items.sumOf { it.length.toLong() } + (items.size - 1)
    val selectedLength = abs(selectionEnd.coerceAtLeast(0) - selectionStart.coerceAtLeast(0))
    if (pastedLength + length() - selectedLength <= limit) return@setOnReceiveContentListener payload

    val maxBytes = attachmentByteLimit().toLong()
    // 任意字符串的 UTF-8 字节数恒不少于其 UTF-16 长度；先 O(1) 快速拒绝，避免为超大剪贴板分配整块内存。
    if (maxBytes <= 0L || pastedLength > maxBytes) {
      onOverflow(OverflowPasteResult(tooLarge = true))
      return@setOnReceiveContentListener null
    }
    // 分块流式编码写入缓存临时文件并累计字节，事件仅回传 URI 和字节数，避免大字符串跨 RN 桥传输。
    val directory = File(context.cacheDir, "overflow-paste").apply { mkdirs() }
    val file = File(directory, "paste-${UUID.randomUUID()}.txt")
    val result = try {
      var totalBytes = 0L
      var exceeded = false
      BufferedOutputStream(FileOutputStream(file)).use { out ->
        for ((index, item) in items.withIndex()) {
          if (index > 0) {
            totalBytes += 1L
            if (totalBytes > maxBytes) {
              exceeded = true
              break
            }
            out.write('\n'.code)
          }
          val chunkSize = 8192
          var pos = 0
          while (pos < item.length) {
            var end = minOf(pos + chunkSize, item.length)
            if (end < item.length && Character.isHighSurrogate(item[end - 1])) {
              end -= 1
            }
            if (end <= pos) end = minOf(pos + 2, item.length)
            val encoded = item.subSequence(pos, end).toString().toByteArray(Charsets.UTF_8)
            totalBytes += encoded.size.toLong()
            if (totalBytes > maxBytes) {
              exceeded = true
              break
            }
            out.write(encoded)
            pos = end
          }
          if (exceeded) break
        }
      }
      if (exceeded) {
        file.delete()
        OverflowPasteResult(tooLarge = true)
      } else {
        OverflowPasteResult(fileUri = Uri.fromFile(file).toString(), byteSize = totalBytes)
      }
    } catch (_: IOException) {
      file.delete()
      OverflowPasteResult()
    }
    onOverflow(result)
    null
  }
}
