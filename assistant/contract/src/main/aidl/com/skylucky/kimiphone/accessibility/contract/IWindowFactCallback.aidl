package com.skylucky.kimiphone.accessibility.contract;

/** 窗口事实与无障碍服务连接事实推送；事实负载格式见 AssistantBundles。 */
interface IWindowFactCallback {
    /** 系统无障碍服务连接/断开事实；连接变化后先重发当前快照，再恢复事件流。 */
    void onConnectionState(boolean connected, long changedAtEpochMs);

    /** 一条窗口事实；携带单调递增 revision，接收方丢弃不晚于已见 revision 的旧事实。 */
    void onWindowFact(in Bundle windowFact);
}
