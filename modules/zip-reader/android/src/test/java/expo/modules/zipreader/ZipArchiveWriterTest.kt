package expo.modules.zipreader

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.zip.ZipFile
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class ZipArchiveWriterTest {
  @get:Rule val temp = TemporaryFolder()

  @Test fun listsOrdinaryZipFilesWithoutExtractingDirectoriesAndRejectsUnsafeNames() {
    val archive = temp.newFile("pictures.zip")
    ZipOutputStream(archive.outputStream()).use { zip ->
      for (name in listOf("猫猫/", "猫猫/抱抱.png", "开心.gif")) {
        zip.putNextEntry(ZipEntry(name))
        zip.closeEntry()
      }
    }
    assertEquals(listOf("猫猫/抱抱.png", "开心.gif"), ZipEntryReader.listFiles(archive, 2))
    assertThrows(ArchiveFailure::class.java) { ZipEntryReader.listFiles(archive, 1) }
    ZipOutputStream(archive.outputStream()).use { it.putNextEntry(ZipEntry("../escape.png")) }
    assertThrows(ArchiveFailure::class.java) { ZipEntryReader.listFiles(archive, 2) }
  }

  @Test fun writesStandardArchiveReadableByExistingReaderWithUtf8ManifestAndExactBytes() {
    val gif = temp.newFile("001.gif").apply {
      writeBytes(byteArrayOf(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00, 0x7f, 0x80.toByte(), 0xff.toByte(), 0x0a, 0x0d))
    }
    val png = temp.newFile("002.png").apply { writeBytes(ByteArray(70_000) { (it * 31).toByte() }) }
    val manifest = """{"format":"ravencat-stickers","version":1,"name":"猫猫合集","stickers":[{"file":"images/001.gif","description":"撒娇求安慰"}]}"""
    val target = File(temp.newFolder("export"), "猫猫合集.zip")

    ZipArchiveWriter.write(
      target,
      "stickers.json",
      manifest,
      listOf(ArchiveFileSource("images/001.gif", gif), ArchiveFileSource("images/002.png", png)),
    )

    assertTrue(target.isFile)
    assertEquals(manifest, ZipEntryReader.readText(target, "stickers.json", 64 * 1024))
    val gifOut = File(temp.newFolder("gif-out"), "001.gif")
    assertEquals(gif.length().toInt(), ZipEntryReader.extract(target, "images/001.gif", gifOut, 1024 * 1024))
    assertArrayEquals(gif.readBytes(), gifOut.readBytes())
    val pngOut = File(temp.newFolder("png-out"), "002.png")
    assertEquals(png.length().toInt(), ZipEntryReader.extract(target, "images/002.png", pngOut, 1024 * 1024))
    assertArrayEquals(png.readBytes(), pngOut.readBytes())
    ZipFile(target).use { zip ->
      val names = zip.entries().asSequence().map { it.name }.toList()
      assertEquals(listOf("stickers.json", "images/001.gif", "images/002.png"), names)
    }
  }

  @Test fun rejectsUnsafeArchivePathsWithoutCreatingTarget() {
    val unsafe = listOf(
      "",
      "/abs.json",
      "../evil.json",
      "images/../evil.gif",
      "images//001.gif",
      "images\\001.gif",
      "images/",
      "images/./001.gif",
      "images/\u0000.gif",
      "C:/evil.gif",
      "a:b",
    )
    for (path in unsafe) {
      val target = File(temp.newFolder(), "out.zip")
      val failure = assertThrows(ArchiveFailure::class.java) {
        ZipArchiveWriter.write(target, path, "{}", emptyList())
      }
      assertEquals("ERR_ARCHIVE_INVALID_PATH", failure.code)
      assertFalse(target.exists())
    }
  }

  @Test fun rejectsDuplicatePathsAcrossManifestAndFiles() {
    val source = temp.newFile("a.bin").apply { writeBytes(byteArrayOf(1)) }
    val target = File(temp.newFolder(), "dup.zip")

    val manifestDuplicate = assertThrows(ArchiveFailure::class.java) {
      ZipArchiveWriter.write(target, "images/001.gif", "{}", listOf(ArchiveFileSource("images/001.gif", source)))
    }
    assertEquals("ERR_ARCHIVE_DUPLICATE_PATH", manifestDuplicate.code)

    val fileDuplicate = assertThrows(ArchiveFailure::class.java) {
      ZipArchiveWriter.write(
        target,
        "stickers.json",
        "{}",
        listOf(ArchiveFileSource("images/001.gif", source), ArchiveFileSource("images/001.gif", source)),
      )
    }
    assertEquals("ERR_ARCHIVE_DUPLICATE_PATH", fileDuplicate.code)
    assertFalse(target.exists())
  }

  @Test fun missingSourceFailsWithoutLeavingTargetOrPartialFile() {
    val parent = temp.newFolder("export")
    val target = File(parent, "missing.zip")
    val failure = assertThrows(ArchiveFailure::class.java) {
      ZipArchiveWriter.write(
        target,
        "stickers.json",
        "{}",
        listOf(ArchiveFileSource("images/404.gif", File(temp.root, "nope.gif"))),
      )
    }
    assertEquals("ERR_ARCHIVE_SOURCE_MISSING", failure.code)
    assertFalse(target.exists())
    assertTrue(parent.list().orEmpty().isEmpty())
  }

  @Test fun failedMoveCleansPartialFileAndKeepsExistingTarget() {
    val parent = temp.newFolder("export")
    val target = File(parent, "blocked.zip").apply { mkdirs() }
    val source = temp.newFile("a.bin").apply { writeBytes(byteArrayOf(1, 2, 3)) }

    assertThrows(ArchiveFailure::class.java) {
      ZipArchiveWriter.write(target, "stickers.json", "{}", listOf(ArchiveFileSource("images/001.gif", source)))
    }

    assertTrue(target.isDirectory)
    assertEquals(listOf("blocked.zip"), parent.list().orEmpty().toList())
  }
}
