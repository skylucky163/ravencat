package com.skylucky.kimiphone.accessibility.contract;

/** 截图一次性结果：成功时只含元数据（图片已写入调用方文件），失败时含错误码。 */
interface IScreenshotCallback {
    void onScreenshotResult(in Bundle result);
}
