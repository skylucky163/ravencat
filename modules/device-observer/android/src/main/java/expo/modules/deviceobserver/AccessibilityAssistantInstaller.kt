package expo.modules.deviceobserver

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.content.FileProvider
import com.skylucky.kimiphone.accessibility.contract.AssistantContract
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal class AssistantDownloadException(
  val reason: String,
  message: String,
  cause: Throwable? = null,
) : CodedException(
  "ERR_ASSISTANT_DOWNLOAD_${reason.uppercase()}",
  message,
  cause,
)

/**
 * 配套助手安装包事实。助手 APK 只作为 Gitee 发行附件独立发布；
 * 主应用只携带版本、下载地址与 SHA-256，发布助手新版本时同步更新这里。
 */
internal object AccessibilityAssistantRelease {
  const val VERSION = "1.0.0"
  const val DOWNLOAD_URL =
    "https://gitee.com/skylucky163/ravencat/releases/download/" +
      "assistant-v$VERSION/RavenCat-accessibility-assistant-$VERSION.apk"

  // 首个助手 APK 发布到 Gitee 时填入实际值；为空表示尚未发布，
  // 下载入口如实报「尚未发布」，绝不跳过校验放行。
  const val SHA256 = ""
}

/**
 * 助手安装链路：下载 → 校验哈希/包名/版本/签名 → 交系统安装器。
 * 不访问 Gitee 之外的来源，失败即删除半成品，不留可安装的脏文件。
 */
internal class AccessibilityAssistantInstaller(
  private val context: Context,
) {
  fun companionInfo(): Map<String, Any?> {
    return mapOf(
      "packageName" to AssistantContract.helperPackageForClient(context.packageName),
      "version" to AccessibilityAssistantRelease.VERSION,
      "downloadUrl" to AccessibilityAssistantRelease.DOWNLOAD_URL,
      "downloadAvailable" to AccessibilityAssistantRelease.SHA256.isNotBlank(),
    )
  }

  private fun downloadDirectory(): File {
    return File(context.cacheDir, "accessibility-assistant")
  }

  fun downloadedFile(): File {
    return File(downloadDirectory(), "ravencat-accessibility-assistant-${AccessibilityAssistantRelease.SHA256}.apk")
  }

  /** 下载并校验；进度经 onProgress(receivedBytes, totalBytes) 回调，total 未知时为 -1。 */
  suspend fun downloadVerifiedApk(
    onProgress: (receivedBytes: Long, totalBytes: Long) -> Unit,
  ): File = artifactLock.withLock {
    if (AccessibilityAssistantRelease.SHA256.isBlank()) {
      throw AssistantDownloadException(
        "not_published",
        "配套无障碍助手尚未发布，请等待 RavenCat 更新",
      )
    }
    withContext(Dispatchers.IO) { fetchVerifiedApk(onProgress) }
  }

  private suspend fun fetchVerifiedApk(onProgress: (Long, Long) -> Unit): File {
    val directory = downloadDirectory()
    if (!directory.exists() && !directory.mkdirs()) {
      throw AssistantDownloadException("download_failed", "无法创建助手安装包缓存目录")
    }
    val target = downloadedFile()
    if (target.isFile) return target
    val partial = File(directory, "ravencat-accessibility-assistant.partial.apk")

    try {
      withContext(Dispatchers.IO) {
        val connection = URL(AccessibilityAssistantRelease.DOWNLOAD_URL)
          .openConnection() as HttpURLConnection
        try {
          connection.connectTimeout = 15_000
          connection.readTimeout = 30_000
          connection.instanceFollowRedirects = true
          connection.connect()
          if (connection.responseCode != HttpURLConnection.HTTP_OK) {
            throw AssistantDownloadException(
              "download_failed",
              "助手安装包下载失败（HTTP ${connection.responseCode}）",
            )
          }
          val total = connection.contentLengthLong
          var received = 0L
          var lastReported = 0L
          connection.inputStream.use { input ->
            partial.outputStream().use { output ->
              val buffer = ByteArray(64 * 1024)
              while (isActive) {
                val count = input.read(buffer)
                if (count < 0) {
                  break
                }
                output.write(buffer, 0, count)
                received += count
                if (received - lastReported >= PROGRESS_REPORT_INTERVAL) {
                  lastReported = received
                  onProgress(received, total)
                }
              }
            }
          }
          onProgress(received, total)
          if (total >= 0 && received != total) {
            throw AssistantDownloadException(
              "download_failed",
              "助手安装包下载不完整",
            )
          }
        } finally {
          connection.disconnect()
        }
      }
      verify(partial)
      check(partial.renameTo(target)) { "无法保存已校验的助手安装包" }
      return target
    } catch (error: Exception) {
      partial.delete()
      if (error is kotlinx.coroutines.CancellationException) throw error
      if (error is AssistantDownloadException) {
        throw error
      }
      throw AssistantDownloadException(
        "download_failed",
        error.message ?: "助手安装包下载失败",
        error,
      )
    }
  }

  /** 校验文件哈希、助手包名、版本与签名；任何一项不符都拒绝安装。 */
  private fun verify(file: File) {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(64 * 1024)
      while (true) {
        val count = input.read(buffer)
        if (count < 0) {
          break
        }
        digest.update(buffer, 0, count)
      }
    }
    val actual = digest.digest().joinToString("") { "%02x".format(it) }
    if (!actual.equals(AccessibilityAssistantRelease.SHA256, ignoreCase = true)) {
      throw AssistantDownloadException(
        "hash_mismatch",
        "助手安装包校验值不符，已删除，请重新下载",
      )
    }

    val manager = context.packageManager
    val archiveInfo = manager.getPackageArchiveInfo(
      file.absolutePath,
      PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
    ) ?: throw AssistantDownloadException("package_invalid", "助手安装包无法识别")

    val expectedPackage = AssistantContract.helperPackageForClient(context.packageName)
    if (archiveInfo.packageName != expectedPackage) {
      throw AssistantDownloadException(
        "package_mismatch",
        "安装包包名与配套无障碍助手不符，已删除",
      )
    }
    if (archiveInfo.versionName != AccessibilityAssistantRelease.VERSION) {
      throw AssistantDownloadException(
        "version_mismatch",
        "安装包版本与 RavenCat 配套的助手版本不符，已删除",
      )
    }

    val archiveSigners = archiveInfo.signingInfo?.apkContentsSigners
    val ownSigners = manager.getPackageInfo(
      context.packageName,
      PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
    ).signingInfo?.apkContentsSigners
    val archiveSignature = archiveSigners?.singleOrNull()?.toByteArray()
    val ownSignature = ownSigners?.singleOrNull()?.toByteArray()
    if (archiveSignature == null || ownSignature == null ||
      !archiveSignature.contentEquals(ownSignature)
    ) {
      throw AssistantDownloadException(
        "signature_mismatch",
        "安装包签名与 RavenCat 不一致，已删除",
      )
    }
  }

  /** 打开系统安装确认页；安装事实由回到应用后的重新检测确认。 */
  fun createInstallIntent(file: File): Intent {
    val uri = FileProvider.getUriForFile(
      context,
      "${context.packageName}.accessibilityassistant",
      file,
    )
    return Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
  }

  /** 安装完成或放弃后清理安装包；可再生成的缓存不保留。 */
  suspend fun cleanup() = artifactLock.withLock {
    withContext(Dispatchers.IO) {
      downloadDirectory().listFiles()?.forEach { it.delete() }
    }
  }

  private companion object {
    val artifactLock = Mutex()
    private const val PROGRESS_REPORT_INTERVAL = 256 * 1024L
  }
}
