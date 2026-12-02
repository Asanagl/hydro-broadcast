/* 控制台公共层：命名空间 HC、工具函数、API 封装、页面注册表
   约定：每个页面 mount() 只建一次骨架并绑定事件，update(snap) 只刷新实时区域，
   这样每 2s 一次的快照推送不会冲掉正在填写的表单。 */
(function () {
    'use strict';
    var TOKEN_KEY = 'hydro-admin-token';
    var HC = window.HC = {
        store: { token: sessionStorage.getItem(TOKEN_KEY) || '', snap: null, cfg: null, wsOpen: false },
        pages: [],
        onUnauthorized: null
    };

    /* ── DOM / 格式化 ─────────────────────────────────────── */
    HC.q = function (sel, root) { return (root || document).querySelector(sel); };
    HC.qa = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
    HC.esc = function (s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    };
    HC.pad2 = function (n) { return (n < 10 ? '0' : '') + n; };
    HC.fmtClock = function (ms) { return ms ? new Date(ms).toLocaleTimeString('zh-CN', { hour12: false }) : '-'; };
    HC.fmtDateTime = function (ms) {
        if (!ms) return '-';
        var d = new Date(ms);
        return (d.getMonth() + 1) + '-' + HC.pad2(d.getDate()) + ' ' + HC.pad2(d.getHours()) + ':' + HC.pad2(d.getMinutes());
    };
    HC.phaseText = function (p) {
        return { before: '未开始', running: '进行中', frozen: '封榜中', ended: '已结束' }[p] || '未连接';
    };
    HC.phaseCls = function (p) { return p === 'running' ? 'green' : (p === 'frozen' || p === 'ended' ? 'amber' : ''); };
    HC.badge = function (text, cls) { return '<span class="badge ' + (cls || '') + '">' + HC.esc(text) + '</span>'; };
    HC.STATUS = {
        '-1': '封榜', 0: '等待', 1: 'AC', 2: 'WA', 3: 'TLE', 4: 'MLE', 5: 'OLE', 6: 'RE', 7: 'CE', 8: 'SE', 9: '取消', 10: '其他',
        11: 'Hack', 20: '评测中', 21: '编译中', 22: '抓取', 30: '忽略', 31: 'FE', 32: 'Hack+', 33: 'Hack-'
    };

    /* 只有内容真的变了才重画，避免日志/表格滚动位置被每次推送重置 */
    HC.changed = function (holder, key, value) {
        var s = JSON.stringify(value === undefined ? null : value);
        holder.__memo = holder.__memo || {};
        if (holder.__memo[key] === s) return false;
        holder.__memo[key] = s;
        return true;
    };

    /* ── 提示 ─────────────────────────────────────────────── */
    HC.setMsg = function (el, kind, text) {
        if (!el) return;
        el.className = 'msg' + (kind ? ' ' + kind : '');
        el.textContent = text || '';
    };
    HC.toast = function (text, kind) {
        var box = HC.q('#toasts');
        if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
        var t = document.createElement('div');
        t.className = 'toast ' + (kind || '');
        t.textContent = text;
        box.appendChild(t);
        setTimeout(function () { t.classList.add('out'); }, 2600);
        setTimeout(function () { t.remove(); }, 3000);
    };

    /* ── 令牌 / API ───────────────────────────────────────── */
    HC.setToken = function (t) {
        HC.store.token = t || '';
        if (t) sessionStorage.setItem(TOKEN_KEY, t); else sessionStorage.removeItem(TOKEN_KEY);
    };
    /* 统一返回 {ok, message, ...}；网络错误 / 非 JSON 也转成 ok:false，调用方不用再 catch */
    HC.api = function (path, opt) {
        opt = opt || {};
        // opt.raw：直接上传文件（Blob / File），否则 opt.body 按 JSON 发
        var headers = { 'Content-Type': opt.raw ? 'application/octet-stream' : 'application/json' };
        if (HC.store.token) headers['x-admin-token'] = HC.store.token;
        return fetch(path, { method: opt.method || 'GET', headers: headers, body: opt.raw || (opt.body ? JSON.stringify(opt.body) : undefined) })
            .then(function (r) {
                return r.json().catch(function () { return { ok: false, message: '服务端返回异常（HTTP ' + r.status + '）' }; })
                    .then(function (j) {
                        if (r.status === 403 && HC.onUnauthorized) HC.onUnauthorized(j && j.message);
                        if (j && j.ok === undefined && j.error) return { ok: false, message: j.error };
                        return j || { ok: false, message: '空响应' };
                    });
            })
            .catch(function (e) { return { ok: false, message: '连不上服务：' + String((e && e.message) || e) }; });
    };
    HC.loadConfig = function () {
        return HC.api('/api/config').then(function (j) { if (j.ok) HC.store.cfg = j; return j; });
    };

    /* ── 页面注册 ─────────────────────────────────────────── */
    HC.page = function (def) {
        HC.pages.push(def);
        HC.pages.sort(function (a, b) { return a.order - b.order; });
    };
    HC.findPage = function (path) {
        for (var i = 0; i < HC.pages.length; i++) if (HC.pages[i].path === path) return HC.pages[i];
        return HC.pages[0];
    };
})();
