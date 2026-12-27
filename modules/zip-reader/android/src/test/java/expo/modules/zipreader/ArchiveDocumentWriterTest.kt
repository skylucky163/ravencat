package expo.modules.zipreader

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.pm.ProviderInfo
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowContentResolver
import java.io.File
import java.io.FileNotFoundException

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], manifest = Config.NONE)
class ArchiveDocumentWriterTest {
  private lateinit var context: Context
  private lateinit var provider: ArchiveDocumentTestProvider

  @Before fun prepare() {
    context = RuntimeEnvironment.getApplication()
    provider = ArchiveDocumentTestProvider()
    provider.attachInfo(context, ProviderInfo().apply { authority = "archivetest.docs" })
    ShadowContentResolver.registerProviderInternal("archivetest.docs", provider)
  }

  @Test fun copiesExactBytesAndKeepsDocumentOnSuccess() {
    provider.destination = File(context.cacheDir, "saved.zip")
    val source = File(context.cacheDir, "source.zip").apply { writeBytes(byteArrayOf(1, 2, 3, 4, 5)) }

    ArchiveDocumentWriter.copy(context.contentResolver, Uri.parse("content://archivetest.docs/document/1"), source)

    assertTrue(provider.destination.isFile)
    assertArrayEquals(source.readBytes(), provider.destination.readBytes())
    assertEquals(0, provider.deleted)
  }

  @Test fun writeFailureDeletesCreatedDocumentAndReportsFailure() {
    provider.failOpen = true
    val source = File(context.cacheDir, "source.zip").apply { writeBytes(byteArrayOf(1)) }

    val error = try {
      ArchiveDocumentWriter.copy(context.contentResolver, Uri.parse("content://archivetest.docs/document/1"), source)
      null
    } catch (failure: ArchiveFailure) {
      failure
    }

    assertNotNull(error)
    assertEquals("ERR_ARCHIVE_SAVE_FAILED", error!!.code)
    assertEquals(1, provider.deleted)
  }
}

class ArchiveDocumentTestProvider : ContentProvider() {
  lateinit var destination: File
  var failOpen = false
  var deleted = 0

  override fun onCreate() = true
  override fun getType(uri: Uri): String? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun query(
    uri: Uri,
    projection: Array<out String>?,
    selection: String?,
    selectionArgs: Array<out String>?,
    sortOrder: String?,
  ): Cursor? = null
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int {
    deleted++
    return 1
  }

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    if (failOpen) throw FileNotFoundException("open failed")
    return ParcelFileDescriptor.open(
      destination,
      ParcelFileDescriptor.MODE_READ_WRITE or ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE,
    )
  }
}
