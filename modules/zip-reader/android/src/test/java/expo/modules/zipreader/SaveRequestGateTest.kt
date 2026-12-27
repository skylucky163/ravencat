package expo.modules.zipreader

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SaveRequestGateTest {
  @Test fun rejectsSecondConcurrentSaveUntilFirstReleased() {
    val gate = SaveRequestGate()
    gate.claim("first")

    val failure = try {
      gate.claim("second")
      null
    } catch (error: ArchiveFailure) {
      error
    }
    assertEquals("ERR_ARCHIVE_SAVE_BUSY", failure?.code)

    gate.release("first")
    assertEquals("second", gate.claim("second").requestId)
  }

  @Test fun onlyMatchingRequestIdCompletesPendingSave() = runBlocking {
    val gate = SaveRequestGate()
    val pending = gate.claim("current")

    assertFalse(gate.complete(SaveContractResult("previous", "content://doc/old")))
    assertTrue(gate.complete(SaveContractResult("current", "content://doc/new")))
    assertEquals("content://doc/new", pending.await().uri)
    assertFalse(gate.complete(SaveContractResult("current", "content://doc/duplicate")))
  }

  @Test fun lateResultFromPreviousRequestCannotCompleteNextSave() = runBlocking {
    val gate = SaveRequestGate()
    val first = gate.claim("first")
    assertTrue(gate.complete(SaveContractResult("first", "content://doc/1")))
    assertEquals("content://doc/1", first.await().uri)
    gate.release("first")

    val second = gate.claim("second")
    assertFalse(gate.complete(SaveContractResult("first", null)))
    assertTrue(gate.complete(SaveContractResult("second", "content://doc/2")))
    assertEquals("content://doc/2", second.await().uri)
  }

  @Test fun interruptFailsPendingSaveAndAllowsNextClaim() = runBlocking {
    val gate = SaveRequestGate()
    val pending = gate.claim("current")
    gate.interrupt("保存操作已中断")

    val error = runCatching { pending.await() }.exceptionOrNull()
    assertTrue(error is ArchiveFailure)
    assertEquals("ERR_ARCHIVE_INTERRUPTED", (error as ArchiveFailure).code)
    assertEquals("current", gate.claim("current").requestId)
  }
}
