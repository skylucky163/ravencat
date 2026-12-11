package com.skylucky.kimiphone.accessibility.core.semantic

import com.skylucky.kimiphone.accessibility.core.service.AssistantIpcException
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowIdentity
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class DeviceSemanticWindowFenceTest {
  @Test
  fun `same window accepts semantic snapshot freeze`() {
    DeviceSemanticWindowFence.assertReadStart(
      identity("com.example.article", 17),
      window("com.example.article", 17),
    )
  }

  @Test
  fun `changed window before freeze rejects semantic read`() {
    val error = assertThrows(AssistantIpcException::class.java) {
      DeviceSemanticWindowFence.assertReadStart(
        identity("com.example.article", 17),
        window("com.example.bank", 23),
      )
    }

    assertEquals("window_changed", error.code)
  }

  @Test
  fun `missing window before freeze rejects semantic read`() {
    val error = assertThrows(AssistantIpcException::class.java) {
      DeviceSemanticWindowFence.assertReadStart(identity("com.example.article", 17), null)
    }

    assertEquals("window_unavailable", error.code)
  }

  private fun identity(packageName: String, windowId: Int) = DeviceWindowIdentity(
    packageName = packageName,
    windowId = windowId,
  )

  private fun window(
    packageName: String,
    windowId: Int,
  ) = DeviceWindowState(
    packageName = packageName,
    windowId = windowId,
    title = null,
    detectionReliable = true,
    checkedAtEpochMs = 1L,
    source = "accessibility",
  )
}
