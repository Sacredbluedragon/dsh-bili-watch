export function deliverListJson(out, payload, ports) {
    const body = JSON.stringify(payload, null, 2) + '\n';
    if (!out) {
        ports.stdout(body);
        return payload.ok ? 0 : 1;
    }
    if (!payload.ok) {
        // A refused fetch is not a successful empty export. Only a new diagnostic may be created.
        try {
            ports.diagnose(out, body);
        }
        catch (error) {
            ports.error('✗ 失败诊断未写入，已保留原件：' + (error instanceof Error ? error.message : String(error)));
            ports.stdout(body);
            return 1;
        }
        ports.error('✗ 失败诊断已写入 ' + out + '（非成功导出；本次未取得有效弹幕数据，请稍后重试或确认视频是否允许读取弹幕）');
        return 1;
    }
    // A true publication failure propagates to the CLI failure envelope. No IPC before commit.
    ports.publish(out, body);
    ports.written(out);
    ports.error('✓ 已写入 ' + out + '（' + payload.count + ' 条）');
    return 0;
}
