package expo.modules.zipreader

import android.net.Uri
import java.io.File

/** 原生文件边界：只接受应用私有目录内的 file URI。 */
internal object ArchivePaths {
  private val MIME_TYPE = Regex("^[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]*/[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]*$")

  fun resolveFileUri(uri: String): File {
    val parsed = Uri.parse(uri)
    val path = parsed.path
    if (parsed.scheme != "file" || !parsed.authority.isNullOrEmpty() || path.isNullOrEmpty()) {
      throw ArchiveFailure("ERR_ARCHIVE_INVALID_URI", "文件地址无效")
    }
    return File(path).canonicalFile
  }

  fun isInside(file: File, root: File): Boolean =
    file.canonicalPath.startsWith(root.canonicalFile.path + File.separator)

  /** 保存、分享与旧读取入口只能访问应用缓存内的文件。 */
  fun resolveCacheFile(uri: String, cacheDir: File, label: String): File {
    val file = resolveFileUri(uri)
    if (!isInside(file, cacheDir)) throw ArchiveFailure("ERR_ARCHIVE_OUTSIDE_CACHE", "${label}不在应用缓存目录内")
    if (!file.isFile) throw ArchiveFailure("ERR_ARCHIVE_SOURCE_MISSING", "找不到$label")
    return file
  }

  /** 导出目标可以尚未创建，但必须解析在缓存目录内部。 */
  fun resolveCacheTarget(uri: String, cacheDir: File): File {
    val file = resolveFileUri(uri)
    if (!isInside(file, cacheDir)) throw ArchiveFailure("ERR_ARCHIVE_OUTSIDE_CACHE", "导出文件必须位于应用缓存目录内")
    if (file.exists() && !file.isFile) throw ArchiveFailure("ERR_ARCHIVE_INVALID_TARGET", "导出文件路径无效")
    return file
  }

  /** 打包来源允许应用持有的持久原图（files）和本次缓存文件（cache）。 */
  fun resolveOwnedSource(uri: String, roots: List<File>, label: String): File {
    val file = resolveFileUri(uri)
    if (roots.none { isInside(file, it) }) throw ArchiveFailure("ERR_ARCHIVE_OUTSIDE_APP", "${label}不在应用私有目录内")
    if (!file.isFile) throw ArchiveFailure("ERR_ARCHIVE_SOURCE_MISSING", "找不到$label")
    return file
  }

  fun requireDisplayName(value: String): String {
    val invalid = value.isEmpty() ||
      value == "." || value == ".." ||
      value.toByteArray(Charsets.UTF_8).size > 200 ||
      value.any { it == '/' || it == '\\' || it < ' ' || it == '\u007f' }
    if (invalid) throw ArchiveFailure("ERR_ARCHIVE_INVALID_NAME", "文件名无效")
    return value
  }

  fun requireMimeType(value: String): String {
    if (!MIME_TYPE.matches(value)) throw ArchiveFailure("ERR_ARCHIVE_INVALID_MIME", "文件类型无效")
    return value
  }
}
