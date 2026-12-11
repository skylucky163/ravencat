package com.skylucky.kimiphone.accessibility.contract;

import android.os.ParcelFileDescriptor;
import com.skylucky.kimiphone.accessibility.contract.IWindowFactCallback;
import com.skylucky.kimiphone.accessibility.contract.ISemanticSnapshotCallback;
import com.skylucky.kimiphone.accessibility.contract.IScreenshotCallback;
import com.skylucky.kimiphone.accessibility.contract.IXiaohongshuStepCallback;

/**
 * RavenCat 无障碍助手对外 Binder 契约（版本见 AssistantContract.VERSION）。
 *
 * 只有这份接口暴露给主应用；Android 节点句柄、通用坐标点击、任意全局动作和
 * 调用方指定的文件路径一律不进入契约。所有字段键名与取值约定见
 * AssistantBundles.kt，两端只通过该文件编解码，不各自约定隐式格式。
 */
interface IAccessibilityAssistant {
    /**
     * 版本与身份握手。返回助手包名、版本、契约版本与无障碍服务连接事实。
     * 调用方据此判断签名/版本是否匹配，不把 bind 成功当作能力可用。
     */
    Bundle handshake(int contractVersion, String clientPackageName);

    /**
     * 关联调用进程：token 死亡（主应用进程退出）时，助手取消该进程
     * 预约的小红书步骤并释放其订阅，不再派发后续动作。
     */
    void attachClientProcess(in IBinder processToken);

    /**
     * 当前窗口事实快照（含 revision）；无障碍服务未连接时 connected=false
     * 且 windowFact 为空。订阅/首帧与后续事件通过 revision 排序，不允许
     * 旧快照覆盖新事件。
     */
    Bundle getCurrentWindowFact();

    /**
     * 订阅窗口事实。订阅成功后助手先回调一次连接状态与当前快照，
     * 之后只在事实变化时推送。重复注册同一 callback 只保留一份。
     */
    void subscribeWindowFacts(IWindowFactCallback callback);
    void unsubscribeWindowFacts(IWindowFactCallback callback);

    /**
     * 读取已经过隐私校验窗口的冻结语义快照。助手在取根节点前复核窗口身份，
     * 并保留密码过滤、深度、节点数量与文本上限；结果一次性回调，错误也走回调。
     */
    void readSemanticSnapshot(in Bundle expectedWindow, ISemanticSnapshotCallback callback);

    /**
     * 截图并把 PNG 写入调用方持有的私有缓存文件描述符。
     * 助手在截图前后复核窗口身份与 revision，不通过时丢弃不写。
     * 图片数据不经过 Binder parcel。结果一次性回调，只含元数据。
     */
    void captureScreenshot(in Bundle request, in ParcelFileDescriptor output, IScreenshotCallback callback);

    /**
     * 预约一个小红书步骤执行名额；同一连接同一时刻只有一个。
     * 返回 reservationId 或错误。
     */
    Bundle beginXiaohongshuStep();
    void cancelXiaohongshuStep(String reservationId);

    /**
     * 执行一个小红书语义步骤；每次只执行当前步骤，编排与重试归主应用 AI。
     * 发布步骤一旦可能已派发而回执丢失，结果标记 publish_outcome_unknown，
     * 调用方禁止自动重放。
     */
    void executeXiaohongshuStep(String reservationId, String actor, in Bundle command, IXiaohongshuStepCallback callback);

    /** 切离助手时显式结束当前客户端的动作会话。 */
    void detachClientProcess(in IBinder processToken);
}
