# 无障碍助手（独立 APK）与双 Provider

RavenCat 的无障碍能力（窗口事实、语义读屏、截屏、小红书步骤）有两种来源，
同一时刻只使用用户选中的一个：

| Provider | 组件 | 说明 |
| --- | --- | --- |
| 内置（默认） | `expo.modules.deviceobserver.DeviceObserverAccessibilityService` | 主应用自带服务。完全没装助手时，直接授权 RavenCat 即可使用全部能力。 |
| 无障碍助手 | 独立 APK `com.skylucky.kimiphone.accessibility`（debug 为 `.dev`） | 作为 Gitee 发行附件独立发布，用户显式安装、授权并切换后生效。 |

内置服务的包名、组件名与系统注册保持不变，已授权用户升级后不受影响。

## 共享实现

两条路径复用同一套实现，位于仓库根 `assistant/`：

- `assistant/contract`：AIDL 契约与负载编解码（`AssistantBundles`）的唯一入口。
  契约版本 `AssistantContract.VERSION`，两端版本不一致时只读状态可用、能力调用拒绝。
- `assistant/core`：窗口事实 tracker、前台窗口解析、语义读取、截屏（含窗口
  fence 前后复核）、小红书步骤的全部实现，以及抽象基类
  `RavenCatAccessibilityCoreService`。内置服务与助手服务都是它的薄子类。
- `assistant/app`：独立助手 APK 的薄壳，只持有 manifest、签名配置与
  `AssistantBinderService`（signature 权限 + UID 包名校验）。

主应用生成的 `android/` 由 config 插件 `plugins/withAccessibilityAssistant.js`
注入这三个 gradle 模块（projectDir 指向 `assistant/`），干净克隆 prebuild 后即可复现。

## Provider 路由与切换

`AccessibilityProviderRouter`（modules/device-observer）是路由与切换的唯一 owner，
选择持久化在 SharedPreferences `device_accessibility_provider`，默认内置。

切换语义：

1. 暂停窗口事实分发并向软锁等消费者报告断连；
2. 取消在途观察请求、结束旧来源的动作预约。助手切换时解除绑定并丢弃迟到回执，
   已派发的发布步骤若丢失回执，返回 `publish_outcome_unknown`；
3. 持久化新选择并启用对应事实源。切回内置时现场读取窗口，切到助手时等待新服务首帧。

进程重启时先恢复保存的来源，再开放事实流。助手进程内的 IPC 窗口事实序号跨无障碍服务实例累增，
同一 IPC 连接中撤权后重新授权时，客户端可以接受重建实例的首帧。

内置服务的事实经 core 进程内事件源桥接进主应用事件源（LOCAL）；
助手事实经 IPC 订阅进入（REMOTE）。软锁等消费者只订阅主应用事件源，
不感知 Provider。

所选服务断开时，状态如实显示（授权与连接是两个独立事实），由用户决定是否切换。

## 安装链路

助手 APK 只作为 Gitee 发行附件发布；主应用只携带配套版本、下载地址与
SHA-256（`AccessibilityAssistantInstaller.kt` 的 `AccessibilityAssistantRelease`）。

「小程序 → 权限与后台运行 → 无障碍服务 · 设备观察」中，第一行选择使用的来源，
「直接授权 RavenCat」单独打开系统设置。助手一行按安装和授权状态提供下载、去授权或卸载，
卸载由系统确认。安装、授权及卸载完成后，回到页面重新读取系统状态，来源仍由用户选择。

点助手行的下载图标后：

1. 下载（显示进度，事件 `onAssistantDownloadProgress`）；
2. 校验 SHA-256、包名、版本、与主应用签名一致，任一不符即删除并拒绝；
3. 经 FileProvider 打开系统安装确认页（不静默安装）；
4. 回到 RavenCat 时重新读取安装事实，再显示「去授权」。

如果系统要求允许安装来源，先进入 RavenCat 的安装来源设置。授权返回或取消安装后，
可以点「继续安装」复用已校验的 APK。

协议兼容的已安装助手直接使用，不重复下载。安装链路只访问 Gitee，
不访问 GitHub。

### 发布新版本助手

1. 在 `assistant/app` 构建 release APK（签名与主应用相同）；
2. 作为附件上传到 Gitee 仓库 `ravencat` 的 Release（tag 形如 `assistant-v1.0.0`）；
3. 更新 `AccessibilityAssistantRelease` 的 `VERSION`、`DOWNLOAD_URL`、`SHA256`；
   `SHA256` 为空时下载入口如实报「尚未发布」，绝不跳过校验放行。

## 验收要点

- 完全没装助手：直接授权 RavenCat 内置服务，截图/语义/小红书/软锁全部正常；
- 安装并授权助手后由用户显式切换；切换中旧请求结束、旧窗口状态清除；
- GitHub 不可达的网络环境下，下载、校验、安装、授权全链路正常。
