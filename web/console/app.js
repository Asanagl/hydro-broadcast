/* 控制台外壳：登录、Header、hash 路由、实时快照分发（最后加载） */
(function () {
    'use strict';
    var HC = window.HC, q = HC.q, esc = HC.esc, store = HC.store;
    var shell = null;          // 外壳 DOM 是否已建
    var current = null;        // 当前页面定义
    var liveStarted = false;

    /* ── 登录 ─────────────────────────────────────────────── */
    function renderLogin(reason) {
        shell = null; current = null;
        document.body.innerHTML =
            '<div class="loginwrap"><form class="logincard" id="loginForm">' +
            '<div class="brand"><div class="logo">H</div><h1>Hydro 大屏 · 控制台</h1></div>' +
            '<p>首次使用默认密码是 <span class="tag">admin</span>，登录后可在「设置」里修改。</p>' +
            '<label for="pw">管理员密码</label><input id="pw" type="password" autocomplete="current-password" required />' +
            '<button class="btn primary block" type="submit">登录</button>' +
            '<div class="msg err" id="loginMsg">' + esc(reason || '') + '</div>' +
            '<div class="links"><a href="/screen" target="_blank">打开大屏</a><a href="/resolver" target="_blank">打开滚榜</a></div>' +
            '</form></div>';
        q('#loginForm').addEventListener('submit', function (e) {
            e.preventDefault();
            var msg = q('#loginMsg');
            HC.setMsg(msg, '', '登录中…');
            HC.api('/api/admin/login', { method: 'POST', body: { password: q('#pw').value } }).then(function (j) {
                if (j.ok) { HC.setToken(j.token); start(); }
                else HC.setMsg(msg, 'err', j.message || '登录失败');
            });
        });
        q('#pw').focus();
    }
    HC.onUnauthorized = function (message) {
        if (!store.token) return;
        HC.setToken('');
        renderLogin(message || '登录已失效，请重新登录');
    };

    /* ── 外壳 ─────────────────────────────────────────────── */
    function buildShell() {
        document.body.innerHTML =
            '<div class="app"><header class="hd">' +
            '<a class="brand" href="#/"><div class="logo">H</div><div class="title">Hydro Broadcast</div></a>' +
            '<div class="contest" id="hdContest"></div>' +
            '<nav id="hdNav">' + HC.pages.map(function (p) {
                return '<a href="#' + p.path + '" data-path="' + p.path + '"><span class="i">' + p.icon + '</span><span class="t">' + esc(p.label) + '</span></a>';
            }).join('') + '</nav>' +
            '<div class="right"><span class="badge" id="hdLive"></span><span class="badge" id="hdData"></span>' +
            '<span class="badge" id="hdPhase"></span><button class="btn small" id="logoutBtn">退出</button></div>' +
            '</header><main class="main" id="main"></main></div>';
        q('#logoutBtn').addEventListener('click', function () { HC.setToken(''); renderLogin(); });
        shell = true;
    }
    function renderHeader() {
        if (!shell) return;
        var snap = store.snap || {}, m = snap.model;
        q('#hdContest').textContent = m ? m.name : '';
        setBadge('#hdLive', store.wsOpen ? '实时' : '重连中', store.wsOpen ? 'green' : 'red', '与本服务的 WebSocket 连接');
        setBadge('#hdData', snap.error ? '数据异常' : (m ? '数据正常' : '等待数据'), snap.error ? 'red' : (m ? 'green' : ''), snap.error || '');
        setBadge('#hdPhase', HC.phaseText(m && m.phase), HC.phaseCls(m && m.phase), '比赛阶段');
        HC.qa('#hdNav a').forEach(function (a) { a.classList.toggle('on', current && a.getAttribute('data-path') === current.path); });
    }
    function setBadge(sel, text, cls, title) {
        var el = q(sel);
        el.textContent = text; el.className = 'badge ' + (cls || ''); el.title = title || '';
    }

    /* ── 路由：切页时才 mount，快照只触发 update ───────────── */
    function hashPath() { return String(location.hash || '').replace(/^#/, '') || '/'; }
    function route() {
        if (!shell) return;
        var page = HC.findPage(hashPath());
        if (page !== current) {
            current = page;
            var main = q('#main');
            main.innerHTML = '';
            page.__memo = {};   // 新 DOM 上必须全量画一次
            page.mount(main);
            document.title = page.label + ' · Hydro 控制台';
        }
        renderHeader();
        if (store.snap && current.update) current.update(store.snap);
    }
    function onSnap(snap) {
        store.snap = snap;
        if (!shell) return;
        renderHeader();
        if (current && current.update) current.update(snap);
    }
    HC.refreshSnapshot = function () {
        return HC.api('/api/snapshot').then(function (snap) { if (snap && snap.type === 'snapshot') onSnap(snap); });
    };

    /* ── 启动 ─────────────────────────────────────────────── */
    function startLive() {
        if (liveStarted || !window.connectLive) return;
        liveStarted = true;
        window.connectLive(onSnap, function (s) { store.wsOpen = s === 'open'; renderHeader(); });
    }
    function start() {
        buildShell();
        startLive();
        HC.loadConfig().then(function (j) {
            // 首次使用（还没接入比赛）直接进设置页
            var c = (j && j.config) || {};
            if (j.ok && !c.contestId && hashPath() === '/') location.hash = '#/settings';
            else route();
        });
        route();
        HC.refreshSnapshot();
    }
    function boot() {
        if (!store.token) { renderLogin(); return; }
        HC.api('/api/admin/check').then(function (j) {
            if (j.ok) start();
            else { HC.setToken(''); renderLogin(j.message && !/^连不上/.test(j.message) ? '' : j.message); }
        });
    }
    window.addEventListener('hashchange', route);
    boot();
})();
