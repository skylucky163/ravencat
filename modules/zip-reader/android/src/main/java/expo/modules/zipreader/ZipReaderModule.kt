package expo.modules.zipreader

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import expo.modules.kotlin.activityresult.AppContextActivityResultFallbackCallback
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

private const val SHARE_PROVIDER_SUFFIX = ".archivetransfer"

class ZipReaderModule : Module() {
  private var saveLauncher: AppContextActivityResultLauncher<SaveContractInput, SaveContractResult>? = null
  private val saveRequests = SaveRequestGate()

  override fun definition() = ModuleDefinition {
    Name("RavenCatZipReader")

    AsyncFunction("listFiles") { archiveUri: String, limit: Int ->
      codedSync { ZipEntryReader.listFiles(cacheFile(archiveUri, true), limit) }
    }

    AsyncFunction("readText") { archiveUri: String, name: String, limit: Int ->
      codedSync { ZipEntryReader.readText(cacheFile(archiveUri, requireExisting = true), name, limit) }
    }

    AsyncFunction("extract") { archiveUri: String, name: String, targetUri: String, limit: Int ->
      codedSync { ZipEntryReader.extract(cacheFile(archiveUri, true), name, cacheFile(targetUri, false), limit) }
    }

    AsyncFunction("writeZipArchive") Coroutine { payload: Map<String, Any?> ->
      coded { writeArchive(payload) }
    }

    RegisterActivityContracts {
      saveLauncher = registerForActivityResult(
        CreateDocumentContract(),
        AppContextActivityResultFallbackCallback<SaveContractInput, SaveContractResult> { _, result ->
          saveRequests.complete(result)
        },
      )
    }

    AsyncFunction("saveCachedFile") Coroutine { sourceUri: String, displayName: String, mimeType: String ->
      coded { saveCachedFile(sourceUri, displayName, mimeType) }
    }

    AsyncFunction("shareCachedFile") Coroutine { sourceUri: String, displayName: String, mimeType: String ->
      coded { shareCachedFile(sourceUri, displayName, mimeType); null }
    }

    OnDestroy { saveRequests.interrupt("保存操作已中断") }
  }

  private fun cacheFile(uri: String, requireExisting: Boolean): File {
    val context = requireContext()
    val file = ArchivePaths.resolveFileUri(uri)
    if (!ArchivePaths.isInside(file, context.cacheDir)) {
      throw ArchiveFailure("ERR_ARCHIVE_OUTSIDE_CACHE", "文件不在应用缓存目录内")
    }
    if (requireExisting && !file.isFile) throw ArchiveFailure("ERR_ARCHIVE_SOURCE_MISSING", "找不到压缩包")
    return file
  }

  private suspend fun writeArchive(payload: Map<String, Any?>) = withContext(Dispatchers.IO) {
    val context = requireContext()
    val cacheDir = context.cacheDir
    val targetUri = requireString(payload, "targetUri")
    val manifestPath = requireString(payload, "manifestPath")
    val manifestText = requireString(payload, "manifestText")
    val rawFiles = payload["files"] as? List<*>
      ?: throw ArchiveFailure("ERR_ARCHIVE_INVALID_ARGUMENT", "缺少要打包的文件列表")
    ArchiveShareStore.pruneExpired(cacheDir, System.currentTimeMillis())
    val target = ArchivePaths.resolveCacheTarget(targetUri, cacheDir)
    val files = rawFiles.mapIndexed { index, item ->
      val map = item as? Map<*, *>
        ?: throw ArchiveFailure("ERR_ARCHIVE_INVALID_ARGUMENT", "第 ${index + 1} 个文件参数无效")
      val path = map["path"] as? String
        ?: throw ArchiveFailure("ERR_ARCHIVE_INVALID_ARGUMENT", "第 ${index + 1} 个文件缺少路径")
      val sourceUri = map["sourceUri"] as? String
        ?: throw ArchiveFailure("ERR_ARCHIVE_INVALID_ARGUMENT", "第 ${index + 1} 个文件缺少来源")
      val source = ArchivePaths.resolveOwnedSource(sourceUri, listOf(cacheDir, context.filesDir), "图片文件")
      ArchiveFileSource(path, source)
    }
    ZipArchiveWriter.write(target, manifestPath, manifestText, files)
  }

  private suspend fun saveCachedFile(sourceUri: String, displayName: String, mimeType: String): String {
    val context = requireContext()
    val cacheDir = context.cacheDir
    val name = ArchivePaths.requireDisplayName(displayName)
    val mime = ArchivePaths.requireMimeType(mimeType)
    val source = withContext(Dispatchers.IO) {
      ArchiveShareStore.pruneExpired(cacheDir, System.currentTimeMillis())
      ArchivePaths.resolveCacheFile(sourceUri, cacheDir, "待保存文件")
    }
    val requestId = UUID.randomUUID().toString()
    val pending = saveRequests.claim(requestId)
    try {
      withContext(Dispatchers.Main) {
        val launcher = saveLauncher
          ?: throw ArchiveFailure("ERR_ARCHIVE_NOT_READY", "保存界面尚未就绪，请稍后重试")
        try {
          launcher.launch(SaveContractInput(requestId, mime, name)) { result ->
            saveRequests.complete(result)
          }
        } catch (error: CancellationException) {
          throw error
        } catch (error: Exception) {
          throw ArchiveFailure("ERR_ARCHIVE_SAVE_FAILED", "无法打开保存界面", error)
        }
      }
      val result = pending.await()
      val destination = result.uri ?: return "cancelled"
      withContext(Dispatchers.IO) {
        ArchiveDocumentWriter.copy(context.contentResolver, Uri.parse(destination), source)
      }
      return "saved"
    } finally {
      saveRequests.release(requestId)
    }
  }

  private suspend fun shareCachedFile(sourceUri: String, displayName: String, mimeType: String) {
    val context = requireContext()
    val cacheDir = context.cacheDir
    val name = ArchivePaths.requireDisplayName(displayName)
    val mime = ArchivePaths.requireMimeType(mimeType)
    val source = withContext(Dispatchers.IO) {
      ArchiveShareStore.pruneExpired(cacheDir, System.currentTimeMillis())
      ArchivePaths.resolveCacheFile(sourceUri, cacheDir, "待分享文件")
    }
    val staged = withContext(Dispatchers.IO) { ArchiveShareStore.stage(cacheDir, source, name) }
    try {
      val contentUri = try {
        FileProvider.getUriForFile(context, context.packageName + SHARE_PROVIDER_SUFFIX, staged)
      } catch (error: Exception) {
        throw ArchiveFailure("ERR_ARCHIVE_SHARE_FAILED", "无法准备系统分享", error)
      }
      withContext(Dispatchers.Main) {
        val activity = appContext.currentActivity
          ?: throw ArchiveFailure("ERR_ARCHIVE_NO_ACTIVITY", "需要在前台界面分享文件")
        try {
          activity.startActivity(ShareIntentFactory.chooser(context, contentUri, mime, name))
        } catch (error: Exception) {
          throw ArchiveFailure("ERR_ARCHIVE_SHARE_FAILED", "无法打开系统分享", error)
        }
      }
    } catch (error: Exception) {
      withContext(Dispatchers.IO) { ArchiveShareStore.discardStaged(cacheDir, staged) }
      throw error
    }
    // 唤起成功即由平台接管：移除调用方源文件，暂存副本按保留期延后回收。
    withContext(Dispatchers.IO) { source.delete() }
  }

  private fun requireContext(): Context =
    appContext.reactContext ?: throw ArchiveFailure("ERR_ARCHIVE_CONTEXT_LOST", "应用上下文不可用，请重试")

  private fun requireString(map: Map<*, *>, key: String): String =
    map[key] as? String ?: throw ArchiveFailure("ERR_ARCHIVE_INVALID_ARGUMENT", "缺少参数：$key")

  private fun <T> codedSync(block: () -> T): T = try {
    block()
  } catch (error: Throwable) {
    throw error.toArchiveCodedException()
  }

  private suspend fun <T> coded(block: suspend () -> T): T = try {
    block()
  } catch (error: Throwable) {
    throw error.toArchiveCodedException()
  }
}

private fun Throwable.toArchiveCodedException(): CodedException = when (this) {
  is CancellationException -> throw this
  is CodedException -> this
  is ArchiveFailure -> CodedException(code, message, this)
  else -> CodedException("ERR_ARCHIVE_FAILED", message ?: "文件操作失败", this)
}
