package expo.modules.zipreader

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

internal data class ArchiveFileSource(val path: String, val source: File)

/** 流式写标准 UTF-8 ZIP：先写同目录临时文件再替换目标，失败只留原目标，不留半成品。 */
internal object ZipArchiveWriter {
  private const val BUFFER_SIZE = 64 * 1024
  private const val MAX_PATH_LENGTH = 512

  fun write(target: File, manifestPath: String, manifestText: String, files: List<ArchiveFileSource>) {
    validateEntryPath(manifestPath)
    val seen = HashSet<String>(files.size + 1)
    seen.add(manifestPath)
    for (entry in files) {
      validateEntryPath(entry.path)
      if (!seen.add(entry.path)) {
        throw ArchiveFailure("ERR_ARCHIVE_DUPLICATE_PATH", "压缩包内存在重复路径：${describe(entry.path)}")
      }
      if (!entry.source.isFile) {
        throw ArchiveFailure("ERR_ARCHIVE_SOURCE_MISSING", "缺少要打包的图片：${describe(entry.path)}")
      }
    }

    val parent = target.parentFile ?: throw ArchiveFailure("ERR_ARCHIVE_INVALID_TARGET", "导出文件路径无效")
    if (!parent.isDirectory && !parent.mkdirs()) {
      throw ArchiveFailure("ERR_ARCHIVE_INVALID_TARGET", "无法创建导出目录")
    }
    val temp = File(parent, ".${target.name}.partial-${UUID.randomUUID()}")
    try {
      ZipOutputStream(BufferedOutputStream(FileOutputStream(temp)), Charsets.UTF_8).use { zip ->
        zip.putNextEntry(ZipEntry(manifestPath))
        zip.write(manifestText.toByteArray(Charsets.UTF_8))
        zip.closeEntry()
        for (entry in files) {
          zip.putNextEntry(ZipEntry(entry.path))
          entry.source.inputStream().use { input ->
            val buffer = ByteArray(BUFFER_SIZE)
            while (true) {
              val count = input.read(buffer)
              if (count < 0) break
              zip.write(buffer, 0, count)
            }
          }
          zip.closeEntry()
        }
      }
      moveIntoPlace(temp, target)
    } catch (error: ArchiveFailure) {
      temp.delete()
      throw error
    } catch (error: Exception) {
      temp.delete()
      throw ArchiveFailure("ERR_ARCHIVE_WRITE_FAILED", "写入压缩包失败", error)
    }
  }

  private fun moveIntoPlace(temp: File, target: File) {
    try {
      Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
    } catch (_: AtomicMoveNotSupportedException) {
      Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
    }
  }

  fun validateEntryPath(path: String) {
    val invalid = path.isEmpty() || path.length > MAX_PATH_LENGTH ||
      path.startsWith("/") || path.endsWith("/") || path.contains('\\') || path.contains(':') ||
      path.split('/').any { it.isEmpty() || it == "." || it == ".." } ||
      path.any { it < ' ' || it == '\u007f' }
    if (invalid) throw ArchiveFailure("ERR_ARCHIVE_INVALID_PATH", "压缩包条目路径不安全：${describe(path)}")
  }

  private fun describe(path: String): String = path.replace(Regex("[\\p{Cntrl}]"), "?").take(120)
}
