# AI 通话当前架构

Calls 是独立的实时交互域，拥有通话状态、转写、媒体事件和原生执行期，不是聊天页的资源 hook。入口见 [Calls README](../../src/features/calls/README.md)，原生生命周期与设备验收见[原生通话契约](native-call-implementation-checklist.md)。

## 1. 所有权

| 所有者 | 职责 |
| --- | --- |
| Calls domain / Repository | 会话、事件、状态转换、并发与持久真值 |
| Calls application/runtime | 拨号/来电/接听/拒接/挂断、回复回合与媒体编排 |
| Speech | STT/TTS 提供方、文本与模型契约 |
| Chat | 可见通话记录、统一上下文投影与摘要提交 |
| Host | 跨 Feature 模型/Prompt/通知装配、bootstrap 与 Headless |
| Android CallExecutionService | 本次通话的执行、CameraX、唯一窗口和系统媒体生命周期 |
| Core-Telecom | 实际音频 endpoint 与系统通话控制 |
| Presentation | 当前状态、歌词、按钮与导航意图，不拥有执行和媒体 |

SQL 留在 Calls infrastructure，经 databaseCoordinator 执行。UI 与工具不直接写 Repository 或弹页面；业务 command 提交后，Host/App 适配导航和原生动作。只支持 Android 13+。

## 2. 产品入口与呼叫

用户从 Chat 工具面板发起呼叫。预检检查模型、当前所需语音/系统能力和并发条件；通过后去电决策使用角色当前人设及聊天上下文，决定接听/拒绝，接听结果带入开场话语。拒绝理由作为普通 AI 消息，通话状态作为独立记录。

去电决策使用 `[[接听]]`、`[[拒绝接听]]` 控制标记，不使用 JSON。标记可出现在口语任意位置，模型边界识别一种动作并抽离全部标记，正文沿原有字幕/TTS 或拒接消息链路交付。仅标记也能执行动作，没有正文就不生成空内容；缺少或冲突标记时不推断接听意图，向用户报告未接通，具体原因进入诊断。业务提交、字幕与 TTS 信任已解析的决策契约。

已有通话时再次点击拨号入口只返回占线结果，不挂断或替换当前通话。用户挂断由通话页或持续通知的明确挂断操作发起。

AI 通过 `requestVideoCall` 请求来电。Calls 在创建会话前读取 Android 锁屏及设备交互状态，锁屏、熄屏或休眠时把原因直接返回给本轮工具，跳过通话事实、铃振和通知。已发出的邀请由用户接听、拒绝或按响铃窗口结算未接。

每 AI 的来电铃声与拨出等待音由 Calls 独立管理，入口在对话设置；原生播放生命周期见 [Calls README](../../src/features/calls/README.md)。aiTool 来源拒接/未接后的即时 AI 跟进和定时自动截帧不属于当前已实现契约。用户结束已接通通话的既有跟进仍严格解析 JSON，send_message/stay_silent；非法输出不交付，失败不反转挂断或阻塞清理。

## 3. 持久事实与 Chat 上下文

`call_sessions` 与 `call_events` 保存原始通话事实，Chat messages 只保存可见状态记录与应交付的 AI 消息。`call_history` 与 `call_history_entries` 保存独立的历史展示及分段录音引用：用户语音按识别时间切段，文字输入不生成录音，AI 按原有 TTS 句子分别归档。长期音频由 MediaAsset 管理并参与备份与引用回收；采集 PCM 和合成临时文件仍按媒体生命周期清理。历史展示删除不改写 AI 上下文事实及已有摘要。

已接通电话终态只保留一条最终通话时长记录；未接、拒接或失败各自显示对应结果，不额外生成时长气泡。用户/AI 转写、工具、快照/OCR 和播放事件不伪装成普通可见聊天正文。

通话实时回复与去电决策共用 Chat 的全部已有摘要和完整未总结原文，当前通话状态放在历史之后。Host 通过 Calls 只读端口把事实放入同一 SQLite 快照，时间线与摘要共享 canonical 顺序，不复制 call_events。用户转写和 AI 完整回复参与计数，系统事件与 TTS 分句不重复计数。

通话中达到摘要门槛等待挂断，短通话继续累计；一次领取的全部原文在一次调用中整理、成功后原子交接。摘要只追加及用户维护规则见 [Memory V3 §18～22](../memory-simplification-v3-implementation-spec.md#18-聊天摘要的产品契约)。未接/拒接不生成交谈摘要。

## 4. 领域与并发

CallSession 保存角色/会话 identity、方向、状态、媒体模式、来源、请求/接通/终态时间与原因；CallEvent 保存转写、系统/工具/媒体事实。CallAttachment 仍是临时快照事实，独立的历史录音引用放在 call_history_entries。截图保存由每 AI 的 call_history_preferences 控制，默认关闭；开启后的长期图片引用放在 call_history_images，详情可单独删除，不保存整段视频。

同一时间只允许一通有效通话，新请求通过持久 owner 的 claim/事务裁决 busy；UI 禁用不是唯一性保证。被拉黑或无资格角色由业务层拒绝，不在原生层复制授权状态机。

## 5. 状态机与回复回合

### 5.1 去电

```text
预检 → dialing → connecting → active → ending → ended
                     └→ rejected / failed
```

### 5.2 来电

```text
requested → ringing → connecting → active → ending → ended
               └→ rejected / missed / failed
```

### 5.3 工具与输入

来电工具的调用资格和单次运行限制由 Calls/Host 的现有 contract 裁决。通话中的 `lookAtUser` 只接受 active call、已开启相机和当前快照能力；它不授予新的相机权限或自行开启摄像头。

### 5.4 终态与恢复

Repository 是终态真值；原生宿主存活时页面重建不得把通话当作孤儿。重复挂断已终态电话仍释放残留资源并完成 Headless 等待，首次原因、时间和一次性跟进不改写。

AI 或用户同意接听只通过 CAS 领取 `connecting`；系统音频建立成功后，再通过 CAS 提交 `active` 与 `acceptedAt`，发布接通标记并开始字幕/TTS。连接期间挂断后的迟到音频回执不能复活通话。音频建立失败保留 `runtimeError` 与具体阶段，聊天显示「通话未接通」，不把等待时间写成通话时长，也不记录成用户或 AI 主动挂断。

### 5.5 回合相位与打断规则

每通电话的回复相位由 Calls runtime 持有：`idle`、`generating`、`using_tool`、`speaking`。Presentation 消费相位，不用局部“发送中”布尔反推。工具与 TTS 重叠时优先显示工具执行；工具结束后，有排队语音则显示说话，否则显示思考，整个回合结束回到 idle。

- ASR 稳态文本与文字提交走同一用户输入入口。
- idle：开启新回合。
- generating / using_tool：取消在途回合，runId fence 与 AbortController 阻止后续执行与晚到回复提交；已提交用户事件及工具业务事实保留。
- speaking：先通过 TTS version、合成取消、停播与 ttsInterrupted 事实打断，再开启新回合。
- 一个回合包括模型回复和全部句子播放；正常结束不早于最后一句，打断是正常退出路径。
- 打断后整队未播放句子作废，不续播；文字不需要语音回声确认。

## 6. 模型、语音与字幕

ProcessCallAIReply 使用当前角色主模型与 resolved Chat Pack，通过 Host 复用唯一 AgentRunLoop、工具包与 MCP 装配。Host 根据持久授权、主理身份及通话场景提供同一份 Prompt 工具说明与 task allowlist；通话不暴露再次来电、普通消息发送及依赖 Chat 媒体 intent 的工具。预算为 10 个工具回合、每回合最多 3 次、总计 30 次，工具错误作为 observation 继续交给模型。

每次模型回合的正文流式分句进入 TTS，回合结束补齐未流出的尾部并结束当前语音段；思考和工具 observation 不朗读。全部回合正文仍由 Calls 一次提交 aiSpeechText，逐句正式播放事件即时驱动歌词流。Calls 继续拥有通话取消、语音队列与事实提交，Runtime 不提交消息或控制 Android 生命周期。

每轮固定角色 TTS 模型及 Speech 厂商文本契约。合成输入保留当前模型支持的表达/停顿标记，事件和字幕使用无标记转写；跨 delta 标记不被分句切断，播放队列不再次解析句子。模型配置变化只影响下一轮。

麦克风关闭会停止采集与 ASR。系统声学回声消除可用时，TTS 期间保持输入，连续人声只作为声学候选，STT 产生非空文字才打断；仅有 VAD 事件或空识别结果不得停播。不可用时采用当前半双工保护，不把回声当新输入。文字与语音共享回合 owner，文本输入不创建第二套回复链。

## 7. 原生执行与媒体

```text
Calls commit → CallExecutionService → 应用共享执行宿主的 call 请求
→ ensureHostDatabaseReady → 唯一 CallMediaRuntime
→ 终态 → ASR/相机/TTS/窗口/通知释放 → 执行请求完成
```

Calls 执行独立于 Overlay FGS 和 Companion 服务。CameraX 与窗口由 service 持有，React 卸载或切后台只改变展示。Core-Telecom 拥有音频路由。响铃、正在接通和通话共用 RN `/calls/:callId`，持久状态由 Calls 输出。来电在前台交给 Host 直接导航，在后台发布来电横幅，并在已有悬浮窗授权时尝试自动打开同一页面。通知拒接经共享执行宿主收口。

系统小窗使用唯一窗口，交互、主线程销毁和设备验收见原生契约。通话期间共享可见性抑制隐藏普通悬浮球，终态恢复，不关闭独立产品功能。

## 8. 快照、背景与权限

本轮 `lookAtUser` 才截取相机图片，按当前角色视觉模型选择走原图或识别转述；没有独立 Vision 模型类别或通话 OCR 配置。工具直接消费本次快照，将文字与 modelImages 交给统一 Agent history；同批 tool 结果完整配对后再追加附图，不创建用户消息。读取为模型输入后立即清理视觉临时文件，失败/取消同样清理，OCR 事实保留。开启历史截图保存时，拍照 owner 在采集源退场前创建独立长期副本，不延长视觉临时快照的生命周期。通话终态及冷启动继续清理临时残留；临时快照从默认备份排除，长期副本沿 MediaAsset 参与备份。窗口/页面不能成为截帧 provider 的第二个 owner。

Calls 背景是 SQLite 持有的稳定 MediaAsset 选择，角色绑定、旧全局迁移和 revision/CAS 由 Calls 管理。AI 头像供小窗与通知共享，不与全屏背景混用。模型选择见[辅助模型契约](../architecture/auxiliary-model-selection.md)，文件边界见[媒体契约](../ravencat-media-asset-refactor-plan.md)。

系统通知、录音、相机、悬浮窗口与前台媒体服务按实际能力准入。权限中心引导用户设置来电铃振、后台横幅和厂商后台弹出权限。用户接听前的全屏展示权限与接通后的媒体服务分别管理。

## 9. 验证范围

`verify:calls` 和相关 SQLite/Prompt/Speech 行为验证保护并发、终态、回合 fence、字幕、媒体释放和上下文。独立 Kotlin 编译/单元验证保护原生接口；真实后台/锁屏、endpoint、CameraX、OEM 通知/触摸与恢复需按[设备清单](native-call-implementation-checklist.md)单独验收。不要把历史 Phase 完成或局部测试通过写成所有设备行为已关闭。
