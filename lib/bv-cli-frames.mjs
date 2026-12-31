export async function runFrameCommand(bv, opts, io) {
    const report = opts.report || io.log;
    if (opts.outDir) {
        io.guardOut(opts.outDir);
    } // W-32：先过 --out 黑名单，再下载/抽帧
    const sceneTag = opts.scene ? '（场景吸附）' : '';
    const progress = opts.report || io.progress || io.log;
    progress(`抽帧 ${bv}${(opts.p ?? 1) > 1 ? ` P${opts.p}` : ''}${sceneTag}`);
    const r = await io.grab(bv, opts);
    if (!r.mp4 && r.batchManifest && !opts.selectedView)
        r.mp4 = await io.retain(bv, r, opts.outDir);
    report(`目录: ${r.dir}`);
    if (r.cached)
        report(`  复用上次抽好的 ${r.frames ?? ''} 帧（要重抽加 --fresh；清全部加 clean）`);
    if (opts.scene && r.sceneTh)
        report(`  场景吸附 · 阈值 ${r.sceneTh} · ${r.frames} 个变化点`);
    if (r.mp4)
        report(`视频: ${r.mp4}`);
    const fileNames = r.files;
    if (opts.at)
        r.pick().forEach(({ cell, file: f, sec }) => {
            if (sec !== null)
                report(`  ${io.fmtIndex(1, cell, sec, sec)}  ${f}`);
        });
    report(`帧: ${fileNames.length} 张 → ${fileNames.join(', ')}`);
    // C220：只挂结果，不打输出 —— json 出口从 opts.result 取，散文一行不动。
    // C232：只加 cost 一个键 + 一行散文；既有键与既有散文一字不动。
    const frameCost = io.costOf({ t0: opts.costT0, frames: fileNames.length, cached: !!r.cached });
    // grabFrames 返回对应所选视图的已核成员摘要。另存 / 带字节的实际消费各自核取到的字节。
    const fileHashes = r.fileHashes;
    if (!Array.isArray(fileHashes) || fileHashes.length !== fileNames.length)
        throw new Error('无法核对这批帧的内容，请重新抽帧后再选择另存');
    opts.result = { v: r.view, dir: r.dir, mp4: r.mp4, frames: fileNames.length, cached: !!r.cached, files: fileNames, fileHashes, cost: frameCost };
    report(io.costProse(frameCost));
    if (opts.ocr)
        await io.attachOcr(bv, r, opts, fileHashes);
}
