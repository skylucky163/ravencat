# RavenCat AI 日程

AI 日程是每位 AI 定时自主行动的统一入口。启停、上下文、Chat 记录与 Android 执行约束见[主动伴随架构](./proactive-companion.md)。

## 1. 产品行为

AI 可以根据近期交流自主安排未来醒来，也可以响应用户的提醒要求。到点后系统追加自动唤醒输入，进入该日程所属 AI 的正常单聊执行；AI 基于最新上下文决定行动，可以不发消息。

日程可以是一次性安排，也支持按天、周、月固定重复。每期由应用内日程触发 AI 执行，关联的系统日历事件独立提醒用户。

AI 日程关闭时暂停并保留普通计划。普通日程的创建、修改和新领取被拒绝，仍可查询和取消。开启只恢复未来日程，错过的显示未执行。已领取的回合由原宿主收口。未回复跟进拥有自己的开关，AI 日程和思念引擎任一开启即可继续。

从「日程与主动联系」点 AI 日程的说明，进入全部 AI 的日程总览。以计划日期分组，未来日程由近到远，日程记录由新到旧，逐条显示所属 AI 和执行状态。个人主页的日程安排仍打开该 AI 的日历，「跳转日期」也能从未来安排定位某天。用户能直接修正未到期普通日程的标题、内容、日期、时间及重复规则，沿用 `updateAIScheduleWithProjection` 同步应用内安排和关联的系统日历，不调用模型。保存时在事务内核对 `expectedUpdatedAt`，防止旧草稿覆盖 AI 后来的修改。只改文字保留原提醒时间和重复规则。修改重复预览作用于下一期和后续系列，历史保持不变。未回复跟进可停止，不开放正文编辑。

## 2. 持久事实

`AISchedule` 使用稳定的 `scheduleId`，ownerAIId 保存创建并执行日程的 AI 身份。时间使用 ISO 字符串。字段：

| 字段 | 含义 |
|---|---|
| remindAt | 原定唤醒时间 |
| summary / details | 简短摘要／留给未来执行的背景 |
| sourceConversationId / sourceMessageIds / sourceExcerpt | 可选的真实会话来源快照 |
| status | scheduled / claimed / consumed / cancelled |
| claimedByRunId / claimedAt | 领取执行机会的 run 与时间 |
| consumedAt / completionDisposition | 执行机会的收口事实 |
| cancelledAt / cancelledReason | 取消事实；所属 AI 离开有效身份池时记录 owner_revoked |
| createdAt / updatedAt | 创建时间与当前版本 |

状态只允许：

```text
scheduled → claimed → consumed
scheduled → cancelled
```

scheduled 到点后不能更新或取消；历史不可改回未来。consumed 表示机会不能重复领取，不保证模型有响应或工具成功。真实响应与行动证据由 Chat 记录提供。

用户／AI 的取消限制不影响系统终结：超过 15 分钟未开始、归并到最新日程、交给当前聊天，分别保存 cancelledReason 为 expired、merged_schedule、merged_chat。旧回调不能恢复这些安排。失败与跳过结果进入下次正常聊天的动态环境，按已提交回合确认单次告知；结果记录没有唤醒或重新执行能力。

## 3. 创建、查询与修改

每位 AI 均可按自己的授权使用以下日程工具。

- `create_ai_schedule`：创建未来日程，可附真实消息来源和 `recurrence` 重复规则。默认同步系统日历，仅在应用内提醒时传 `system_calendar=false`。
- `list_ai_schedules`：时间范围、可选状态和稳定分页；返回轻量列表。
- `get_ai_schedule`：按 ID 返回完整详情。
- `update_ai_schedule`：修改同一未来普通日程的时间、正文、重复规则或系统日历关联，保留日程 ID 与来源；不支持改期未回复续轮。
- `cancel_ai_schedule`：取消未来日程，保留历史事实。取消重复系列的下一期会停止后续重复。
- `remove_ai_schedule_calendar_events`：关闭所选期次、系列或当前 owner AI 全部日程的系统日历关联，并尝试移除对应系统事件。应用内日程保留。
- `stop_follow_up`：在日程、思念或续轮自主回合中，直接结束本次未回复跟进（或声明本轮结束后不再续轮），不改变用户续轮设置与其他未来日程。

调整既有安排使用 `update_ai_schedule`。重复系列由日程在领取、过期或归并本期时推进下一期。日历权限、重复规则与未回复续轮见[主动伴随架构](./proactive-companion.md#3-日程与工具)。

内容边界：summary 1～160 字、details 1～4000 字、sourceExcerpt 最长 2000 字、sourceMessageIds 最多 12 条。模型不能自造来源原文；Chat 的来源解析端口验证会话归属、消息身份和顺序并生成快照，Repository 信任这份 contract。

日程 owner 来自当前工具执行任务的 assistantId。Repository 在创建、修改和领取事务中核对对应日程类型的启用资格，并验证 owner 仍在有效身份池。主理身份只影响主理专属工具。外部 SQLite 数据在 mapping 时按 domain 状态约束解析。

## 4. 执行与幂等

```text
日程 commit
→ AIScheduleProjectionOwner
→ keyed Alarm + OneTimeWork（同一个 scheduleId）
→ native gate（开关／remindAt／projectionToken 匹配后消费镜像）
→ bounded Companion execution host
→ RunHeadlessAISchedule
→ 有效 owner + scheduled → claimed CAS
→ RunHostAutonomousAgent
→ 正常单聊 Agent Runtime / 持久展示 / T3 提交 / 工具与消息交付
→ consumed + native completion
```

deliveryEventId 是 `scheduleId@projectionToken`；eventId 仍是原始 scheduleId。旧版本 completion 不影响更新后的投递。

Alarm 只投递同一 keyed Worker。两个系统调度来源共用一个 gate，只有唯一 winner 能进入宿主。后台调度可能延迟；不保证准秒唤醒，也不借延迟创造补偿任务。

启动／回前台先终结超过 15 分钟仍未领取的任务，再重建 future 投影。仍在有效期内的既有投递按最新计划归并、聊天优先裁决；不排队补跑过期、失败或已归并的任务。

## 5. 中断与主动生活

`AIScheduleRecovery` 将 claim 与当前进程活动 run 绑定，冷启动／前台只结算旧 claim，跳过当前活动句柄。正常 consume 与结算使用同一 run fence，先提交的终态不能被迟到路径覆盖。

进程死亡或执行中断后不重新调用模型、工具或消息提交；Chat 的共享回合与展示 owner 封闭终态、保留已交付增量。正文生成时直接显示为普通气泡，思考及工具过程进入行动步骤，不额外生成开始、响应或结束消息。只有模型实际返回内容或工具请求才显示 AI 已响应，consumed 不能充当响应证据。隐藏触发来源提供历史定位锚点，响应、终态及后续模型上下文沿共享事实读取。

主动生活只读取日程与 Chat 证据，提供 future / running / history。未来计划在暂停时仍可查看；过期未 claim 显示未执行，执行失误与因故障中断分别呈现。聊天定位仅用 runId，不向日程复制 session 事实。

## 6. 升级与验证

当前升级入口校验 108 公开版库的结构，再按需补齐 AI 日程字段。若公开版基线检查发现旧 Self Wake 表，会在写入前拒绝升级。旧开发版的迁移 114 已退出当前升级链。系统日历字段升级后，既有日程默认仅在应用内生效。重复与续轮字段升级后，既有计划保持一次性，续轮默认关闭。数据库升级到 197 时，旧思念档位迁入自由自然积满时间并保留个人偏好与历史，续轮增加连续沉默上限（默认 3）和持久计数；升级到 201 时移除已退役的 `next_follow_up_minutes` 列。202 根据已保存的回合关系还原思念续轮来源，保留已有日程时间。

原生升级仍会清理一次旧 Self Wake 的 Alarm、Work 和偏好镜像。旧 Chat 记录沿用历史触发类型与工具显示名。

行为验证覆盖事务开关、状态机、受支持旧库升级与失败回滚、固定重复、暂停恢复、重复投递、取消和正常单聊复用。原生单测覆盖投递门与 Alarm 标识。Doze、OEM 回收、进程被杀及通知需在设备上验证。
