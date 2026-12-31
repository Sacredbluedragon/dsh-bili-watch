export function hostPlatform() {
    return process.platform;
}
/** 调用点里已有同名局部变量时，用 hostPlatform() === 'win32'，别让 import 被遮蔽。 */
export function isWin() {
    return hostPlatform() === 'win32';
}
export function isMac() {
    return hostPlatform() === 'darwin';
}
/**
 * 本插件提供的 CUDA 安装途径（往 ASR venv 装 pip 版 nvidia-* 运行库）在哪些平台可用。
 * macOS 整体不适用（含 Apple Silicon 与宿主架构转译场景）：这是产品支持范围，不推断硬件，
 * 也不看 nvidia-smi / Python 探测结果。Windows/Linux 保留显式安装能力。
 * 只在平台事实这一处回答；后端、安装器、面板行状态都从这里取同一判断。
 */
export function cudaRuntimeSupported() {
    return !isMac();
}
