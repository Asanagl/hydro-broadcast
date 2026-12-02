#!/usr/bin/env node
/* CDP 导入回归测试：在 Node 里跑 core.js 的真实加载链路（不依赖浏览器）
   用法：
     node _dev/verify-cdp.js                    # 只跑内置示例
     node _dev/verify-cdp.js <CDP目录>          # 再跑一遍"选择文件夹导入"链路（适合 Hydro 导出的完整 CDP，含图片）
   退出码非 0 表示断言失败。 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DEMO_DIR = path.resolve(__dirname, "..");
const cdpDir = process.argv[2] || "";

const el = () => ({
  style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  setAttribute() {}, appendChild() {}, addEventListener() {}, remove() {}, click() {},
  querySelector() { return null; }, querySelectorAll() { return []; },
});
const ctx = {
  console: { log() {}, warn() {}, error() {} },
  document: { querySelector() { return null; }, querySelectorAll() { return []; }, createElement: el, addEventListener() {}, body: el(), head: el() },
  location: { origin: "file:///C:/x", protocol: "file:", href: "file:///C:/x/resolver.html" },
  URL: { createObjectURL: (f) => "blob:" + ((f && f.__name) || "x") },
  FileReader: class {}, setTimeout, clearTimeout, setInterval, clearInterval,
  requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout,
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(DEMO_DIR, "core.js"), "utf8"), ctx, { filename: "core.js" });

let fails = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? "  PASS " : "  FAIL ") + label + (extra === undefined ? "" : " -> " + extra));
  if (!cond) fails++;
};
const kind = (v) => (v === null ? "null" : v.startsWith("blob:") ? "blob" : v.startsWith("https://") ? "https" : "other");
const tally = (arr) => arr.reduce((a, v) => { const k = kind(v); a[k] = (a[k] || 0) + 1; return a; }, {});
const pendingOf = (m) => m.teamList.reduce((a, t) => a + Object.values(t.probs).filter((c) => c.status === "pending").length, 0);

(async () => {
  const loadSource = vm.runInContext("loadSource", ctx);

  console.log("[1] 内置示例（DEMO_FEED）");
  const inlineSrc = {
    kind: "inline",
    async list() { return []; },
    async readText() { return ""; },
    async readBlob() { throw new Error("no assets"); },
  };
  const m0 = await loadSource(inlineSrc, vm.runInContext("DEMO_FEED", ctx));
  ok(m0.name === "星河杯程序设计邀请赛（示例）", "比赛名", m0.name);
  ok(m0.teamList.length === 43, "队伍数 = 43", m0.teamList.length);
  ok(pendingOf(m0) === 31, "待解封格子 = 31", pendingOf(m0));
  ok(m0.subs.length === 350, "计分提交数 = 350（358 条剔除 8 条 CE/IGN）", m0.subs.length);
  ok(!m0.subs.some((s) => ["CE", "SE", "FE", "IGN"].includes(s.verdict)), "不含 CE/SE/FE/IGN 提交");
  ok(m0.freezeAt === 7200 && m0.duration === 9000, "封榜 7200 / 总时长 9000", m0.freezeAt + "/" + m0.duration);
  ok(m0.problems === undefined, "problems 由页面 bootstrap 注入（不在 core 里）");

  if (cdpDir) {
    console.log("[2] 文件夹导入（FileMapSource → loadSource）: " + cdpDir);
    const files = [];
    (function walk(dir, rel) {
      for (const n of fs.readdirSync(dir)) {
        const full = path.join(dir, n);
        const r = rel ? rel + "/" + n : n;
        if (fs.statSync(full).isDirectory()) walk(full, r);
        else files.push({ name: n, webkitRelativePath: r, _full: full });
      }
    })(cdpDir, "");
    const wrapped = files.map((f) => ({
      name: f.name, webkitRelativePath: f.webkitRelativePath, __name: f.webkitRelativePath,
      text: () => Promise.resolve(fs.readFileSync(f._full, "utf8")),
      arrayBuffer: () => Promise.resolve(new Uint8Array(fs.readFileSync(f._full)).buffer),
    }));
    ctx.__files = wrapped;
    const src = vm.runInContext("FileMapSource(__files)", ctx);
    const root = await src.list("");
    ok(root.some((e) => e.kind === "file" && e.name.toLowerCase().endsWith(".ndjson")), "根目录有 event-feed.ndjson");
    const m = await loadSource(src, await src.readText("event-feed.ndjson"));
    ok(m.teamList.length > 0, "能读出队伍", m.teamList.length + " 队 / 待解封 " + pendingOf(m));
    const pt = tally(m.teamList.map((t) => t.photoUrl)), lt = tally(m.teamList.map((t) => t.logoUrl));
    ok(!pt.other && !pt.null, "所有队伍 photoUrl 可用（无 file:// 坏链）", JSON.stringify(pt));
    ok(!lt.other && !lt.null, "所有队伍 logoUrl 可用（无 file:// 坏链）", JSON.stringify(lt));
    ok(kind(m.contestLogoUrl) === "blob", "contest/logo.png 走本地二进制", String(m.contestLogoUrl));
  }

  console.log(fails ? "\n结果: " + fails + " 项失败" : "\n结果: 全部通过");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
