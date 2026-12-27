package expo.modules.zipreader

import android.app.Activity
import android.content.Intent
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], manifest = Config.NONE)
class ArchiveContractTest {
  @Test fun createDocumentContractBuildsSaveAsIntentAndParsesResult() {
    val context = RuntimeEnvironment.getApplication()
    val contract = CreateDocumentContract()
    val input = SaveContractInput("req-1", "application/zip", "猫猫合集.zip")

    val intent = contract.createIntent(context, input)
    assertEquals(Intent.ACTION_CREATE_DOCUMENT, intent.action)
    assertEquals("application/zip", intent.type)
    assertEquals("猫猫合集.zip", intent.getStringExtra(Intent.EXTRA_TITLE))
    assertTrue(intent.hasCategory(Intent.CATEGORY_OPENABLE))

    val ok = contract.parseResult(input, Activity.RESULT_OK, Intent().setData(Uri.parse("content://downloads/document/7")))
    assertEquals("req-1", ok.requestId)
    assertEquals("content://downloads/document/7", ok.uri)
    assertNull(contract.parseResult(input, Activity.RESULT_CANCELED, null).uri)
    assertNull(contract.parseResult(input, Activity.RESULT_OK, null).uri)
  }

  @Test fun shareChooserCarriesReadOnlyContentGrantForTargets() {
    val context = RuntimeEnvironment.getApplication()
    val uri = Uri.parse("content://com.skylucky.kimiphone.archivetransfer/archive_share/task/demo.zip")

    val chooser = ShareIntentFactory.chooser(context, uri, "application/zip", "demo.zip")
    assertEquals(Intent.ACTION_CHOOSER, chooser.action)
    assertTrue(chooser.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
    @Suppress("DEPRECATION")
    val send = chooser.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
    assertNotNull(send)
    assertNotNull(send!!)
    assertEquals(Intent.ACTION_SEND, send!!.action)
    assertEquals("application/zip", send.type)
    @Suppress("DEPRECATION")
    assertEquals(uri, send.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
    assertEquals(uri, send.clipData!!.getItemAt(0).uri)
    assertTrue(send.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
  }

  @Test fun fileBoundaryAcceptsOnlyOwnedAppFilesAndCacheTargets() {
    val cache = File("/cache")
    val files = File("/files")

    assertEquals(
      File("/cache/task/new.zip").canonicalPath,
      ArchivePaths.resolveCacheTarget("file:///cache/task/new.zip", cache).path,
    )
    assertTrue(ArchivePaths.isInside(File("/cache/task/a.zip"), cache))
    assertTrue(ArchivePaths.isInside(File("/files/persistent-media/images/001.gif"), files))
    assertTrue(!ArchivePaths.isInside(File("/cache2/a.zip"), cache))
    assertTrue(!ArchivePaths.isInside(cache, cache))

    assertFailure("ERR_ARCHIVE_INVALID_URI") { ArchivePaths.resolveCacheTarget("file://host/cache/a.zip", cache) }
    assertFailure("ERR_ARCHIVE_INVALID_URI") { ArchivePaths.resolveCacheTarget("content://cache/a.zip", cache) }
    assertFailure("ERR_ARCHIVE_OUTSIDE_CACHE") { ArchivePaths.resolveCacheTarget("file:///files/secret.txt", cache) }
    assertFailure("ERR_ARCHIVE_OUTSIDE_CACHE") {
      ArchivePaths.resolveCacheFile("file:///files/persistent-media/001.gif", cache, "待保存文件")
    }
    assertFailure("ERR_ARCHIVE_SOURCE_MISSING") {
      ArchivePaths.resolveCacheFile("file:///cache/task/missing.zip", cache, "待保存文件")
    }
    assertFailure("ERR_ARCHIVE_INVALID_URI") {
      ArchivePaths.resolveOwnedSource("content://media/external/images/1", listOf(cache, files), "图片文件")
    }
    assertFailure("ERR_ARCHIVE_OUTSIDE_APP") {
      ArchivePaths.resolveOwnedSource("file:///sdcard/Download/a.gif", listOf(cache, files), "图片文件")
    }
  }

  @Test fun displayNameAndMimeTypeRejectUnsafeValues() {
    assertEquals("猫猫合集.zip", ArchivePaths.requireDisplayName("猫猫合集.zip"))
    for (bad in listOf("", ".", "..", "a/b.zip", "a\\b.zip", "a\nb", "a".repeat(201), "猫".repeat(67))) {
      assertFailure("ERR_ARCHIVE_INVALID_NAME") { ArchivePaths.requireDisplayName(bad) }
    }
    assertEquals("application/zip", ArchivePaths.requireMimeType("application/zip"))
    assertEquals("application/json", ArchivePaths.requireMimeType("application/json"))
    for (bad in listOf("", "zip", "application/", "/zip", "application/zip; charset=utf-8", "application/zip extra")) {
      assertFailure("ERR_ARCHIVE_INVALID_MIME") { ArchivePaths.requireMimeType(bad) }
    }
  }

  private fun assertFailure(expectedCode: String, block: () -> Unit) {
    val failure = try {
      block()
      null
    } catch (error: ArchiveFailure) {
      error
    }
    assertNotNull("expected ArchiveFailure $expectedCode", failure)
    assertEquals(expectedCode, failure!!.code)
  }
}
