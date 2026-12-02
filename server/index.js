#!/usr/bin/env node
/* ============================================================================
   Hydro 大屏 / 滚榜 服务（零依赖，单进程）
   页面：/screen（赛时大屏） /resolver（滚榜） /console（控制台）
   API ：/api/config /api/snapshot /api/machines /api/records /api/resolver /api/resolver/import /api/resolver/photo
   WS  ：/ws   （推送快照，页面只负责渲染）
   用法：node server/index.js       默认 http://127.0.0.1:8770
   ========================================================================== */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(ROOT, "web");
const DATA_DIR = path.join(ROOT, "data");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");
const HOST = process.env.HOST || "0.0.0.0";

/* ── 配置 ─────────────────────────────────────────────────────────────── */
const DEFAULT_CONFIG = {
    baseUrl: "",                // Hydro OJ 地址（在控制台「设置」里填）
    domain: "",
    contestId: "",
    username: "",
    password: "",
    adminPassword: "admin",
    pollInterval: 2000,
    port: 8770,                 // 监听端口（改完重启生效；也可用环境变量 PORT 覆盖）
    publicUrl: "",              // 公网/域名地址（可选，仅用于控制台展示分享）
    secret: "",                 // 控制台登录令牌派生用（首次自动生成）
    awards: { gold: 2, silver: 3, bronze: 4 },   // 金/银/铜 数量（裁判长在控制台填）
};
function loadConfig() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        return Object.assign({}, DEFAULT_CONFIG, JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")));
    } catch (e) { return Object.assign({}, DEFAULT_CONFIG); }
}
function saveConfig(cfg) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
}
let config = loadConfig();
if (!config.secret) { config.secret = require("crypto").randomBytes(16).toString("hex"); saveConfig(config); }
const PORT = Number(process.env.PORT || config.port || 8770);
function adminToken() { return require("crypto").createHmac("sha256", config.secret).update("admin:" + config.adminPassword).digest("hex"); }

/* ── Hydro 客户端（自带 cookie） ───────────────────────────────────────── */
function parseJar(cookie) {
    const jar = new Map();
    String(cookie || "").split(";").forEach(function (s) {
        s = s.trim(); if (!s) return;
        const i = s.indexOf("=");
        if (i > 0) jar.set(s.slice(0, i).trim(), s.slice(i + 1));
    });
    return jar;
}
/* Node fetch 的网络错误只有 "fetch failed"，真正原因在 cause.code 里 */
function netErrorText(e, timeoutMs) {
    if (e && (e.name === "TimeoutError" || e.name === "AbortError")) return "请求超时（" + Math.round((timeoutMs || 15000) / 1000) + " 秒）";
    const c = (e && e.cause) || {};
    const code = String(c.code || "");
    const map = {
        ENOTFOUND: "域名解析失败，检查 OJ 地址是否写对",
        EAI_AGAIN: "域名解析失败（DNS 暂时不可用）",
        ECONNREFUSED: "连接被拒绝，检查地址和端口",
        ECONNRESET: "连接被重置，网络不稳定或被代理中断",
        ETIMEDOUT: "连接超时",
        UND_ERR_CONNECT_TIMEOUT: "连接超时",
    };
    if (map[code]) return map[code] + "（" + code + "）";
    if (/CERT|SSL|TLS/i.test(code)) return "HTTPS 证书错误（" + code + "）";
    return String(c.message || (e && e.message) || e);
}
/* Hydro 返回 {error:{name,message}} 时转成能看懂的中文 */
function hydroErrorText(err) {
    const name = String((err && err.name) || "");
    const msg = String((err && err.message) || "");
    const map = {
        UserNotFoundError: "MOD 账号不存在",
        LoginError: "MOD 密码错误",
        ValidationError: "账号或密码格式不对",
        BlacklistedError: "账号或本机 IP 被 OJ 封禁",
        ContestNotEndedError: "比赛还没结束，滚榜数据要等比赛结束后才能拉取",
        ContestNotFoundError: "比赛不存在：检查比赛 ID，以及 OJ 地址里的域（比赛不在默认域时要写成 .../d/域ID）",
        PermissionError: "没有权限查看（账号权限不足或比赛未公开榜单）",
        PrivilegeError: "没有权限查看（账号权限不足）",
        BadRequestError: "服务器拒绝：" + msg,
    };
    return (map[name] || ("Hydro 报错：" + msg)) + (name ? "（" + name + "）" : "");
}
/* 边读边计数，超过上限立刻中止（不先把整个响应读进内存再判断） */
async function readBodyLimited(res, maxBytes, label) {
    const tooBig = function () { const e = new Error(label + " 超过 " + Math.round(maxBytes / 1048576) + "MB，拒绝处理"); e.limit = true; return e; };
    if (Number(res.headers.get("content-length") || 0) > maxBytes) { try { await res.body.cancel(); } catch (e) { /* 已关闭 */ } throw tooBig(); }
    if (!res.body) return Buffer.alloc(0);
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const r = await reader.read();
        if (r.done) break;
        total += r.value.length;
        if (total > maxBytes) { try { await reader.cancel(); } catch (e) { /* 已关闭 */ } throw tooBig(); }
        chunks.push(Buffer.from(r.value));
    }
    return Buffer.concat(chunks, total);
}
class HydroClient {
    /* epoch：会话代数。登录成功 / 重置会话时 +1，之前发出的请求回来后不再回写 cookie，
       避免登录期间的匿名轮询把刚拿到的 MOD sid 覆盖成游客 sid */
    /* resetGen：只在换连接配置（resetSession）时 +1，用来丢弃重置前发出、重置后才返回的登录结果 */
    constructor() { this.cookie = ""; this.cfg = null; this.epoch = 0; this.resetGen = 0; }
    resetSession() { this.epoch++; this.resetGen++; this.cookie = ""; }
    headers(extra, cookie) {
        const h = Object.assign({ "User-Agent": "hydro-broadcast/1.0" }, extra || {});
        if (cookie) h.Cookie = cookie;
        return h;
    }
    static mergeCookies(base, res) {
        const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        const jar = parseJar(base);
        for (const line of sc) {
            const first = String(line).split(";")[0];
            const i = first.indexOf("=");
            if (i > 0) jar.set(first.slice(0, i).trim(), first.slice(i + 1));
        }
        return Array.from(jar).map(function (kv) { return kv[0] + "=" + kv[1]; }).join("; ");
    }
    siteUrl(p) {
        const c = this.cfg || config;   // 有 cfg 就完全按它来（空域 = 默认域，不回退到全局配置）
        return String(c.baseUrl || "").replace(/\/+$/, "") + p;
    }
    cleanUrl(p) {
        const domain = String((this.cfg || config).domain || "").trim();
        if (!domain || /^system$/i.test(domain)) return this.siteUrl(p);
        return this.siteUrl("/d/" + encodeURIComponent(domain) + p);
    }
    /* opts.site：路径相对站点根（不加 /d/<域>）；opts.binary：返回 Buffer（opts.maxBytes 限制大小）；
       opts.label：报错时代替 URL 显示；opts.isolated：用独立 cookie（从空开始），结果放在 r.cookie，不碰 this.cookie */
    async req(p, opts) {
        opts = opts || {};
        const url = opts.site ? this.siteUrl(p) : this.cleanUrl(p);
        const ep = this.epoch;
        const sendCookie = opts.isolated ? "" : this.cookie;
        const init = { method: opts.method || "GET", redirect: "manual", headers: this.headers(opts.body
            ? { "Content-Type": "application/x-www-form-urlencoded", Accept: opts.accept || "application/json" }
            : { Accept: opts.accept || "application/json" }, sendCookie) };
        if (opts.body) init.body = opts.body;
        const timeout = opts.timeout || 15000;
        init.signal = AbortSignal.timeout(timeout);   // 防止一次挂死的请求让轮询永远卡在 pollBusy
        const shown = opts.label || url.split("?")[0];
        let res;
        try { res = await fetch(url, init); }
        catch (e) { throw new Error("连不上 OJ（" + shown + "）：" + netErrorText(e, timeout)); }
        const out = { status: res.status, headers: res.headers };
        if (opts.isolated) out.cookie = HydroClient.mergeCookies("", res);
        else if (ep === this.epoch) this.cookie = HydroClient.mergeCookies(this.cookie, res);
        try {
            if (opts.binary) out.buf = await readBodyLimited(res, opts.maxBytes || 64 * 1024 * 1024, shown);
            else out.text = await res.text();
        } catch (e) { throw e.limit ? e : new Error("连不上 OJ（" + shown + "）：" + netErrorText(e, timeout)); }
        return out;
    }
    async login(username, password) {
        const body = new URLSearchParams({
            uname: username, password: password, rememberme: "on", redirect: "",
            tfa: "", authnChallenge: "", login_submit: "1",
        }).toString();
        // 用独立 cookie 登录，成功后一次性换上，不会被同时进行的匿名轮询干扰
        const gen0 = this.resetGen;
        const r = await this.req("/login", { method: "POST", body: body, accept: "text/html", isolated: true });
        // 登录途中换了站点 / 账号：这个会话属于旧配置，不能装上（否则会把旧站点的 cookie 发给新站点）
        if (gen0 !== this.resetGen) return { ok: false, stale: true, status: r.status, message: "登录期间连接配置被修改，已丢弃本次结果" };
        const text = String(r.text || "");
        const hasSid = /(?:^|;\s*)sid=/.test(r.cookie);
        // 失败页里有 Hydro 的错误类型（类型: LoginError 等）就算失败：失败时 Hydro 也会发游客 sid，不能只看有没有 sid
        const errType = /类型:\s*([A-Za-z]+Error)|Type:\s*([A-Za-z]+Error)|"name":"([A-Za-z]+Error)"/.exec(text);
        const bad = !!errType || /"url":"\/login|验证失败|密码错误|不存在|InvalidToken/.test(text);
        const ok = hasSid && !bad && (r.status === 302 || r.status === 200 || r.status === 303);
        this.epoch++;
        this.cookie = ok ? r.cookie : "";
        if (ok) return { ok: true, status: r.status };
        // 失败页是整页 HTML，只取出 Hydro 的错误名翻译成中文，别把 HTML 丢给用户
        const m = errType;
        const reason = m ? hydroErrorText({ name: m[1] || m[2] || m[3] }) : ("HTTP " + r.status + (hasSid ? "" : "，没有拿到登录会话"));
        return { ok: false, status: r.status, message: reason };
    }
    async scoreboard(tid) {
        const r = await this.req("/contest/" + encodeURIComponent(tid) + "/scoreboard");
        const t = String(r.text || "").trim();
        if (!t.startsWith("{")) throw new Error("scoreboard 返回非 JSON（" + String(r.text).slice(0, 80) + "）");
        const j = JSON.parse(t);
        if (j.url) throw new Error("需要登录：" + j.url);
        if (j.error) throw new Error(hydroErrorText(j.error));
        return j;
    }
    /* 滚榜数据：赛后直接下载榜单 CDP（/contest/<tid>/scoreboard/cdp，含封榜后的全部提交，需 MOD 登录） */
    async resolverModel(tid) {
        const r = await this.req("/contest/" + encodeURIComponent(tid) + "/scoreboard/cdp", {
            binary: true, maxBytes: 200 * 1024 * 1024, accept: "application/zip, application/json;q=0.5, */*;q=0.1", timeout: 120000, label: "榜单 CDP",
        });
        const loc = String(r.headers.get("location") || "");
        if (r.status >= 300 && r.status < 400) {
            if (/\/login/.test(loc)) { const e = new Error("需要 MOD 登录（登录已失效或账号没有该比赛的管理权限）"); e.needLogin = true; throw e; }
            throw new Error("下载榜单 CDP 被重定向（HTTP " + r.status + "）");
        }
        if (r.buf.length < 4 || r.buf.readUInt32LE(0) !== 0x04034b50) throw new Error(cdpErrorText(r));
        const model = buildModelFromCdp(readZip(r.buf), this.siteUrl(""));
        model.contestId = String(tid);
        return model;
    }
    async machines() { return JSON.parse((await this.req("/d/system/status", { site: true })).text); }
    async records(tid, page) {
        // 提交记录按比赛所在的域查（默认域等价于 /d/system/record）
        const q = new URLSearchParams({ page: String(page || 1) });
        if (tid) q.set("tid", tid);
        return JSON.parse((await this.req("/record?" + q.toString())).text);
    }
}

/* ── 头像 URL（对齐 Hydro lib/avatar.ts） ─────────────────────────────── */
function md5(s) { return crypto.createHash("md5").update(String(s)).digest("hex"); }
function avatarUrl(src, size) {
    src = String(src || ""); size = size || 160;
    if (src.startsWith("url:")) {
        const v = src.slice(4);
        if (/^https?:/i.test(v) || v.startsWith("//")) return v.startsWith("//") ? "https:" + v : v;
        const base = String(config.baseUrl || "").replace(/\/+$/, "");
        return base + (v.startsWith("/") ? v : "/" + v);   // 根相对头像走 OJ 域名
    }
    if (src.startsWith("qq:")) {
        const m = /(\d+)/.exec(src.slice(3));
        return "https://q1.qlogo.cn/g?b=qq&nk=" + (m ? m[1] : "") + "&s=" + size;
    }
    if (src.startsWith("github:")) return "https://github.com/" + src.slice(7) + ".png?size=" + size;
    if (src.startsWith("gravatar:")) return "https://cn.gravatar.com/avatar/" + md5(src.slice(9).trim().toLowerCase()) + "?d=mm&s=" + size;
    return "https://cn.gravatar.com/avatar/" + md5("") + "?d=mm&s=" + size;
}

/* ── 统一模型：页面直接用（与 demo 的 model 形状一致） ───────────────── */
const BALLOON = ["#ef4444", "#3b82f6", "#facc15", "#22c55e", "#a855f7", "#f97316", "#ec4899", "#06b6d4", "#e2e8f0", "#14b8a6", "#a3e635", "#fb923c"];   // 与 web/core.js 一致
/* CCS 时长："02:30:00.000" / "5:00:00" / 秒数 → 秒（与 web/core.js ccsTime 一致） */
function ccsTime(v) {
    if (v == null) return 0;
    if (typeof v === "number") return v;
    const s = String(v).trim();
    if (!s) return 0;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    const p = s.split(":");
    while (p.length < 3) p.unshift("0");
    return Number(p[0]) * 3600 + Number(p[1]) * 60 + Number(p[2]);
}
function isoMs(v) { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; }

/* Hydro acm 规则 scoreboardRow 的封榜标记（model/contest.ts）：<span style="color:orange">+N</span> */
const PENDING_SPAN = /<span[^>]*color:\s*orange[^>]*>\s*\+(\d+)\s*<\/span>/i;
function buildModelFromScoreboard(sb) {
    const now = Date.now();
    const tdoc = sb.tdoc || {};
    const begin = isoMs(tdoc.beginAt), end = isoMs(tdoc.endAt), lock = isoMs(tdoc.lockAt);
    const duration = Math.max(0, Math.round((end - begin) / 1000));
    const freezeAt = lock ? Math.max(0, Math.round((lock - begin) / 1000)) : duration;
    const rows = sb.rows || [];
    const header = rows[0] || [];
    const problems = [];
    const problemCols = [];
    for (let i = 0; i < header.length; i++) {
        const c = header[i];
        if (!c || c.type !== "problem") continue;
        const pid = String(c.raw);
        problems.push({ id: pid, label: String(c.value || ""), name: String(c.value || ""), color: BALLOON[problems.length % BALLOON.length] });
        problemCols.push({ index: i, pid: pid });
    }
    const pdict = sb.pdict || {};
    for (const p of problems) { const d = pdict[p.id]; if (d && d.title) p.name = String(d.title); }
    const udict = sb.udict || {};
    const teamList = [];
    for (let ri = 1; ri < rows.length; ri++) {
        const row = rows[ri] || [];
        const rankCell = row[0] || {}, userCell = row[1] || {};
        const uid = String(userCell.raw === undefined ? "" : userCell.raw);
        const u = udict[uid] || {};
        const name = String(userCell.value || u.displayName || u.uname || uid);
        const probs = {};
        for (const p of problems) probs[p.id] = { status: "none" };
        for (const col of problemCols) {
            const cell = row[col.index] || {};
            if (cell.type !== "record") continue;
            // 封榜期 Hydro 在格子里追加橙色 <span style="color:orange">+N</span>：N = 封榜后的提交数（结果未公布）。
            // 只有封榜后提交的格子没有 raw（没有封榜前的记录），也要保留
            const pend = PENDING_SPAN.exec(String(cell.value || ""));
            const npending = pend ? Number(pend[1]) : 0;
            if (!cell.raw && !npending) continue;
            const val = String(cell.value || "").replace(PENDING_SPAN, " ");
            const plain = val.replace(/<[^>]*>/g, " ").trim().replace(/\s+/g, " ");
            const plus = /^\+(\d*)/.exec(plain);
            const tm = /(\d+):(\d+)\s*$/.exec(plain);
            const mins = tm ? Number(tm[1]) * 60 + Number(tm[2]) : 0;   // 显示值里的 h:mm = 实际 AC 时间（hover 已含罚时）
            if (Number(cell.score) >= 100) {
                probs[col.pid] = { status: "ac", tries: plus && plus[1] ? Number(plus[1]) + 1 : 1, time: mins, first: /background-color/i.test(String(cell.style || "")) };
            } else if (npending) {
                const minus = /^-(\d+)/.exec(plain);   // 封榜前的错误次数（没有就是 0）
                probs[col.pid] = { status: "pending", tries: minus ? Number(minus[1]) : 0, pendingCount: npending };
            } else {
                const minus = /^-(\d+)/.exec(plain);
                probs[col.pid] = { status: "wa", tries: minus ? Number(minus[1]) : 1, pendingCount: 0 };
            }
        }
        teamList.push({
            id: uid, name: name, school: String(u.school || ""), members: [name],
            logoUrl: avatarUrl(u.avatar), instLogoUrl: avatarUrl(u.avatar), photoUrl: avatarUrl(u.avatar, 320),
            probs: probs, solved: 0, penalty: 0, lastAc: 0, rank: 0,
            finalized: false, lastDelta: 0, ord: ri - 1, exclude: false,
        });
    }
    recount(teamList, problems);
    const fts = {};
    for (const p of problems) {
        let best = Infinity;
        for (const t of teamList) { const c = t.probs[p.id]; if (c && c.status === "ac" && c.time < best) best = c.time; }
        fts[p.id] = best;
    }
    let phase = "before";
    if (now >= end) phase = "ended";
    else if (lock && now >= lock) phase = "frozen";
    else if (now >= begin) phase = "running";
    return {
        name: tdoc.title || "Contest", duration: duration, freezeAt: freezeAt, penaltyUnit: 20,
        problems: problems, teamList: teamList, fts: fts, subs: [], phase: phase,
        serverNow: now, begin: begin, end: end, lock: lock,
        contestId: String(tdoc._id || ""), fetchedAt: now,
    };
}

function recount(teamList, problems) {
    for (const t of teamList) {
        let s = 0, pen = 0, last = 0;
        for (const p of problems) {
            const c = t.probs[p.id];
            if (c && c.status === "ac") { s++; pen += c.time + (c.tries - 1) * 20; if (c.time > last) last = c.time; }
        }
        t.solved = s; t.penalty = pen; t.lastAc = last;
    }
    teamList.sort(function (a, b) {
        return (b.solved - a.solved) || (a.penalty - b.penalty) || (a.lastAc - b.lastAc) || (a.ord - b.ord);
    });
    teamList.forEach(function (t, i) { t.rank = i + 1; });
}

/* ── 滚榜模型（两种数据源共用） ───────────────────────────────────────── */
/* 单题格子：pre = 封榜前提交、post = 封榜后（待揭晓）；规则与 web/core.js buildModel 一致 */
function problemCell(arr, frozen) {
    if (!arr.length) return { status: "none" };
    const pre = arr.filter(function (s) { return s.time <= frozen; });
    const post = arr.filter(function (s) { return s.time > frozen; });
    const acPre = pre.find(function (s) { return s.solved; });
    if (acPre) return { status: "ac", tries: pre.indexOf(acPre) + 1, time: Math.floor(acPre.time / 60) };
    if (!post.length) return pre.length ? { status: "wa", tries: pre.length } : { status: "none" };
    const acPost = post.find(function (s) { return s.solved; });
    return {
        status: "pending", tries: pre.length, pendingCount: post.length,
        outcome: acPost
            ? { verdict: "ac", acTime: Math.floor(acPost.time / 60), totalTries: post.indexOf(acPost) + 1 + pre.length }
            : { verdict: "wa", totalTries: pre.length + post.length },
    };
}
/* subsByTeam: Map<teamId, [{pid, time(秒), solved}]> → 每队每题格子 */
function teamCells(subsByTeam, teamId, problems, frozen) {
    const subs = (subsByTeam.get(teamId) || []).slice().sort(function (a, b) { return a.time - b.time; });
    const cells = {};
    for (const p of problems) cells[p.id] = problemCell(subs.filter(function (s) { return s.pid === p.id; }), frozen);
    return cells;
}
function finishResolverModel(m) {
    recount(m.teamList, m.problems);
    const fts = {};
    for (const p of m.problems) {
        let best = Infinity;
        for (const t of m.teamList) {
            const c = t.probs[p.id];
            if (c && c.status === "ac" && c.time < best) best = c.time;
            if (c && c.status === "pending" && c.outcome && c.outcome.verdict === "ac" && c.outcome.acTime < best) best = c.outcome.acTime;
        }
        fts[p.id] = best;
    }
    const now = Date.now();
    return Object.assign({
        subs: [], phase: "ended", serverNow: now, fetchedAt: now, source: "resolver",
        begin: now - m.duration * 1000, end: now, lock: now - (m.duration - m.freezeAt) * 1000,
    }, m, { fts: fts });
}
function newTeam(fields, probs, ord) {
    return Object.assign({ probs: probs, solved: 0, penalty: 0, lastAc: 0, rank: 0, finalized: false, lastDelta: 0, ord: ord, exclude: false }, fields);
}

/* 榜单 CDP（CLICS Contest Data Package）zip */
/* CDP 下载失败时（返回的不是 zip）尽量给出 Hydro 的原因 */
function cdpErrorText(r) {
    const t = r.buf.toString("utf8", 0, Math.min(r.buf.length, 200000)).trim();
    if (t.startsWith("{")) {
        try { const j = JSON.parse(t); if (j.error) return hydroErrorText(j.error); if (j.url) return "需要 MOD 登录"; } catch (e) { /* 落到下面的通用提示 */ }
    }
    const m = /类型:\s*([A-Za-z]+Error)|Type:\s*([A-Za-z]+Error)/.exec(t);
    if (m) return hydroErrorText({ name: m[1] || m[2] });
    return "下载榜单 CDP 失败（HTTP " + r.status + "，返回的不是 zip）";
}
/* 极简 zip 读取（中央目录 + store/deflate），不支持 zip64；内容按需解压 */
function readZip(buf) {
    const files = new Map();
    try {
        let eocd = -1;
        for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
            if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) throw new Error("不是 zip 文件");
        const count = buf.readUInt16LE(eocd + 10);
        let p = buf.readUInt32LE(eocd + 16);
        for (let n = 0; n < count; n++) {
            if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("目录损坏");
            const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
            const nameLen = buf.readUInt16LE(p + 28), local = buf.readUInt32LE(p + 42);
            const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
            p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
            if (name.endsWith("/")) continue;
            if (csize === 0xffffffff || local === 0xffffffff) throw new Error("不支持 zip64");
            if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("文件头损坏：" + name);
            const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
            if (start + csize > buf.length) throw new Error("数据被截断（下载不完整）：" + name);
            files.set(name.replace(/^\.?\//, ""), { method: method, size: size, raw: buf.subarray(start, start + csize) });
        }
    } catch (e) { throw new Error("滚榜数据包解析失败：" + (e && e.name === "RangeError" ? "文件不完整或已损坏" : e.message)); }
    return files;
}
/* cap：解压后最大字节数（防 zip 炸弹 / 超大头像），默认 64MB */
function zipEntry(files, name, cap) {
    const e = files.get(name);
    if (!e) return null;
    const max = cap || 64 * 1024 * 1024;
    const tooBig = "滚榜数据包里 " + name + " 超过大小上限（" + Math.round(max / 1048576 * 10) / 10 + "MB）";
    if (e.method === 0) { if (e.raw.length > max) throw new Error(tooBig); return e.raw; }
    if (e.method === 8) {
        try { return zlib.inflateRawSync(e.raw, { maxOutputLength: max }); }
        catch (err) { throw new Error(err && err.code === "ERR_BUFFER_TOO_LARGE" ? tooBig : "滚榜数据包里 " + name + " 解压失败（文件损坏或下载不完整）"); }
    }
    throw new Error("滚榜数据包里 " + name + " 的压缩方式不支持（" + e.method + "）");
}
function parseCdpFeed(text) {
    const ev = { contest: null, jt: new Map(), orgs: new Map(), teams: new Map(), problems: new Map(), subs: [], juds: new Map() };
    // 用 Map 而不是普通对象按 type 查表：type 是包里的任意字符串（如 "__proto__"）
    const sets = new Map([["judgement-types", ev.jt], ["organizations", ev.orgs], ["teams", ev.teams], ["problems", ev.problems]]);
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        let o;
        try { o = JSON.parse(line); } catch (e) { continue; }   // 单行损坏不影响整体，与 core.js 一致
        if (!o || typeof o !== "object") continue;
        const d = (o.data && typeof o.data === "object") ? o.data : {};
        if (o.type === "contest") ev.contest = d;
        else if (sets.has(o.type)) sets.get(o.type).set(String(d.id), d);
        else if (o.type === "submissions") ev.subs.push(d);
        else if (o.type === "judgements") ev.juds.set(String(d.submission_id), d);
    }
    return ev;
}
/* 头像 / logo 链接只接受 http(s) 绝对地址、协议相对地址（//）或站点根相对地址（/） */
function safeAssetUrl(v, siteBase) {
    v = String(v || "").trim();
    if (!/^(https?:)?\/\//i.test(v) && !v.startsWith("/")) return null;
    try {
        const u = new URL(v.startsWith("//") ? "https:" + v : v, siteBase + "/");
        return /^https?:$/.test(u.protocol) ? u.href : null;
    } catch (e) { return null; }
}
/* 目录 → 第一张图片 / 第一个 .url，只建一次（逐队扫全部文件名是 O(队数 × 文件数)） */
function cdpAssetIndex(files) {
    const idx = new Map();
    for (const name of files.keys()) {
        const i = name.lastIndexOf("/");
        if (i <= 0) continue;
        const dir = name.slice(0, i);
        const cur = idx.get(dir) || {};
        if (!cur.img && /\.(png|jpe?g|gif|webp|svg)$/i.test(name)) cur.img = name;
        if (!cur.url && /\.url$/i.test(name)) cur.url = name;
        idx.set(dir, cur);
    }
    return idx;
}
const ASSET_IMG_MAX = 2 * 1024 * 1024;     // 单张内嵌图片上限
const ASSET_TOTAL_MAX = 30 * 1024 * 1024;  // 滚榜 model 里内嵌图片（base64，按实际写进 JSON 的份数计）的总预算：model 要整份发给浏览器
/* teams/<id>/、organizations/<id>/ 下的图片（转 data URL）或 .url（取 URL= 行） */
function cdpAsset(ctx, dir) {
    const a = ctx.assets.get(dir);
    if (!a) return null;
    try {
        if (!a.img) {
            const line = zipEntry(ctx.files, a.url, 4096).toString("utf8").split(/\s+/).find(function (x) { return x.startsWith("URL="); });
            return line ? safeAssetUrl(line.slice(4), ctx.siteBase) : null;
        }
        if (ctx.files.get(a.img).size > ASSET_IMG_MAX) return null;          // 过大的图片不内嵌，用默认头像
        let url = ctx.assetCache.get(dir);                                  // 同一个机构 logo 只解压一次
        if (url === undefined) {
            const buf = zipEntry(ctx.files, a.img, ASSET_IMG_MAX);
            const ext = a.img.split(".").pop().toLowerCase();
            const mime = ext === "svg" ? "image/svg+xml" : ext === "jpg" ? "image/jpeg" : "image/" + ext;
            url = "data:" + mime + ";base64," + buf.toString("base64");
            ctx.assetCache.set(dir, url);
        }
        return url;   // 预算在 cdpTeam 里按实际写进几个字段扣
    } catch (e) { return null; }   // 单个头像坏了用默认头像，不影响滚榜
}
function cdpContestLogo(files) {
    try {
        const b = zipEntry(files, "contest/logo.png", ASSET_IMG_MAX);
        return b ? "data:image/png;base64," + b.toString("base64") : null;
    } catch (e) { log("warn", "比赛 logo 读取失败，已忽略：" + e.message); return null; }
}
const NON_SCORING = new Set(["CE", "SE", "FE", "IGN"]);   // 官方 resolver 剔除：不打回、不计罚时
function cdpProblems(ev) {
    return Array.from(ev.problems.values()).sort(function (a, b) { return (a.ordinal || 0) - (b.ordinal || 0); }).map(function (p, i) {
        let col = String(p.rgb || "").toLowerCase();
        if (!/^#[0-9a-f]{6}$/.test(col) || col === "#ffffff" || col === "#000000") col = BALLOON[i % BALLOON.length];
        return { id: String(p.id), label: String(p.label || p.name || p.id), name: String(p.name || ("Problem " + (p.label || p.id))), color: col };
    });
}
function cdpSubsByTeam(ev) {
    const solved = function (id) { const t = ev.jt.get(String(id)); return !!(t && t.solved === true); };
    const byTeam = new Map();
    for (const s of ev.subs) {
        const j = ev.juds.get(String(s.id));
        const verdict = j ? String(j.judgement_type_id || "") : "";
        if (NON_SCORING.has(verdict)) continue;
        const k = String(s.team_id);
        if (!byTeam.has(k)) byTeam.set(k, []);
        byTeam.get(k).push({ pid: String(s.problem_id), time: ccsTime(s.contest_time), solved: solved(verdict) });
    }
    return byTeam;
}
function cdpTeam(t, ord, ctx) {
    const id = String(t.id);
    const org = ctx.ev.orgs.get(String(t.organization_id));
    const orgImg = t.organization_id ? cdpAsset(ctx, "organizations/" + t.organization_id) : null;
    const teamImg = cdpAsset(ctx, "teams/" + id);
    const hrefUrl = safeAssetUrl(Array.isArray(t.logo) && t.logo[0] && t.logo[0].href, ctx.siteBase);
    const members = Array.isArray(t.members) && t.members.length
        ? t.members.map(function (m) { return typeof m === "string" ? m : (m && (m.name || m.display_name)) || ""; }).filter(Boolean)
        : [String(t.name || id)];
    const logo = teamImg || orgImg || hrefUrl;
    const pics = chargeAssets(ctx, { photoUrl: teamImg || orgImg, logoUrl: logo, instLogoUrl: orgImg || logo }, hrefUrl);
    return newTeam(Object.assign({
        id: id, name: String(t.display_name || t.name || id), members: members,
        school: org ? String(org.formal_name || org.name || "") : "",
        exclude: !!t.hidden,
    }, pics), teamCells(ctx.byTeam, id, ctx.problems, ctx.frozen), ord);
}
/* 同一张内嵌图每写进一个字段，JSON 里就多一份 base64；超出总预算的队改用链接 / 默认头像 */
function chargeAssets(ctx, pics, fallback) {
    let cost = 0;
    for (const k in pics) if (/^data:/.test(String(pics[k]))) cost += pics[k].length;
    if (cost <= ctx.budget.left) { ctx.budget.left -= cost; return pics; }
    const out = {};
    for (const k in pics) out[k] = /^data:/.test(String(pics[k])) ? (k === "photoUrl" ? null : fallback) : pics[k];
    return out;
}
function buildModelFromCdp(files, siteBase) {
    const feed = zipEntry(files, "event-feed.ndjson");
    if (!feed) throw new Error("滚榜数据包里没有 event-feed.ndjson");
    const ev = parseCdpFeed(feed.toString("utf8"));
    if (!ev.contest) throw new Error("滚榜数据包缺少 contest 事件");
    if (!ev.teams.size) throw new Error("滚榜数据包里没有队伍");
    const c = ev.contest;
    const duration = ccsTime(c.duration);
    const frozen = Math.max(0, duration - ccsTime(c.scoreboard_freeze_duration));
    const ctx = { ev: ev, files: files, siteBase: siteBase, problems: cdpProblems(ev), byTeam: cdpSubsByTeam(ev), frozen: frozen,
        assets: cdpAssetIndex(files), budget: { left: ASSET_TOTAL_MAX }, assetCache: new Map() };
    const teamList = Array.from(ev.teams.values()).map(function (t, ord) { return cdpTeam(t, ord, ctx); });
    const logo = cdpContestLogo(files);
    return finishResolverModel({
        name: String(c.formal_name || c.name || "Contest"), duration: duration, freezeAt: frozen,
        penaltyUnit: Number(c.penalty_time == null ? 20 : c.penalty_time) || 20,
        problems: ctx.problems, teamList: teamList, contestId: String(c.id || ""), contestLogoUrl: logo,
        individual: teamList.every(function (t) { return t.name === t.id; }), source: "cdp",
    });
}

/* ── 运行态 ───────────────────────────────────────────────────────────── */
const BALLOON_PATH = path.join(DATA_DIR, "balloons.json");
function loadBalloons() {
    try { return JSON.parse(fs.readFileSync(BALLOON_PATH, "utf8")) || {}; } catch (e) { return {}; }
}
function saveBalloons(b) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(BALLOON_PATH, JSON.stringify(b, null, 2)); }

/* 滚榜默认照片：定名次卡片背景的兜底图，控制台上传，存 data/default-photo.bin。
   只收位图（按文件头判断）：SVG 能带脚本，从本站地址直接打开会在本站执行，不收 */
const PHOTO_PATH = path.join(DATA_DIR, "default-photo.bin");
const PHOTO_MAX = 8 * 1024 * 1024;
function imageMime(buf) {
    if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return "image/png";
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
    if (buf.length >= 6 && buf.toString("latin1", 0, 4) === "GIF8") return "image/gif";
    if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "image/webp";
    return "";
}
function loadDefaultPhoto() {
    let buf;
    try { buf = fs.readFileSync(PHOTO_PATH); }
    catch (e) { if (e.code !== "ENOENT") log("warn", "读取滚榜默认照片失败：" + e.message); return null; }
    const mime = imageMime(buf);
    if (!mime || buf.length > PHOTO_MAX) { log("warn", "data/default-photo.bin 不是可用的图片，已忽略"); return null; }
    return { buf: buf, mime: mime, ver: Date.now() };
}
/* 先写临时文件、落盘，再改名覆盖：任何时候读到的都是完整的旧文件或新文件。
   Windows 上杀毒 / 索引服务刚好在扫临时文件时改名会偶发 EPERM / EBUSY，短暂重试几次 */
function writeFileAtomic(file, buf) {
    const tmp = file + ".tmp";
    const fd = fs.openSync(tmp, "w");
    try { fs.writeSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    for (let i = 0; ; i++) {
        try { fs.renameSync(tmp, file); return; }
        catch (e) {
            if (i >= 4 || (e.code !== "EPERM" && e.code !== "EBUSY")) {
                try { fs.unlinkSync(tmp); } catch (e2) { /* 临时文件删不掉不影响结果，下次上传会覆盖 */ }
                throw new Error("保存文件失败（" + e.code + "），请稍后重试");
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);   // 同步等 50ms 再试
        }
    }
}
function saveDefaultPhoto(buf) {
    const mime = imageMime(buf);
    if (!mime) throw new Error("只支持 PNG / JPG / GIF / WebP 图片");
    fs.mkdirSync(DATA_DIR, { recursive: true });
    writeFileAtomic(PHOTO_PATH, buf);
    state.defaultPhoto = { buf: buf, mime: mime, ver: Date.now() };
    log("info", "已设置滚榜默认照片（" + mime + "，" + Math.round(buf.length / 1024) + " KB）");
    broadcast();
}
function deleteDefaultPhoto() {
    try { fs.unlinkSync(PHOTO_PATH); } catch (e) { if (e.code !== "ENOENT") throw e; }
    state.defaultPhoto = null;
    log("info", "已删除滚榜默认照片");
    broadcast();
}
async function handleDefaultPhoto(req, res) {
    if (req.method === "GET") {
        const ph = state.defaultPhoto;
        if (!ph) return sendJSON(res, 404, { ok: false, message: "还没有设置默认照片" });
        res.writeHead(200, { "Content-Type": ph.mime, "Content-Length": ph.buf.length, "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
        return res.end(ph.buf);
    }
    if (req.method !== "POST" && req.method !== "DELETE") return sendJSON(res, 405, { ok: false, message: "不支持的请求方式" });
    if (!isAdmin(req)) { req.resume(); return sendJSON(res, 403, { ok: false, message: "请先在控制台登录" }); }
    try {
        if (req.method === "DELETE") deleteDefaultPhoto();
        else saveDefaultPhoto(await readRawBody(req, PHOTO_MAX));
        return sendJSON(res, 200, { ok: true, ver: state.defaultPhoto ? state.defaultPhoto.ver : 0 });
    } catch (e) {
        log("warn", "设置滚榜默认照片失败：" + String((e && e.message) || e));
        return sendJSON(res, 200, { ok: false, message: String((e && e.message) || e) });
    }
}

const state = {
    model: null, resolver: null, machines: null, records: null, judge: null,
    lastError: "", lastOk: 0, resolverError: "", login: "",
    logs: [], balloonDone: loadBalloons(), defaultPhoto: null,
};
function log(level, msg) {
    const item = { t: Date.now(), level: level, msg: String(msg) };
    state.logs.push(item);
    if (state.logs.length > 300) state.logs.splice(0, state.logs.length - 300);
    console.log("[" + level + "] " + msg);
}
state.defaultPhoto = loadDefaultPhoto();   // 要在 log 定义之后：读取失败需要记日志
function balloonList() {
    const m = state.model;
    if (!m) return [];
    const out = [];
    for (const t of m.teamList) {
        for (const p of m.problems) {
            const c = t.probs[p.id];
            if (!c || c.status !== "ac" || !c.first) continue;
            const key = t.id + ":" + p.id;
            out.push({ key: key, uid: t.id, pid: p.id, problem: p.label, team: t.name, time: c.time, done: !!state.balloonDone[key] });
        }
    }
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
}
const hydro = new HydroClient();
const wsClients = new Set();

/* ── 访问地址（内网 / 公网） ─────────────────────────────────────────── */
function listAccessUrls() {
    const os = require("os");
    const urls = [];
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
        for (const a of ifaces[name] || []) {
            if (a.family === "IPv4" && !a.internal) urls.push({ iface: name, url: "http://" + a.address + ":" + PORT });
        }
    }
    urls.push({ iface: "本机", url: "http://127.0.0.1:" + PORT });
    if (config.publicUrl) urls.push({ iface: "公网/域名", url: String(config.publicUrl).replace(/\/+$/, "") });
    return urls;
}
const adminTokens = new Set();

function snapshot() {
    return {
        type: "snapshot",
        at: state.lastOk,
        now: Date.now(),          // 发送时刻（ms），页面用来校正本机时钟
        error: state.lastError,
        login: state.login,
        model: state.model,
        machines: state.machines ? { stats: state.machines, judge: state.judge } : null,   // stats 已归一化；judge = 评测积压情况
        records: state.records,
        hasResolver: !!state.resolver,
        resolverSource: state.resolver ? String(state.resolver.source || "") : "",
        defaultPhoto: state.defaultPhoto ? state.defaultPhoto.ver : 0,   // 滚榜默认照片版本（0 = 没设置），页面用 /api/resolver/photo?v=<版本>
        resolverError: state.resolverError,
        awards: config.awards || { gold: 2, silver: 3, bronze: 4 },
        port: PORT,
        accessUrls: listAccessUrls(),
        logs: state.logs.slice(-120),
        balloons: balloonList(),
    };
}
function broadcast() {
    const msg = JSON.stringify(snapshot());
    for (const ws of Array.from(wsClients)) {
        try { ws.sendText(msg); } catch (e) { wsClients.delete(ws); }
    }
}
/* ── 判题机状态 ─────────────────────────────────────────────────────────
   Hydro /status 的 isOnline 只看「5 分钟内有没有上报」，但上报频率远低于此（model/... service/monitor.ts、
   hydrojudge hosts/hydro.ts）：OJ 主机（type=server，内置评测也记在这条上）每 30 分钟、独立评测机
   （type=judge）每 20 分钟。直接用 isOnline 会大部分时间显示离线，所以按各自的上报周期 + 5 分钟余量判断 */
const REPORT_EVERY = { server: 30 * 60, judge: 20 * 60 };   // 秒
function machineCpuPct(load) {
    if (!load || typeof load !== "object" || Array.isArray(load)) return null;
    const v = Number(load.currentLoad);
    return Number.isFinite(v) ? Math.round(v) : null;
}
function machineMemPct(mem) {
    if (!mem || !Number(mem.total)) return null;
    // systeminformation 的 used 含页缓存；available 才是真正可用的内存
    const used = mem.available != null ? Number(mem.total) - Number(mem.available) : Number(mem.used);
    return Number.isFinite(used) ? Math.round(used / Number(mem.total) * 100) : null;
}
/* 只下发控制台用到的字段：原始数据里有每核负载、编译器列表等，而且 snapshot 会推给公开页面 */
function normalizeMachines(raw, now) {
    return ((raw && raw.stats) || []).map(function (m) {
        const type = m.type === "judge" ? "judge" : "server";
        const updateAt = isoMs(m.updateAt);
        const every = REPORT_EVERY[type];
        const cpu = (m.cpu && typeof m.cpu === "object") ? m.cpu : {};
        const temp = m.CpuTemp && m.CpuTemp.main != null ? Number(m.CpuTemp.main) : null;
        return {
            mid: String(m.mid || m._id || "").slice(0, 16), type: type,
            kind: type === "judge" ? "独立评测机" : "OJ 主机（含内置评测）",
            updateAt: updateAt, reportEverySec: every,
            online: !!updateAt && now - updateAt <= (every + 300) * 1000,
            cpu: String(cpu.brand || "").replace(/\s*NULL\s*$/i, "").slice(0, 40), cores: Number(cpu.cores) || null,
            cpuPct: machineCpuPct(m.load), memPct: machineMemPct(m.memory), temp: Number.isFinite(temp) ? temp : null,
        };
    });
}
/* 评测是否在走：看最近提交里还在等 / 在评的（只用状态和时间，不涉及结果，封榜期也能算）。
   等待时长从「本服务第一次看到它在等」算起，只用本机时钟：重测时 Hydro 不换 _id、状态改回等待，
   按提交时间算会把几十分钟前的提交当成「卡住」；本机时钟比 OJ 快也会误报 */
const JUDGING_STATUS = new Set([0, 20, 21, 22]);
const JUDGE_SLOW_SEC = 120;   // 最早一条等了这么久还没出结果 → 提醒「判题可能卡住」
const pendingSince = new Map();   // 提交 id → 第一次看到它在等评测的时间（ms，本机时钟）
function judgeHealth(rec, now) {
    // 没拿到提交列表（MOD 未登录、Hydro 返回 {error}）≠ 没有积压：返回 null，控制台显示「无法判断」
    if (!rec || rec.error || !Array.isArray(rec.rdocs)) return null;
    const seen = new Set();
    let waiting = 0, oldest = 0;
    for (const r of rec.rdocs) {
        if (!JUDGING_STATUS.has(Number(r.status))) continue;
        const id = String(r._id);
        seen.add(id);
        waiting++;
        if (!pendingSince.has(id)) pendingSince.set(id, now);
        const at = pendingSince.get(id);
        if (!oldest || at < oldest) oldest = at;
    }
    for (const id of Array.from(pendingSince.keys())) if (!seen.has(id)) pendingSince.delete(id);
    const oldestWaitSec = oldest ? Math.max(0, Math.round((now - oldest) / 1000)) : 0;
    return { waiting: waiting, oldestWaitSec: oldestWaitSec, slow: oldestWaitSec >= JUDGE_SLOW_SEC };
}

/* ObjectId 前 4 字节是创建时间（秒）→ 提交时间（ms） */
function objectIdMs(id) {
    const v = String(id || "");
    return /^[0-9a-f]{24}$/i.test(v) ? parseInt(v.slice(0, 8), 16) * 1000 : 0;
}
/* lockMs：封榜时间（ms）。轮询带着 MOD 会话，拿到的是真实结果；snapshot 会推给所有页面（含公开大屏），
   所以封榜后提交的结果在这里就隐去（status = -1），留给滚榜揭晓 */
function normalizeRecords(rec, lockMs) {
    const rdocs = (rec.rdocs || []).slice(0, 80).map(function (r) {
        const submitAt = objectIdMs(r._id);
        const hidden = !!lockMs && (!submitAt || submitAt >= lockMs);   // 拿不到提交时间也当封榜后处理
        return {
            id: String(r._id), uid: String(r.uid), pid: String(r.pid), status: hidden ? -1 : Number(r.status),
            lang: String(r.lang || ""), time: hidden ? 0 : Number(r.time || 0), memory: hidden ? 0 : Number(r.memory || 0),
            submitAt: submitAt, judgeAt: hidden ? 0 : (r.judgeAt ? isoMs(r.judgeAt) : 0),
        };
    });
    const udict = {}, pdict = {};
    for (const k of Object.keys(rec.udict || {})) {
        const u = rec.udict[k] || {};
        udict[k] = { uname: String(u.uname || ""), displayName: String(u.displayName || "") };
    }
    for (const k of Object.keys(rec.pdict || {})) pdict[k] = { title: String((rec.pdict[k] || {}).title || "") };
    return { rdocs: rdocs, pdict: pdict, udict: udict };
}

let pollTimer = null, pollBusy = false, pollAgain = false;
let machinesAt = 0, machinesErr = "";  // 上次拉判题机状态的时间（ms）/ 上次的错误（只在变化时记日志）
const MACHINES_EVERY_MS = 60 * 1000;
let cfgGen = 0;   // 连接配置的代数：换比赛 / 站点时 +1，进行中的旧轮询结果直接丢弃
async function pollOnce() {
    if (pollBusy) { pollAgain = true; return; }   // 别丢掉 startPolling 要求的立即刷新
    pollBusy = true;
    const gen = cfgGen;
    hydro.cfg = config;
    const tid = String(config.contestId || "").trim();
    try {
        if (!config.baseUrl) throw new Error("还没填 OJ 地址（在控制台里填写并保存）");
        if (!tid) throw new Error("还没填比赛 ID（在控制台里填写并保存）");
        const sb = await hydro.scoreboard(tid);
        if (gen !== cfgGen) return;
        state.model = buildModelFromScoreboard(sb);
        state.lastError = ""; state.lastOk = Date.now();
        // 判题机 / 提交是附属数据，失败不影响榜单，下一轮会再试
        // 判题机状态最快 20 分钟才变一次，没必要每轮都拉
        if (Date.now() - machinesAt >= MACHINES_EVERY_MS) {
            try {
                const mc = normalizeMachines(await hydro.machines(), Date.now());
                if (gen === cfgGen) { state.machines = mc; machinesErr = ""; }
            } catch (e) {
                const msg = String((e && e.message) || e);
                if (gen === cfgGen && msg !== machinesErr) { machinesErr = msg; log("warn", "拉取判题机状态失败：" + msg); }
            }
            if (gen === cfgGen) machinesAt = Date.now();   // 失败也按 60 秒退避，别每轮都卡在超时上
        }
        if (state.machines) {
            const now = Date.now();   // 在线判断随时间变化（拉取失败时也要），用缓存的上报时间重算
            for (const m of state.machines) m.online = !!m.updateAt && now - m.updateAt <= (m.reportEverySec + 300) * 1000;
        }
        try {
            const raw = await hydro.records(tid, 1);
            if (gen === cfgGen) { state.records = normalizeRecords(raw, state.model && state.model.lock); state.judge = judgeHealth(raw, Date.now()); }
        } catch (e) { /* 见上 */ }
        if (gen === cfgGen) broadcast();
    } catch (e) {
        if (gen !== cfgGen) return;
        const msg = String((e && e.message) || e);
        if (msg !== state.lastError) log("error", "拉取比赛数据失败：" + msg);
        state.lastError = msg;
        broadcast();
    } finally {
        pollBusy = false;
        if (pollAgain) { pollAgain = false; pollOnce(); }
    }
}
function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    const ms = Math.max(500, Number(config.pollInterval) || 2000);
    pollTimer = setInterval(function () { pollOnce(); }, ms);
    pollOnce();
}
async function doLogin() {
    hydro.cfg = config;
    if (!config.username || !config.password) { state.login = "未配置账号"; return { ok: false, message: "未配置账号" }; }
    const gen = cfgGen;
    try {
        const r = await hydro.login(config.username, config.password);
        if (r.stale || gen !== cfgGen) return r;   // 旧配置的登录结果，别覆盖新配置的登录状态
        state.login = r.ok ? "已登录" : ("登录失败：" + r.message);
        log(r.ok ? "info" : "warn", "MOD 登录：" + state.login);
        broadcast();
        return r;
    } catch (e) {
        if (gen !== cfgGen) return { ok: false, message: String(e.message || e) };
        state.login = "登录异常：" + String(e.message || e);
        broadcast();
        return { ok: false, message: String(e.message || e) };
    }
}
function resolverSummary(m) {
    let pending = 0;
    for (const t of m.teamList) for (const p of m.problems) { const c = t.probs[p.id]; if (c && c.status === "pending") pending++; }
    return m.teamList.length + " 队 / " + m.problems.length + " 题 / 待揭晓 " + pending + " 格" + (m.source === "cdp" ? "（OJ 下载的 CDP）" : m.source === "cdp-import" ? "（导入的 CDP 文件）" : "");
}
/* 下载榜单 CDP；没登录先登录，会话过期（被重定向到 /login）就重新登录再试一次。
   注意不能用 hydro.cookie 判断是否登录：匿名轮询也会拿到游客 sid */
async function resolverWithLogin(tid) {
    async function login() {
        const lg = await doLogin();
        if (!lg.ok) throw new Error("需要 MOD 账号登录：" + (lg.message || state.login));
    }
    if (state.login !== "已登录") await login();
    try { return await hydro.resolverModel(tid); }
    catch (e) {
        if (!e.needLogin) throw e;
        await login();
        return hydro.resolverModel(tid);
    }
}
/* 同一时刻只跑一次拉取：滚榜页、控制台同时点也只登录 / 下载一次，大家拿同一个结果 */
let resolverJob = null;
let resolverFailAt = 0;
let resolverGen = 0;   // 滚榜数据代数：导入文件时 +1，拉取途中有人导入就以导入为准
function prepareResolver() {
    if (!resolverJob) resolverJob = prepareResolverOnce().finally(function () { resolverJob = null; });
    return resolverJob;
}
async function prepareResolverOnce() {
    hydro.cfg = config;
    const rgen = resolverGen;
    try {
        if (!config.baseUrl) throw new Error("还没填 OJ 地址");
        if (!String(config.contestId || "").trim()) throw new Error("还没填比赛 ID");
        const gen = cfgGen;
        const built = await resolverWithLogin(String(config.contestId).trim());
        if (gen !== cfgGen) throw new Error("拉取期间比赛设置被修改，请重新拉取");
        if (rgen !== resolverGen && state.resolver) {
            log("info", "拉取期间导入了 CDP 文件，保留导入的数据");
            return { ok: true, teams: state.resolver.teamList.length, problems: state.resolver.problems.length };
        }
        if (!built.teamList.length) throw new Error("滚榜数据里没有队伍（0 支）");
        state.resolver = built;
        state.resolverError = ""; state.lastOk = Date.now();
        log("info", "滚榜数据已就绪：" + resolverSummary(built));
        broadcast();
        return { ok: true, teams: state.resolver.teamList.length, problems: state.resolver.problems.length };
    } catch (e) {
        const msg = String((e && e.message) || e);
        // 拉取期间导入了文件：失败不影响正在用的导入数据，别在控制台挂一条误导人的「上次错误」
        if (rgen !== resolverGen && state.resolver) { log("warn", "滚榜数据拉取失败（已改用导入的文件）：" + msg); return { ok: false, message: msg }; }
        state.resolverError = msg;
        resolverFailAt = Date.now();
        log("warn", "滚榜数据拉取失败：" + state.resolverError);
        broadcast();
        return { ok: false, message: state.resolverError };
    }
}

/* ── 极简 WebSocket（只推文本帧，够用） ───────────────────────────────── */
function wsAccept(key) {
    return crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
}
function frameText(str) {
    const payload = Buffer.from(str, "utf8");
    let head;
    if (payload.length < 126) { head = Buffer.from([0x81, payload.length]); }
    else if (payload.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(payload.length, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(payload.length), 2); }
    return Buffer.concat([head, payload]);
}
function handleUpgrade(req, socket) {
    const key = req.headers["sec-websocket-key"];
    if (!key) { socket.destroy(); return; }
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + wsAccept(key) + "\r\n\r\n");
    const ws = {
        socket: socket,
        sendText: function (s) { if (!socket.destroyed) socket.write(frameText(s)); },
    };
    wsClients.add(ws);
    try { ws.sendText(JSON.stringify(snapshot())); } catch (e) { }
    socket.on("data", function (buf) {
        if (buf.length && (buf[0] & 0x0f) === 0x8) { wsClients.delete(ws); socket.end(); }
    });
    socket.on("close", function () { wsClients.delete(ws); });
    socket.on("error", function () { wsClients.delete(ws); });
}

/* ── HTTP ─────────────────────────────────────────────────────────────── */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
function sendJSON(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(body);
}
function readBody(req) {
    return new Promise(function (resolve) {
        let data = "";
        req.on("data", function (c) { data += c; if (data.length > 1e6) req.destroy(); });
        req.on("end", function () { resolve(data); });
    });
}
/* 读取原始请求体（上传的 CDP zip），超过上限立即断开 */
function readRawBody(req, maxBytes) {
    return new Promise(function (resolve, reject) {
        const tooBig = new Error("文件超过 " + Math.round(maxBytes / 1048576) + "MB，拒绝处理");
        if (Number(req.headers["content-length"] || 0) > maxBytes) { req.resume(); reject(tooBig); return; }
        const chunks = [];
        let total = 0, done = false;
        req.on("data", function (c) {
            if (done) return;
            total += c.length;
            if (total > maxBytes) { done = true; req.destroy(); reject(tooBig); return; }
            chunks.push(c);
        });
        req.on("end", function () { if (!done) { done = true; resolve(Buffer.concat(chunks, total)); } });
        req.on("error", function (e) { if (!done) { done = true; reject(e); } });
    });
}
/* 控制台上传的 CDP zip → 滚榜 model（不需要连 OJ，可离线回放） */
async function importResolverZip(req) {
    const buf = await readRawBody(req, 200 * 1024 * 1024);
    if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error("上传的不是 zip 文件（请选择 Hydro 导出的榜单 CDP .zip）");
    const site = config.baseUrl ? hydro.siteUrl("") : "";
    const model = buildModelFromCdp(readZip(buf), site);
    if (!model.teamList.length) throw new Error("数据包里没有队伍（0 支）");
    model.source = "cdp-import";
    resolverGen++;
    state.resolver = model;
    state.resolverError = "";
    log("info", "已导入 CDP 文件：" + resolverSummary(model));
    broadcast();
    return model;
}
function isAdmin(req) {
    const t = req.headers["x-admin-token"];
    return !!(t && String(t) === adminToken());
}
async function readJSON(req) {
    try { return JSON.parse((await readBody(req)) || "{}") || {}; }
    catch (e) { return {}; }
}

/* ── 配置读写（控制台专用） ───────────────────────────────────────────── */
const CONN_KEYS = ["baseUrl", "domain", "contestId", "username"];
function publicConfig() {
    // 密码 / 管理口令 / 令牌密钥绝不下发浏览器
    const { password, adminPassword, secret, ...safe } = config;
    return { config: safe, hasPassword: !!password, adminPasswordIsDefault: String(adminPassword || "") === DEFAULT_CONFIG.adminPassword };
}
/* 用户只需提供「OJ 地址 + 比赛 ID + MOD 账号」：
   地址里带的 /d/<域> 自动拆成 domain；直接粘贴比赛链接 .../contest/<id> 时顺带取出比赛 ID */
function parseOjAddress(raw) {
    let s = String(raw || "").trim();
    if (s && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = "https://" + s;   // 只填了域名时默认 https
    const m = /^(https?:\/\/[^\s/?#]+)(\/[^?#]*)?/i.exec(s);
    if (!m) return null;
    const rest = m[2] || "";
    const d = /\/d\/([^/]+)/.exec(rest);
    const c = /\/contest\/([0-9a-z]+)/i.exec(rest);
    let domain = d ? d[1] : "";
    try { domain = decodeURIComponent(domain); } catch (e) { /* 保留原样，后续请求会报出具体错误 */ }
    return { baseUrl: m[1], domain: domain, contestId: c ? c[1] : "" };
}
function validateConfigBody(body) {
    if (typeof body.baseUrl === "string" && !parseOjAddress(body.baseUrl)) return "OJ 地址格式不对，例如 https://oj.example.com";
    if (typeof body.contestId === "string" && body.contestId.trim() && !/^[0-9a-z]+$/i.test(body.contestId.trim())) return "比赛 ID 只能是字母和数字（比赛链接 /contest/ 后面那一段）";
    if (typeof body.adminPassword === "string" && body.adminPassword.trim().length < 4) return "管理员密码至少 4 位";
    if (body.pollInterval !== undefined && !(Number(body.pollInterval) >= 500 && Number(body.pollInterval) <= 600000)) return "轮询间隔要在 500–600000ms 之间";
    if (body.port !== undefined && !(Number(body.port) >= 1 && Number(body.port) <= 65535)) return "端口要在 1–65535 之间";
    return "";
}
function mergeConfig(body) {
    const next = Object.assign({}, config);
    for (const k of ["contestId", "username", "adminPassword", "publicUrl"]) {
        if (typeof body[k] === "string") next[k] = body[k].trim();
    }
    if (typeof body.baseUrl === "string") {
        const a = parseOjAddress(body.baseUrl);
        next.baseUrl = a.baseUrl;
        next.domain = a.domain;
        if (a.contestId && !next.contestId) next.contestId = a.contestId;
    }
    if (typeof body.password === "string" && body.password !== "") next.password = body.password;
    if (body.pollInterval !== undefined) next.pollInterval = Math.floor(Number(body.pollInterval));
    if (body.port !== undefined) next.port = Math.floor(Number(body.port));
    return next;
}
async function applyConfig(body) {
    const prev = config;
    config = mergeConfig(body);
    saveConfig(config);
    const connChanged = CONN_KEYS.some(function (k) { return prev[k] !== config[k]; }) || prev.password !== config.password;
    // 「保存并连接」没改任何东西但当前没登录（例如上次 OJ 临时不可达）→ 也重试登录
    const sentConn = CONN_KEYS.some(function (k) { return typeof body[k] === "string"; });
    const needLogin = connChanged || (sentConn && !!config.username && state.login !== "已登录");
    log("info", "控制台保存配置（比赛 " + (config.contestId || "-") + "，端口 " + (config.port || PORT) + "）");
    const out = { ok: true, message: "已保存" };
    if (prev.adminPassword !== config.adminPassword) { out.token = adminToken(); log("info", "管理员密码已修改"); }
    if (config.port !== prev.port && config.port !== PORT) out.message += "；端口改动需重启服务后生效";
    if (connChanged) {
        cfgGen++;
        hydro.resetSession();   // 丢弃旧会话，正在途中的旧请求回来也不会写回 cookie
        state.resolver = null;
        state.model = null;      // 换了比赛 / 站点就不能再展示旧比赛的数据
        state.records = null;
        state.machines = null;
        state.judge = null;
        machinesAt = 0; machinesErr = "";
        pendingSince.clear();
        state.lastError = "";
        state.resolverError = "";
    }
    if (needLogin) {
        const lg = await doLogin();
        out.login = !!lg.ok;
        if (config.username) out.message += lg.ok ? "，MOD 已登录" : "，MOD 登录失败：" + (lg.message || state.login);
    }
    if (connChanged || prev.pollInterval !== config.pollInterval) startPolling();
    return out;
}
function serveFile(res, file) {
    fs.readFile(file, function (err, buf) {
        if (err) { res.writeHead(404); res.end("Not Found"); return; }
        res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
        res.end(buf);
    });
}

const server = http.createServer(async function (req, res) {
    const u = new URL(req.url, "http://localhost");
    const p = u.pathname;
    try {
        if (p === "/" || p === "/index.html") { res.writeHead(302, { Location: "/screen" }); res.end(); return; }
        if (p === "/screen" || p === "/screen/") return serveFile(res, path.join(WEB_DIR, "screen.html"));
        if (p === "/resolver" || p === "/resolver/") return serveFile(res, path.join(WEB_DIR, "resolver.html"));
        if (p === "/console" || p === "/console/") return serveFile(res, path.join(WEB_DIR, "console.html"));
        if (p.startsWith("/web/")) {
            const file = path.resolve(WEB_DIR, "." + p.slice(4));
            if (!file.startsWith(WEB_DIR + path.sep)) { res.writeHead(404); res.end("Not Found"); return; }
            return serveFile(res, file);
        }
        if (p === "/favicon.ico") { res.writeHead(204); res.end(); return; }

        if (p === "/api/snapshot") return sendJSON(res, 200, snapshot());

        if (p === "/api/admin/login" && req.method === "POST") {
            const body = await readJSON(req);
            if (String(body.password || "") !== String(config.adminPassword || "")) return sendJSON(res, 403, { ok: false, message: "密码不对" });
            return sendJSON(res, 200, { ok: true, token: adminToken() });
        }

        if (p === "/api/admin/check") return sendJSON(res, 200, { ok: isAdmin(req) });

        if (p === "/api/config") {
            if (!isAdmin(req)) return sendJSON(res, 403, { ok: false, message: "请先在控制台登录" });
            if (req.method === "GET") return sendJSON(res, 200, Object.assign({ ok: true }, publicConfig()));
            if (req.method === "POST") {
                const body = await readJSON(req);
                const bad = validateConfigBody(body);
                if (bad) return sendJSON(res, 400, { ok: false, message: bad });
                const out = await applyConfig(body);
                return sendJSON(res, 200, Object.assign(out, publicConfig()));
            }
        }

        if (p === "/api/test" && req.method === "POST") {
            if (!isAdmin(req)) return sendJSON(res, 403, { ok: false, message: "请先在控制台登录" });
            const out = [];
            hydro.cfg = config;
            if (!config.baseUrl || !String(config.contestId || "").trim()) return sendJSON(res, 200, { ok: false, message: "还没填 OJ 地址或比赛 ID，先「保存并连接」" });
            try {
                const sb = await hydro.scoreboard(String(config.contestId || "").trim());
                out.push({ step: "比赛数据（匿名）", ok: true, detail: (sb.tdoc && sb.tdoc.title) + " / " + ((sb.rows || []).length - 1) + " 队" });
            } catch (e) { out.push({ step: "比赛数据（匿名）", ok: false, detail: String(e.message || e) }); }
            const lg = await doLogin();
            out.push({ step: "MOD 登录", ok: !!lg.ok, detail: lg.ok ? "成功" : String(lg.message || state.login) });
            if (lg.ok) {
                // 与滚榜页 / 控制台共用一次下载；成功的话滚榜数据也顺带准备好了。
                // 当前用的是导入的文件就不去 OJ 拉（否则会把导入的数据换掉）
                const imported = state.resolver && state.resolver.source === "cdp-import";
                const rr = imported ? { ok: true } : await prepareResolver();
                // 比赛没结束拉不到滚榜数据是正常的，说明 MOD 权限没问题（消息已经过 hydroErrorText 翻译）
                const notEnded = !rr.ok && /ContestNotEndedError|比赛还没结束/.test(String(rr.message || ""));
                out.push({ step: "滚榜数据（需登录）", ok: rr.ok || notEnded,
                    detail: imported ? "当前使用导入的 CDP 文件，未从 OJ 拉取（要换回 OJ 数据请在「滚榜」页点「拉取滚榜数据」）"
                        : rr.ok ? resolverSummary(state.resolver) : (notEnded ? "比赛结束后才能拉取（MOD 权限正常）" : String(rr.message || "")) });
            }
            return sendJSON(res, 200, { ok: out.every(function (x) { return x.ok; }), results: out });
        }

        if (p === "/api/resolver/photo") return handleDefaultPhoto(req, res);

        if (p === "/api/resolver/import" && req.method === "POST") {
            if (!isAdmin(req)) { req.resume(); return sendJSON(res, 403, { ok: false, message: "请先在控制台登录" }); }
            try {
                const m = await importResolverZip(req);
                return sendJSON(res, 200, { ok: true, teams: m.teamList.length, problems: m.problems.length, summary: resolverSummary(m) });
            } catch (e) {
                log("warn", "导入 CDP 文件失败：" + String((e && e.message) || e));
                return sendJSON(res, 200, { ok: false, message: String((e && e.message) || e) });
            }
        }

        if (p === "/api/resolver") {
            // refresh=1 会重新登录并下载整个 CDP，只给控制台（管理员）用；公开的 /resolver 页只读现成数据
            const refresh = u.searchParams.get("refresh") === "1";
            if (refresh && !isAdmin(req)) return sendJSON(res, 403, { ok: false, message: "请先在控制台登录" });
            // 匿名访问：上次失败后 10 秒内不再触发登录 / 下载，避免多个滚榜页反复打 OJ
            const cooling = !refresh && !resolverJob && Date.now() - resolverFailAt < 10000;
            if ((refresh || !state.resolver) && !cooling) {
                const r = await prepareResolver();
                if (!r.ok) return sendJSON(res, 200, { ok: false, message: r.message });
            }
            if (!state.resolver) return sendJSON(res, 200, { ok: false, message: state.resolverError || "还没有滚榜数据" });
            return sendJSON(res, 200, { ok: true, model: state.resolver });
        }

        if (p === "/api/logs") return sendJSON(res, 200, { ok: true, logs: state.logs.slice(-200) });

        if (p === "/api/balloons") {
            if (req.method === "GET") return sendJSON(res, 200, { ok: true, balloons: balloonList() });
            if (req.method === "POST") {
                if (!isAdmin(req)) return sendJSON(res, 403, { ok: false, message: "请先在控制台登录" });
                const body = await readJSON(req);
                const key = String(body.key || "");
                if (!key) return sendJSON(res, 400, { ok: false, message: "缺少 key" });
                if (body.done) state.balloonDone[key] = true; else delete state.balloonDone[key];
                saveBalloons(state.balloonDone);
                broadcast();
                return sendJSON(res, 200, { ok: true, balloons: balloonList() });
            }
        }

        if (p === "/api/awards") {
            if (req.method === "GET") return sendJSON(res, 200, { ok: true, awards: config.awards || { gold: 2, silver: 3, bronze: 4 } });
            if (req.method === "POST") {
                if (!isAdmin(req)) return sendJSON(res, 403, { ok: false, message: "请先在控制台登录" });
                const body = await readJSON(req);
                const n = function (v) { return Math.min(100000, Math.max(0, Math.floor(Number(v)) || 0)); };
                const a = { gold: n(body.gold), silver: n(body.silver), bronze: n(body.bronze) };
                config.awards = a;
                saveConfig(config);
                broadcast();
                return sendJSON(res, 200, { ok: true, awards: a });
            }
        }

        if (p === "/api/machines") return sendJSON(res, 200, { ok: true, machines: state.machines, judge: state.judge });
        if (p === "/api/records") return sendJSON(res, 200, { ok: true, records: state.records });
        if (p === "/api/ping") return sendJSON(res, 200, { ok: true, at: Date.now() });

        sendJSON(res, 404, { error: "not found" });
    } catch (e) {
        sendJSON(res, 500, { error: String((e && e.message) || e) });
    }
});
server.on("upgrade", function (req, socket) {
    if (String(req.url || "").split("?")[0] === "/ws") return handleUpgrade(req, socket);
    socket.destroy();
});

/* ── 启动 ─────────────────────────────────────────────────────────────── */
server.listen(PORT, HOST, function () {
    console.log("[hydro-broadcast] 服务已启动");
    console.log("  大屏  : http://127.0.0.1:" + PORT + "/screen");
    console.log("  滚榜  : http://127.0.0.1:" + PORT + "/resolver");
    console.log("  控制台: http://127.0.0.1:" + PORT + "/console");
    console.log("  配置  : " + CONFIG_PATH);
    console.log("  监听  : " + HOST + ":" + PORT + (HOST === "0.0.0.0" ? "（所有网卡，内网其它机器可直接访问）" : ""));
    for (const u of listAccessUrls()) console.log("  访问  : " + u.url + "   [" + u.iface + "]");
    log("info", "服务启动，监听 " + HOST + ":" + PORT + "，比赛 " + (config.contestId || "-"));
    // MOD 账号可选：没填也照常轮询匿名榜单；没填比赛 ID 时 pollOnce 会给出提示
    if (config.username) doLogin().then(function () { startPolling(); });
    else startPolling();
});
