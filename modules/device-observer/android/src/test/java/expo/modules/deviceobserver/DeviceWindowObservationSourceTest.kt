package expo.modules.deviceobserver

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceWindowObservationSourceTest {
  private val subscriptions = mutableListOf<DeviceWindowObservationSubscription>()

  @After
  fun cancelSubscriptions() {
    subscriptions.forEach(DeviceWindowObservationSubscription::cancel)
    subscriptions.clear()
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.LOCAL, null)
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.REMOTE, null)
    DeviceWindowObservationSource.setActiveOrigin(DeviceWindowFactOrigin.LOCAL)
  }

  @Test
  fun `subscriber A and B both receive window event`() {
    val receivedByA = mutableListOf<DeviceWindowState>()
    val receivedByB = mutableListOf<DeviceWindowState>()
    subscribeWindow(receivedByA::add)
    subscribeWindow(receivedByB::add)

    val state = windowState("com.example.target")
    publishLocalWindow(state)

    assertEquals(listOf(state), receivedByA)
    assertEquals(listOf(state), receivedByB)
  }

  @Test
  fun `after A cancels B still receives`() {
    val receivedByA = mutableListOf<DeviceWindowState>()
    val receivedByB = mutableListOf<DeviceWindowState>()
    val subscriptionA = subscribeWindow(receivedByA::add)
    subscribeWindow(receivedByB::add)

    subscriptionA.cancel()
    publishLocalWindow(windowState("com.example.target"))

    assertTrue(receivedByA.isEmpty())
    assertEquals(1, receivedByB.size)
  }

  @Test
  fun `cancelled subscriber receives no further events`() {
    val received = mutableListOf<DeviceWindowState>()
    val subscription = subscribeWindow(received::add)

    val first = windowState("com.example.first")
    publishLocalWindow(first)
    subscription.cancel()
    publishLocalWindow(windowState("com.example.second"))

    assertEquals(listOf(first), received)
  }

  @Test
  fun `repeated subscribe does not overwrite earlier listener`() {
    // 旧单槽 setter 会覆盖第一个 listener；多订阅者语义下两者都必须保留。
    val receivedByFirst = mutableListOf<DeviceWindowState>()
    val receivedBySecond = mutableListOf<DeviceWindowState>()
    subscribeWindow(receivedByFirst::add)
    subscribeWindow(receivedBySecond::add)

    val state = windowState("com.example.target")
    publishLocalWindow(state)

    assertEquals(listOf(state), receivedByFirst)
    assertEquals(listOf(state), receivedBySecond)
  }

  @Test
  fun `connection disconnect notifies all active subscribers`() {
    val receivedByA = mutableListOf<DeviceObserverConnectionState>()
    val receivedByB = mutableListOf<DeviceObserverConnectionState>()
    subscribeConnection(receivedByA::add)
    subscribeConnection(receivedByB::add)

    val disconnect = DeviceObserverConnectionState(connected = false, changedAtEpochMs = 42L)
    DeviceWindowObservationSource.publishConnectionState(DeviceWindowFactOrigin.LOCAL, disconnect)

    assertEquals(listOf(disconnect), receivedByA)
    assertEquals(listOf(disconnect), receivedByB)
  }

  @Test
  fun `cancelled connection subscriber stops receiving`() {
    val received = mutableListOf<DeviceObserverConnectionState>()
    val subscription = subscribeConnection(received::add)

    subscription.cancel()
    DeviceWindowObservationSource.publishConnectionState(
      DeviceWindowFactOrigin.LOCAL,
      DeviceObserverConnectionState(connected = true, changedAtEpochMs = 42L),
    )

    assertTrue(received.isEmpty())
  }

  @Test
  fun `expo bridge style subscriber coexists with native subscriber`() {
    // DeviceObserverModule.OnCreate 现在只是普通订阅者之一：
    // bridge 风格订阅（转发 toMap）与另一个 native 订阅者并存，互不覆盖。
    val bridgePayloads = mutableListOf<Map<String, Any?>>()
    val runtimeStates = mutableListOf<DeviceWindowState>()

    subscribeWindow { state -> bridgePayloads.add(state.toMap()) }
    subscribeWindow(runtimeStates::add)

    val state = windowState("com.example.target")
    publishLocalWindow(state)

    assertEquals(1, bridgePayloads.size)
    assertEquals(state.packageName, bridgePayloads.single()["packageName"])
    assertEquals(listOf(state), runtimeStates)
  }

  @Test
  fun `cancel is idempotent`() {
    val received = mutableListOf<DeviceWindowState>()
    val subscription = subscribeWindow(received::add)

    subscription.cancel()
    subscription.cancel()
    publishLocalWindow(windowState("com.example.target"))

    assertTrue(received.isEmpty())
  }

  @Test
  fun `currentWindowState returns unknown without provider`() {
    val state = DeviceWindowObservationSource.currentWindowState()

    assertNull(state.packageName)
    assertNull(state.windowId)
    assertEquals("unknown", state.source)
  }

  @Test
  fun `currentWindowState reads active origin provider snapshot`() {
    val local = windowState("com.example.local")
    val remote = windowState("com.example.remote")
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.LOCAL) { local }
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.REMOTE) { remote }

    assertEquals(local, DeviceWindowObservationSource.currentWindowState())

    DeviceWindowObservationSource.setActiveOrigin(DeviceWindowFactOrigin.REMOTE)
    assertEquals(remote, DeviceWindowObservationSource.currentWindowState())
  }

  @Test
  fun `while switching neither source is visible and switching back restores the local snapshot`() {
    val local = windowState("com.example.local")
    val remote = windowState("com.example.remote")
    val windows = mutableListOf<DeviceWindowState>()
    val connections = mutableListOf<Boolean>()
    subscribeWindow(windows::add)
    subscribeConnection { connections.add(it.connected) }
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.LOCAL) { local }
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.REMOTE) { remote }
    DeviceWindowObservationSource.setActiveOrigin(DeviceWindowFactOrigin.REMOTE)

    DeviceWindowObservationSource.suspendOrigin()
    DeviceWindowObservationSource.publishWindowState(DeviceWindowFactOrigin.REMOTE, remote)
    DeviceWindowObservationSource.publishWindowState(DeviceWindowFactOrigin.LOCAL, local)
    assertEquals("unknown", DeviceWindowObservationSource.currentWindowState().source)
    assertTrue(windows.isEmpty())
    assertEquals(listOf(false), connections)

    DeviceWindowObservationSource.setActiveOrigin(DeviceWindowFactOrigin.LOCAL)
    assertEquals(local, DeviceWindowObservationSource.currentWindowState())
  }

  @Test
  fun `provider unregistration falls back to unknown`() {
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.LOCAL) {
      windowState("com.example.target")
    }

    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.LOCAL, null)

    assertEquals("unknown", DeviceWindowObservationSource.currentWindowState().source)
  }

  @Test
  fun `provider returning null snapshot falls back to unknown`() {
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.LOCAL) { null }

    assertEquals("unknown", DeviceWindowObservationSource.currentWindowState().source)
  }

  @Test
  fun `non-selected origin window events are dropped`() {
    // Provider 切换后，旧服务迟到的发布不得覆盖新服务的事实。
    val received = mutableListOf<DeviceWindowState>()
    subscribeWindow(received::add)

    DeviceWindowObservationSource.publishWindowState(
      DeviceWindowFactOrigin.REMOTE,
      windowState("com.example.remote"),
    )
    assertTrue(received.isEmpty())

    DeviceWindowObservationSource.setActiveOrigin(DeviceWindowFactOrigin.REMOTE)
    val remote = windowState("com.example.remote")
    DeviceWindowObservationSource.publishWindowState(DeviceWindowFactOrigin.REMOTE, remote)
    DeviceWindowObservationSource.publishWindowState(
      DeviceWindowFactOrigin.LOCAL,
      windowState("com.example.local"),
    )

    assertEquals(listOf(remote), received)
  }

  @Test
  fun `non-selected origin connection events are dropped`() {
    val received = mutableListOf<DeviceObserverConnectionState>()
    subscribeConnection(received::add)

    DeviceWindowObservationSource.publishConnectionState(
      DeviceWindowFactOrigin.REMOTE,
      DeviceObserverConnectionState(connected = true, changedAtEpochMs = 1L),
    )
    assertTrue(received.isEmpty())

    DeviceWindowObservationSource.setActiveOrigin(DeviceWindowFactOrigin.REMOTE)
    val connected = DeviceObserverConnectionState(connected = true, changedAtEpochMs = 2L)
    DeviceWindowObservationSource.publishConnectionState(DeviceWindowFactOrigin.REMOTE, connected)

    assertEquals(listOf(connected), received)
  }

  @Test
  fun `window subscriber A throwing does not interrupt B`() {
    val receivedByB = mutableListOf<DeviceWindowState>()
    subscribeWindow { throw IllegalStateException("listener A crashed") }
    subscribeWindow(receivedByB::add)

    val state = windowState("com.example.target")
    publishLocalWindow(state)

    assertEquals(listOf(state), receivedByB)
  }

  @Test
  fun `connection subscriber A throwing does not interrupt B`() {
    val receivedByB = mutableListOf<DeviceObserverConnectionState>()
    subscribeConnection { throw IllegalStateException("listener A crashed") }
    subscribeConnection(receivedByB::add)

    val disconnect = DeviceObserverConnectionState(connected = false, changedAtEpochMs = 42L)
    DeviceWindowObservationSource.publishConnectionState(DeviceWindowFactOrigin.LOCAL, disconnect)

    assertEquals(listOf(disconnect), receivedByB)
  }

  private fun publishLocalWindow(state: DeviceWindowState) {
    DeviceWindowObservationSource.publishWindowState(DeviceWindowFactOrigin.LOCAL, state)
  }

  private fun subscribeWindow(listener: (DeviceWindowState) -> Unit): DeviceWindowObservationSubscription {
    val subscription = DeviceWindowObservationSource.subscribeWindow(listener)
    subscriptions.add(subscription)
    return subscription
  }

  private fun subscribeConnection(
    listener: (DeviceObserverConnectionState) -> Unit,
  ): DeviceWindowObservationSubscription {
    val subscription = DeviceWindowObservationSource.subscribeConnection(listener)
    subscriptions.add(subscription)
    return subscription
  }

  private fun windowState(packageName: String): DeviceWindowState {
    return DeviceWindowState(
      packageName = packageName,
      windowId = 7,
      title = null,
      detectionReliable = true,
      checkedAtEpochMs = 1L,
      source = "accessibility",
    )
  }
}
