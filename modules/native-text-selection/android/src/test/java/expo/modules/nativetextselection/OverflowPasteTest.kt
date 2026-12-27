package expo.modules.nativetextselection

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Canvas
import android.net.Uri
import android.text.InputFilter
import android.view.KeyEvent
import android.view.View.MeasureSpec
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.EditText
import expo.modules.kotlin.AppContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito.mock
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OverflowPasteTest {
  @Test fun `remeasuring the paste container preserves the width assigned to the editor`() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val container = OverflowPasteView(activity, mock(AppContext::class.java))
    val input = EditText(activity).apply {
      setSingleLine(false)
      setText("短")
    }
    container.addView(input)
    fun exact(size: Int) = MeasureSpec.makeMeasureSpec(size, MeasureSpec.EXACTLY)

    // 模拟 RN 分别布局父子，随后只有容器重新测量，编辑框的布局没有变化。
    container.measure(exact(480), exact(96))
    container.layout(0, 0, 480, 96)
    input.measure(exact(480), exact(96))
    input.layout(0, 0, 480, 96)
    val textWidth = input.layout.width
    input.text.append("句")
    input.requestLayout()
    container.measure(exact(480), exact(96))
    container.layout(0, 0, 480, 96)
    input.draw(Canvas())

    assertEquals(textWidth, input.layout.width)
    assertEquals(480, input.measuredWidth)
  }

  @Test fun `system paste keeps the selected draft and writes overflow text to cache file`() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().visible().get()
    val input = EditText(activity).apply {
      filters = arrayOf(InputFilter.LengthFilter(6))
      setText("草稿🙂")
    }
    activity.setContentView(input)
    input.requestFocus()
    input.setSelection(0, 2)
    val clipboard = activity.getSystemService(ClipboardManager::class.java)
    val results = mutableListOf<OverflowPasteResult>()
    var inlineLimit = 6
    input.interceptOverflowPaste({ inlineLimit }, { 1024 }) { results.add(it) }

    fun paste(text: String) {
      clipboard.setPrimaryClip(ClipData.newPlainText("测试", text))
      input.onTextContextMenuItem(android.R.id.pasteAsPlainText)
    }

    paste("一二三四")
    assertEquals("一二三四🙂", input.text.toString())
    assertEquals(emptyList<OverflowPasteResult>(), results)

    input.setSelection(0, 1)
    val overflow = "未\n截🙂断"
    paste(overflow)
    assertEquals("一二三四🙂", input.text.toString())
    val written = File(Uri.parse(results.single().fileUri!!).path!!)
    assertEquals(overflow, written.readText(Charsets.UTF_8))
    assertEquals(overflow.toByteArray(Charsets.UTF_8).size.toLong(), results[0].byteSize)
    results.clear()

    // 字节上限按 UTF-8 计算而非字符数：5 个汉字约 15 字节，超出 12 字节上限即拒绝且不留临时文件。
    input.setSelection(0, 1)
    val beforeOverflowFiles = activity.cacheDir.listFiles()?.map { it.name }?.toSet().orEmpty()
    input.interceptOverflowPaste({ inlineLimit }, { 12 }) { results.add(it) }
    paste("字".repeat(5))
    assertEquals(listOf(OverflowPasteResult(tooLarge = true)), results)
    assertEquals("一二三四🙂", input.text.toString())
    val afterOverflowFiles = activity.cacheDir.listFiles()?.map { it.name }?.toSet().orEmpty()
    assertEquals(beforeOverflowFiles, afterOverflowFiles)

    inlineLimit = 0
    input.selectAll()
    paste("一二三四五六七")
    assertEquals("一二三四五六", input.text.toString())
    assertEquals(1, results.size)
  }

  @Test fun `hardware keyboard and accessibility use the same clipboard route`() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().visible().get()
    val input = EditText(activity).apply { setText("草稿") }
    activity.setContentView(input)
    input.requestFocus()
    input.setSelection(input.length())
    val clipboard = activity.getSystemService(ClipboardManager::class.java)
    val text = "硬件和无障碍粘贴"
    clipboard.setPrimaryClip(ClipData.newPlainText("测试", text))
    val results = mutableListOf<OverflowPasteResult>()
    input.interceptOverflowPaste({ 6 }, { 1024 }) { results.add(it) }

    val ctrlV = KeyEvent(0L, 0L, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_V, 0, KeyEvent.META_CTRL_ON)
    assertTrue(input.onKeyShortcut(KeyEvent.KEYCODE_V, ctrlV))
    assertTrue(input.performAccessibilityAction(AccessibilityNodeInfo.ACTION_PASTE, null))
    assertEquals(2, results.size)
    assertEquals(text, File(Uri.parse(results[0].fileUri!!).path!!).readText(Charsets.UTF_8))
    assertEquals(text, File(Uri.parse(results[1].fileUri!!).path!!).readText(Charsets.UTF_8))
    assertEquals("草稿", input.text.toString())
  }

  @Test fun `streaming write preserves surrogate pair across 8192 chunk boundary`() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().visible().get()
    val input = EditText(activity).apply { setText("") }
    activity.setContentView(input)
    input.requestFocus()
    val clipboard = activity.getSystemService(ClipboardManager::class.java)
    val results = mutableListOf<OverflowPasteResult>()
    input.interceptOverflowPaste({ 6 }, { 64 * 1024 }) { results.add(it) }

    // 8191 个 ASCII + 1 个 2-code-unit 代理对表情，使代理对正好跨过 8192 字符块边界。
    val text = "a".repeat(8191) + "🙂" + "b".repeat(100)
    clipboard.setPrimaryClip(ClipData.newPlainText("测试", text))
    input.onTextContextMenuItem(android.R.id.pasteAsPlainText)

    val result = results.single()
    val written = File(Uri.parse(result.fileUri!!).path!!)
    assertEquals(text, written.readText(Charsets.UTF_8))
    assertEquals(text.toByteArray(Charsets.UTF_8).size.toLong(), result.byteSize)
  }
}
