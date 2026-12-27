package expo.modules.zipreader

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File
import java.util.UUID

/** Manifest 按类名合并 Provider，分享目录须与设备助手安装包的授权独立。 */
class ArchiveShareProvider : FileProvider()

/** 分享暂存与延后回收：只管理 cacheDir/archive-share 下本模块的任务目录。 */
internal object ArchiveShareStore {
  const val DIRECTORY_NAME = "archive-share"
  const val RETENTION_MS = 60 * 60 * 1000L
  private const val BUFFER_SIZE = 64 * 1024

  /** 清理超过保留期的暂存任务；选择器关闭后接收方仍可能读取，因此不按关闭事件立即删除。 */
  fun pruneExpired(cacheDir: File, now: Long, retentionMs: Long = RETENTION_MS) {
    val root = File(cacheDir.canonicalFile, DIRECTORY_NAME)
    val children = root.listFiles() ?: return
    for (child in children) {
      if (now - newestModified(child) > retentionMs) child.deleteRecursively()
    }
  }

  fun stage(cacheDir: File, source: File, displayName: String): File {
    val root = File(cacheDir.canonicalFile, DIRECTORY_NAME).canonicalFile
    val directory = File(root, UUID.randomUUID().toString())
    if (!directory.mkdirs()) throw ArchiveFailure("ERR_ARCHIVE_STAGE_FAILED", "无法准备分享文件")
    val target = File(directory, displayName).canonicalFile
    if (!target.path.startsWith(root.path + File.separator)) {
      directory.deleteRecursively()
      throw ArchiveFailure("ERR_ARCHIVE_INVALID_NAME", "文件名无效")
    }
    try {
      source.inputStream().use { input ->
        target.outputStream().use { output ->
          val buffer = ByteArray(BUFFER_SIZE)
          while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            output.write(buffer, 0, count)
          }
        }
      }
      return target
    } catch (error: Exception) {
      directory.deleteRecursively()
      if (error is ArchiveFailure) throw error
      throw ArchiveFailure("ERR_ARCHIVE_STAGE_FAILED", "无法准备分享文件", error)
    }
  }

  /** 只删除本模块暂存根目录下的任务目录，不能借调用方传入的路径删除其他缓存内容。 */
  fun discardStaged(cacheDir: File, staged: File) {
    val root = File(cacheDir.canonicalFile, DIRECTORY_NAME).canonicalFile
    val directory = staged.canonicalFile.parentFile ?: return
    if (directory.parentFile?.path == root.path) directory.deleteRecursively()
  }

  private fun newestModified(file: File): Long {
    if (!file.isDirectory) return file.lastModified()
    var newest = file.lastModified()
    file.listFiles()?.forEach { child -> newest = maxOf(newest, newestModified(child)) }
    return newest
  }
}

/** 分享 Intent 同时把 URI 放进 ClipData，系统选择器目标才能获得本次只读授权。 */
internal object ShareIntentFactory {
  fun chooser(context: Context, contentUri: Uri, mimeType: String, displayName: String): Intent {
    val send = Intent(Intent.ACTION_SEND).apply {
      type = mimeType
      putExtra(Intent.EXTRA_STREAM, contentUri)
      clipData = ClipData.newUri(context.contentResolver, displayName, contentUri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    return Intent.createChooser(send, null).apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
  }
}
