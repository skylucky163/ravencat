/** Screen Observation 为其他模块提供截图生命周期与已装配的 AI 工具。 */

export { ReadScreenAccessibilityTool } from './aiTools/ReadScreenAccessibilityTool';
export { ReadScreenOcrTool } from './aiTools/ReadScreenOcrTool';

export {
  captureScreenForCurrentWindow,
  releaseCapturedScreen,
  type CapturedScreen,
} from './application/ScreenCapture';
export { ScreenCaptureError } from './application/ScreenCapturePolicy';
