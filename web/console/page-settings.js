/* 设置：只要三样东西 —— OJ 地址、比赛 ID、MOD 账号；其余放在「高级」里，默认值即可用 */
(function () {
    'use strict';
    var HC = window.HC, q = HC.q, esc = HC.esc;
    var filled = false;   // 表单只在进入页面时用服务端配置填一次，之后不再覆盖用户输入

    /* 与服务端 parseOjAddress 保持一致，只用于即时提示（真正的解析以服务端为准） */
    function parseOj(raw) {
        var s = String(raw || '').trim();
        if (s && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
        var m = /^(https?:\/\/[^\s/?#]+)(\/[^?#]*)?/i.exec(s);
        if (!m) return null;
        var d = /\/d\/([^/]+)/.exec(m[2] || ''), c = /\/contest\/([0-9a-z]+)/i.exec(m[2] || '');
        return { baseUrl: m[1], domain: d ? d[1] : '', contestId: c ? c[1] : '' };
    }
    function field(id, label, attrs, hint) {
        return '<div class="field"><label for="' + id + '">' + label + '</label><input id="' + id + '" ' + (attrs || '') + ' />' +
            (hint ? '<div class="hint" id="' + id + 'Hint">' + hint + '</div>' : '') + '</div>';
    }
    function connForm() {
        return '<form id="connForm" autocomplete="off">' +
            field('baseUrl', '① Hydro OJ 地址', 'placeholder="https://oj.example.com" required', '在哪个域办的比赛就带上 /d/域ID；也可以直接粘贴比赛链接，会自动填比赛 ID') +
            field('contestId', '② 比赛 ID', 'class="mono" placeholder="比赛链接 /contest/ 后面那一串" required') +
            '<div class="formrow">' + field('username', '③ MOD 账号', 'autocomplete="off" placeholder="比赛管理员账号"') +
            field('password', 'MOD 密码', 'type="password" autocomplete="new-password"') + '</div>' +
            '<div class="hint">MOD 账号用于滚榜（拉取封榜后的提交）和大屏的判题队列；不填时赛时榜单等其余场景照常。账号密码只保存在本机 data/config.json。</div>' +
            '<div class="actions mt"><button class="btn primary" type="submit">保存并连接</button>' +
            '<button class="btn" type="button" id="btnTest">测试连通性</button></div>' +
            '<div class="msg" id="connMsg"></div><div id="testResult"></div></form>';
    }
    function adminForm() {
        return '<form id="adminForm" autocomplete="off"><div class="formrow">' +
            field('newPw', '新管理员密码', 'type="password" autocomplete="new-password" minlength="4" required') +
            field('newPw2', '再输一遍', 'type="password" autocomplete="new-password" minlength="4" required') + '</div>' +
            '<div class="actions mt"><button class="btn" type="submit">修改密码</button></div><div class="msg" id="adminMsg"></div></form>';
    }
    function advForm() {
        return '<details class="adv"><summary>高级设置（一般不用改）</summary><form id="advForm"><div class="formrow">' +
            field('pollInterval', '轮询间隔（毫秒）', 'type="number" min="500" max="600000" step="100" class="mono"') +
            field('port', '监听端口（重启后生效）', 'type="number" min="1" max="65535" class="mono"') + '</div>' +
            field('publicUrl', '公网 / 域名地址（可选，只用于展示分享）', 'placeholder="https://example.com"') +
            '<div class="actions mt"><button class="btn" type="submit">保存高级设置</button></div><div class="msg" id="advMsg"></div></form></details>';
    }

    function fill(cfg) {
        var c = cfg.config || {};
        q('#baseUrl').value = c.baseUrl ? c.baseUrl + (c.domain ? '/d/' + c.domain : '') : '';
        q('#contestId').value = c.contestId || '';
        q('#username').value = c.username || '';
        q('#password').placeholder = cfg.hasPassword ? '已保存，不改就留空' : '';
        q('#pollInterval').value = c.pollInterval || 2000;
        q('#port').value = c.port || 8770;
        q('#publicUrl').value = c.publicUrl || '';
        filled = true;
        onAddressInput();
    }
    function onAddressInput() {
        var a = parseOj(q('#baseUrl').value), hint = q('#baseUrlHint');
        if (a && a.contestId) q('#contestId').value = a.contestId;
        if (!q('#baseUrl').value.trim()) return;
        hint.className = 'hint' + (a ? '' : ' err');
        hint.textContent = a ? ('站点 ' + a.baseUrl + ' · ' + (a.domain ? '域 ' + decodeSafe(a.domain) : '默认域')) : '地址格式不对，例如 https://oj.example.com';
    }
    function decodeSafe(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }
    function afterSave(r) {
        if (r.token) HC.setToken(r.token);
        if (r.config) HC.store.cfg = r;
        HC.refreshSnapshot();
    }
    function submit(body, msgSel, okText) {
        var msg = q(msgSel);
        HC.setMsg(msg, '', '保存中…');
        return HC.api('/api/config', { method: 'POST', body: body }).then(function (r) {
            if (!msg.isConnected) HC.toast(r.ok ? '设置已保存' : (r.message || '保存失败'), r.ok ? '' : 'err');
            HC.setMsg(msg, r.ok ? 'ok' : 'err', r.ok ? (okText || r.message || '已保存') : (r.message || '保存失败'));
            if (r.ok) afterSave(r);
            return r;
        });
    }

    function bindConn() {
        q('#baseUrl').addEventListener('input', onAddressInput);
        q('#connForm').addEventListener('submit', function (e) {
            e.preventDefault();
            if (!parseOj(q('#baseUrl').value)) { HC.setMsg(q('#connMsg'), 'err', 'OJ 地址格式不对，例如 https://oj.example.com'); return; }
            var body = { baseUrl: q('#baseUrl').value.trim(), contestId: q('#contestId').value.trim(), username: q('#username').value.trim() };
            if (q('#password').value) body.password = q('#password').value;
            var form = q('#connForm');
            submit(body, '#connMsg').then(function (r) {
                if (!r.ok || !form.isConnected) return;   // 保存期间切走了页面就不回填
                var c = r.config || {};   // 回填服务端规范化后的地址（粘贴的比赛链接会变成站点 + 域）
                q('#baseUrl').value = c.baseUrl + (c.domain ? '/d/' + c.domain : '');
                q('#contestId').value = c.contestId || '';
                q('#password').value = '';
                if (r.hasPassword) q('#password').placeholder = '已保存，不改就留空';
            });
        });
        q('#btnTest').addEventListener('click', function () {
            var msg = q('#connMsg'), out = q('#testResult');
            HC.setMsg(msg, '', '测试中…（用已保存的配置）'); out.innerHTML = '';
            HC.api('/api/test', { method: 'POST' }).then(function (r) {
                if (!r.results) { HC.setMsg(msg, 'err', r.message || '测试失败'); return; }
                HC.setMsg(msg, r.ok ? 'ok' : 'err', r.ok ? '全部通过' : '有未通过的项目，见下方');
                out.innerHTML = HC.checklist(r.results.map(function (x) { return { state: x.ok ? 'ok' : 'bad', title: x.step, detail: x.detail }; }));
            });
        });
    }
    function bindAdmin() {
        q('#adminForm').addEventListener('submit', function (e) {
            e.preventDefault();
            var a = q('#newPw').value, b = q('#newPw2').value;
            if (a.trim().length < 4) { HC.setMsg(q('#adminMsg'), 'err', '至少 4 位'); return; }
            if (a !== b) { HC.setMsg(q('#adminMsg'), 'err', '两次输入不一致'); return; }
            var form = q('#adminForm');
            submit({ adminPassword: a }, '#adminMsg', '已修改，其他已登录的控制台需要用新密码重新登录').then(function (r) {
                if (r.ok && form.isConnected) { q('#newPw').value = ''; q('#newPw2').value = ''; }
            });
        });
    }
    function bindAdv() {
        q('#advForm').addEventListener('submit', function (e) {
            e.preventDefault();
            var poll = Number(q('#pollInterval').value), port = Number(q('#port').value);
            if (!(poll >= 500 && poll <= 600000)) { HC.setMsg(q('#advMsg'), 'err', '轮询间隔要在 500–600000 之间'); return; }
            if (!(port >= 1 && port <= 65535)) { HC.setMsg(q('#advMsg'), 'err', '端口要在 1–65535 之间'); return; }
            submit({ pollInterval: poll, port: port, publicUrl: q('#publicUrl').value.trim() }, '#advMsg');
        });
    }

    var page = {
        path: '/settings', label: '设置', icon: '⚙', order: 70,
        mount: function (root) {
            filled = false;
            root.innerHTML = HC.pageHead('设置', '填好 OJ 地址、比赛 ID、MOD 账号就能用') +
                '<div class="grid g2"><div>' + HC.paper('接入比赛', connForm()) + '</div>' +
                '<div>' + HC.paper('当前状态', '', { id: 'setCheck' }) +
                HC.paper('管理员密码', adminForm(), { cls: 'mt' }) + '<div class="mt">' + advForm() + '</div></div></div>';
            bindConn(); bindAdmin(); bindAdv();
            if (HC.store.cfg) fill(HC.store.cfg);
            else HC.loadConfig().then(function (j) { if (j.ok && !filled && q('#connForm')) fill(j); });
        },
        update: function (snap) {
            if (!filled && HC.store.cfg) fill(HC.store.cfg);
            var items = HC.readiness(snap, HC.store.cfg);
            if (HC.changed(page, 'check', items)) q('#setCheck').innerHTML = HC.checklist(items);
        }
    };
    HC.page(page);
})();
