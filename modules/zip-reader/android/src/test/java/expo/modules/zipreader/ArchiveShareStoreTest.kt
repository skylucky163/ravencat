package expo.modules.zipreader

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class ArchiveShareStoreTest {
  @get:Rule val temp = TemporaryFolder()

  @Test fun stagesExactCopyInsideArchiveShareAndLeavesSourceUntouched() {
    val cache = temp.newFolder("cache")
    val source = File(cache, "task/猫猫合集.zip").apply {
      parentFile!!.mkdirs()
      writeBytes(byteArrayOf(1, 2, 3, 4))
    }
    val staged = ArchiveShareStore.stage(cache, source, "猫猫合集.zip")

    assertTrue(staged.isFile)
    assertEquals("猫猫合集.zip", staged.name)
    assertTrue(staged.canonicalPath.startsWith(File(cache, "archive-share").canonicalPath + File.separator))
    assertArrayEquals(byteArrayOf(1, 2, 3, 4), staged.readBytes())
    assertTrue(source.isFile)
  }

  @Test fun prunesOnlyExpiredArchiveShareEntries() {
    val cache = temp.newFolder("cache")
    val now = 10_000_000_000L
    val expiredAge = now - ArchiveShareStore.RETENTION_MS - 1000
    val oldDir = File(cache, "archive-share/old").apply { mkdirs() }
    val expired = File(oldDir, "old.zip").apply { writeBytes(byteArrayOf(1)) }
    assertTrue(expired.setLastModified(expiredAge))
    assertTrue(oldDir.setLastModified(expiredAge))

    val newDir = File(cache, "archive-share/new").apply { mkdirs() }
    val fresh = File(newDir, "new.zip").apply { writeBytes(byteArrayOf(2)) }
    assertTrue(fresh.setLastModified(now - 1000))
    assertTrue(newDir.setLastModified(now - 1000))

    val unrelated = File(cache, "other/keep.zip").apply {
      parentFile!!.mkdirs()
      writeBytes(byteArrayOf(3))
      setLastModified(expiredAge)
    }

    ArchiveShareStore.pruneExpired(cache, now)

    assertFalse(expired.exists())
    assertFalse(oldDir.exists())
    assertTrue(fresh.isFile)
    assertTrue(unrelated.isFile)
  }

  @Test fun pruningMissingDirectoryDoesNothing() {
    val cache = temp.newFolder("empty-cache")
    ArchiveShareStore.pruneExpired(cache, 12345L)
    assertTrue(cache.list().orEmpty().isEmpty())
  }

  @Test fun discardStagedOnlyRemovesOwnTaskDirectory() {
    val cache = temp.newFolder("cache")
    val source = File(cache, "task/a.zip").apply {
      parentFile!!.mkdirs()
      writeBytes(byteArrayOf(1))
    }
    val staged = ArchiveShareStore.stage(cache, source, "a.zip")
    val taskDir = staged.parentFile!!
    ArchiveShareStore.discardStaged(cache, staged)
    assertFalse(taskDir.exists())
    assertTrue(source.isFile)

    val foreign = File(cache, "other/file.zip").apply {
      parentFile!!.mkdirs()
      writeBytes(byteArrayOf(1))
    }
    ArchiveShareStore.discardStaged(cache, foreign)
    assertTrue(foreign.isFile)
  }
}
