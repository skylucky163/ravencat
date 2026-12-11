package com.skylucky.kimiphone.accessibility.contract;

/** 语义快照一次性结果；成功与错误都在同一个 Bundle 中区分，见 AssistantBundles。 */
interface ISemanticSnapshotCallback {
    void onSemanticSnapshotResult(in Bundle result);
}
