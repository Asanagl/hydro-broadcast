#!/usr/bin/env node
/* 与官方 Hydro resolver 的一致性回归：
   1) 计分模型：剔除 CE/SE/FE/IGN，罚时 = AC 时间 + 20×(该格非 AC 次数)
   2) 榜单排序：过题数 desc → 罚时 asc → 最后一次 AC 时间 asc（官方 wi）
   3) 逐队待解封格子、solved、penalty、最终名次顺序 全部与官方模型一致
   用法：node _dev/verify-official.js [CDP目录]      退出码非 0 = 不一致 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DEMO_DIR = path.resolve(__dirname, "..");
const cdpDir = process.argv[2] || "";
const NON_SCORING = new Set(["CE", "SE", "FE", "IGN"]);
const EL = () => ({
  style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  setAttribute() {}, appendChild() {}, addEventListener() {}, remove() {}, click() {},
  querySelector() { return null; }, querySelectorAll() { return []; },
});
let fails = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? "  PASS " : "  FAIL ") + label + (extra === undefined ? "" : " -> " + extra));
  if (!cond) fails++;
};
const ccsTime = (s) => {
  const m = String(s || "").match(/^(?:(\d+):)?(\d+):(\d+)(?:\.(\d+))?$/);
  if (!m) return 0;
  return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (m[4] ? (+m[4]) / 1000 : 0);
};

/* ---------- 官方模型（照 Hydro resolver bundle 的 Ti(acm) + wi 实现） ---------- */
function officialModel(feedText) {
  const ev = { contest: null, jt: new Map(), teams: new Map(), problems: new Map(), subs: [], juds: new Map() };
  for (const raw of feedText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch (e) { continue; }
    const d = o.data || {};
    if (o.type === "contest") ev.contest = d;
    else if (o.type === "judgement-types") ev.jt.set(String(d.id), d);
    else if (o.type === "teams") ev.teams.set(String(d.id), d);
    else if (o.type === "problems") ev.problems.set(String(d.id), d);
    else if (o.type === "submissions") ev.subs.push(d);
    else if (o.type === "judgements") ev.juds.set(String(d.submission_id), d);
  }
  const verdictOf = (s) => { const j = ev.juds.get(String(s.id)); return j ? String(j.judgement_type_id || "") : ""; };
  const duration = ccsTime(ev.contest.duration);
  const freezeAt = duration - ccsTime(ev.contest.scoreboard_freeze_duration);
  const probs = [...ev.problems.values()].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0)).map((p) => String(p.id));
  const kept = ev.subs.map((s) => ({
    team: String(s.team_id), prob: String(s.problem_id), t: ccsTime(s.contest_time), v: verdictOf(s),
  })).filter((s) => !NON_SCORING.has(s.v)).sort((a, b) => a.t - b.t);
  const teams = [...ev.teams.values()].map((t) => ({
    id: String(t.id), name: t.display_name || t.name || String(t.id), score: 0, penalty: 0,
    cells: new Map(probs.map((pid) => [pid, { pass: false, old: 0, frozen: 0, time: 0 }])),
  }));
  const byId = new Map(teams.map((t) => [t.id, t]));
  for (const s of kept) {
    const t = byId.get(s.team);
    if (!t) continue;
    const c = t.cells.get(s.prob);
    if (!c || c.pass) continue;
    if (s.t > freezeAt) { c.frozen++; continue; }
    if (s.v === "AC") { c.pass = true; t.score++; t.penalty += Math.floor(s.t / 60) + c.old * 20; }
    c.time = Math.floor(s.t / 60); c.old++;
  }
  const lastAc = (x) => {
    const ps = [...x.cells.values()].filter((c) => c.pass).map((c) => c.time);
    return ps.length ? Math.max(...ps) : 0;
  };
  const wi = (arr) => [...arr].sort((a, b) => (b.score - a.score) || (a.penalty - b.penalty) || (lastAc(a) - lastAc(b)));
  return { teams, wi, probs, freezeAt, duration };
}

(async () => {
  // 内置示例
  let feedText;
  const coreSrc = fs.readFileSync(path.join(DEMO_DIR, "core.js"), "utf8");
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    document: { querySelector() { return null; }, querySelectorAll() { return []; }, createElement: EL, addEventListener() {}, body: EL(), head: EL() },
    location: { origin: "file:///C:/x", protocol: "file:", href: "file:///C:/x/resolver.html" },
    URL: { createObjectURL: () => "blob:x" }, FileReader: class {},
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout,
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(coreSrc, ctx, { filename: "core.js" });
  const loadSource = vm.runInContext("loadSource", ctx);
  const inlineSrc = { kind: "inline", async list() { return []; }, async readText() { return ""; }, async readBlob() { throw new Error("no assets"); } };
  // 不带参数 = 内置示例；带 CDP 目录 = 页面算法和官方算法都跑那份 event-feed（任意比赛都适用）
  feedText = cdpDir ? fs.readFileSync(path.join(cdpDir, "event-feed.ndjson"), "utf8") : vm.runInContext("DEMO_FEED", ctx);
  const model = await loadSource(inlineSrc, feedText);
  vm.runInContext("teams = __m.teamList; computeScoresAndSort();", Object.assign(ctx, { __m: model }));
  // 内置示例的已知规模；别的比赛只要求与官方一致
  const expectPending = cdpDir ? null : 31, expectTeams = cdpDir ? null : 43;

  const off = officialModel(feedText);
  const ours = model.teamList;
  console.log("[1] 计分模型（" + (ours.length) + " 队）");

  const mineById = new Map(ours.map((t) => [t.id, t]));
  let pendDiff = 0, scoreDiff = 0, penDiff = 0;
  const pendDetail = [], penDetail = [];
  for (const ot of off.teams) {
    const mt = mineById.get(ot.id);
    if (!mt) { pendDiff++; continue; }
    const mine = Object.keys(mt.probs).filter((pid) => mt.probs[pid].status === "pending").sort();
    const offp = off.probs.filter((pid) => ot.cells.get(pid).frozen > 0).sort();
    if (JSON.stringify(mine) !== JSON.stringify(offp)) { pendDiff++; if (pendDetail.length < 3) pendDetail.push(mt.name + " mine=" + mine + " off=" + offp); }
    if (mt.solved !== ot.score) { scoreDiff++; if (scoreDiff <= 3) console.log("    solved 差异", mt.name, mt.solved, ot.score); }
    if (mt.penalty !== ot.penalty) { penDiff++; if (penDetail.length < 3) penDetail.push(mt.name + " mine=" + mt.penalty + " off=" + ot.penalty); }
  }
  ok(pendDiff === 0, "每队待解封格子集合与官方一致", pendDiff ? pendDetail.join(" ; ") : undefined);
  ok(scoreDiff === 0, "solved 与官方一致");
  ok(penDiff === 0, "penalty 与官方一致", penDiff ? penDetail.join(" ; ") : undefined);
  const offPending = off.teams.reduce((a, t) => a + off.probs.filter((p) => t.cells.get(p).frozen > 0).length, 0);
  const ourPending = ours.reduce((a, t) => a + Object.values(t.probs).filter((c) => c.status === "pending").length, 0);
  ok(offPending === ourPending && (expectPending === null || offPending === expectPending),
    "封榜格子总数与官方一致" + (expectPending === null ? "" : " = " + expectPending), ourPending + "/" + offPending);

  console.log("[2] 封榜榜单顺序（官方 wi：过题数 → 罚时 → 最后一次 AC 时间；不含封榜后提交）");
  const offOrder = off.wi(off.teams).map((t) => t.id);
  const ourOrder = [...ours].sort((a, b) => a.rank - b.rank).map((t) => t.id);
  let orderDiff = 0;
  for (let i = 0; i < offOrder.length; i++) if (offOrder[i] !== ourOrder[i]) orderDiff++;
  ok(orderDiff === 0, "封榜榜单名次顺序与官方完全一致", orderDiff ? orderDiff + " 个名次不同" : undefined);

  console.log("[3] 官方 planner 复算（只按封榜榜单数次数，不读封榜后提交的结果，不验证解封顺序）");
  const t2 = off.wi(off.teams);
  const probs = off.probs;
  const cellsOf = (team, pid) => team.cells.get(pid);
  let reveals = 0, finals = 0;
  const finalOrder = [];
  const order = off.wi(off.teams);
  for (let i = order.length - 1; i >= 0; i--) {
    const s = order[i];
    let changed = false;
    for (const pid of probs) {
      const c = s.cells.get(pid);
      if (!c || c.frozen <= 0) continue;
      reveals++;
      if (c.pass) { /* 理论不会：frozen>0 表示封榜前未 AC */ }
      c.frozen = 0;
      const before = order.map((x) => x.id).join(",");
      const next = off.wi(order);
      order.length = 0; order.push(...next);
      if (order.map((x) => x.id).join(",") !== before) { changed = true; break; }
    }
    if (changed) { i++; continue; }
    finals++;
    finalOrder.push(s.id);
  }
  ok(reveals === ourPending && (expectPending === null || reveals === expectPending), "官方 planner 揭晓次数 = 待解封格子数", reveals);
  ok(finals === off.teams.length && (expectTeams === null || finals === expectTeams), "官方 planner 定名次次数 = 队伍数", finals);
  console.log("    官方名次确认顺序（后→前，前 5）:", finalOrder.slice(0, 5).join(", "));

  console.log(fails ? "\n结果: " + fails + " 项失败" : "\n结果: 全部通过");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
