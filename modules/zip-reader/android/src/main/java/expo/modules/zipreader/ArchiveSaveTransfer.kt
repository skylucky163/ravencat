package expo.modules.zipreader

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import kotlinx.coroutines.CompletableDeferred
import java.io.File
import java.io.Serializable

internal data class SaveContractInput(val requestId: String, val mimeType: String, val title: String) : Serializable
internal data class SaveContractResult(val requestId: String, val uri: String?) : Serializable

/** 系统「另存为」入口：取消或未返回 URI 都视为 cancelled，只有拿到目标 URI 才写入。 */
internal class CreateDocumentContract : AppContextActivityResultContract<SaveContractInput, SaveContractResult> {
  override fun createIntent(context: Context, input: SaveContractInput): Intent =
    Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = input.mimeType
      putExtra(Intent.EXTRA_TITLE, input.title)
    }

  override fun parseResult(input: SaveContractInput, resultCode: Int, intent: Intent?): SaveContractResult {
    val uri = if (resultCode == Activity.RESULT_OK) intent?.data?.toString() else null
    return SaveContractResult(input.requestId, uri)
  }
}

/** 保存请求单飞：同一时间只允许一个系统另存为，并用 requestId 拒绝前一次请求的迟到结果。 */
internal class SaveRequestGate {
  class Pending internal constructor(val requestId: String) {
    private val result = CompletableDeferred<SaveContractResult>()
    suspend fun await(): SaveContractResult = result.await()
    internal fun deliver(value: SaveContractResult): Boolean = result.complete(value)
    internal fun fail(error: Throwable) { result.completeExceptionally(error) }
  }

  private var pending: Pending? = null

  @Synchronized fun claim(requestId: String): Pending {
    if (pending != null) throw ArchiveFailure("ERR_ARCHIVE_SAVE_BUSY", "已有保存操作正在进行，请先完成或取消当前保存")
    return Pending(requestId).also { pending = it }
  }

  /** 只投递给当前请求；旧 requestId 的结果直接忽略。 */
  @Synchronized fun complete(result: SaveContractResult): Boolean {
    val current = pending ?: return false
    if (current.requestId != result.requestId) return false
    return current.deliver(result)
  }

  @Synchronized fun release(requestId: String) {
    if (pending?.requestId == requestId) pending = null
  }

  @Synchronized fun interrupt(message: String) {
    val current = pending ?: return
    pending = null
    current.fail(ArchiveFailure("ERR_ARCHIVE_INTERRUPTED", message))
  }
}

/** 把缓存文件复制到用户选择的文档 URI；只在复制和关闭都完成后返回，失败删除刚创建的文档。 */
internal object ArchiveDocumentWriter {
  private const val BUFFER_SIZE = 64 * 1024

  fun copy(resolver: ContentResolver, destination: Uri, source: File) {
    try {
      val output = resolver.openOutputStream(destination, "w")
        ?: throw ArchiveFailure("ERR_ARCHIVE_SAVE_FAILED", "无法写入所选位置")
      output.use { stream ->
        source.inputStream().use { input ->
          val buffer = ByteArray(BUFFER_SIZE)
          while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            stream.write(buffer, 0, count)
          }
        }
        stream.flush()
      }
    } catch (error: Exception) {
      try {
        resolver.delete(destination, null, null)
      } catch (cleanup: Exception) {
        error.addSuppressed(cleanup)
      }
      if (error is ArchiveFailure) throw error
      throw ArchiveFailure("ERR_ARCHIVE_SAVE_FAILED", "保存文件失败", error)
    }
  }
}
