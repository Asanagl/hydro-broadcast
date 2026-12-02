/* 多个页面共用的片段：判题机表、提交列表、访问地址、开赛准备清单 */
(function () {
    'use strict';
    var HC = window.HC, esc = HC.esc;

    /* 版式小件：页面标题、卡片 */
    HC.pageHead = function (title, sub) {
        return '<div class="page-title"><h2>' + esc(title) + '</h2>' + (sub ? '<span class="sub">' + esc(sub) + '</span>' : '') + '</div>';
    };
    HC.paper = function (title, body, opt) {
        opt = opt || {};
        return '<section class="paper' + (opt.cls ? ' ' + opt.cls : '') + '">' +
            (title ? '<div class="pt"><h3>' + esc(title) + '</h3>' + (opt.extra || '') + '</div>' : '') +
            '<div class="pb"' + (opt.id ? ' id="' + opt.id + '"' : '') + '>' + (body || '') + '</div></section>';
    };

    /* 判题机表。stats 是服务端归一化过的（normalizeMachines）；在线 = 在该类机器的上报周期内上报过，
       不用 Hydro 自带的 isOnline（它按 5 分钟算，而机器 20~30 分钟才上报一次） */
    HC.ago = function (ms, now) {
        if (!ms) return '-';
        var s = Math.max(0, Math.round(((now || Date.now()) - ms) / 1000));
        return s < 60 ? '刚刚' : s < 3600 ? Math.floor(s / 60) + ' 分钟前' : Math.floor(s / 3600) + ' 小时 ' + Math.floor(s % 3600 / 60) + ' 分前';
    };
    function pct(v) { return v == null ? '-' : v + '%'; }
    HC.machinesTable = function (stats, limit, now) {
        if (!stats || !stats.length) return '<div class="muted">OJ 没有上报任何判题机信息</div>';
        var rows = stats.slice(0, limit || 40).map(function (s) {
            var every = Math.round((s.reportEverySec || 0) / 60);
            var st = s.online ? HC.badge('上报正常', 'green')
                : '<span title="超过 ' + (every + 5) + ' 分钟没有上报（这类机器每 ' + every + ' 分钟上报一次）">' + HC.badge('久未上报', 'red') + '</span>';
            return '<tr><td><div>' + esc(s.kind || '') + '</div><div class="mono muted small">' + esc(s.mid || '') + '</div></td>' +
                '<td>' + esc(s.cpu || '-') + (s.cores ? ' <span class="muted small">' + esc(s.cores) + ' 核</span>' : '') + '</td>' +
                '<td class="mono">' + pct(s.cpuPct) + '</td><td class="mono">' + pct(s.memPct) + '</td>' +
                '<td class="mono">' + (s.temp == null ? '-' : esc(s.temp) + '°C') + '</td>' +
                '<td class="mono">' + esc(HC.ago(s.updateAt, now)) + '</td><td>' + st + '</td></tr>';
        }).join('');
        return '<table><tr><th>机器</th><th>CPU</th><th>CPU 占用</th><th>内存</th><th>温度</th><th>上次上报</th><th>状态</th></tr>' + rows + '</table>' +
            '<div class="hint mt">占用 / 温度是机器上次上报时的数值（每 20~30 分钟一次），不是实时的。判题是否在正常进行，看上面的「评测」一行。</div>';
    };
    /* 评测积压：来自最近提交里还在等 / 在评的记录（服务端 judgeHealth） */
    HC.judgeState = function (snap) {
        var j = snap && snap.machines && snap.machines.judge;
        if (!j) return { state: 'idle', short: '-', text: '没有提交记录（MOD 未登录或还没开赛），无法判断评测是否在进行' };
        // 按分钟显示：秒数每次推送都变，会让整块表格每 2 秒重画一次
        var wait = j.oldestWaitSec >= 60 ? Math.floor(j.oldestWaitSec / 60) + ' 分钟' : '不到 1 分钟';
        if (j.slow) return { state: 'warn', short: '积压', text: j.waiting + ' 条提交在等评测，最早的已等 ' + wait + '：评测机可能没在工作' };
        if (j.waiting) return { state: 'ok', short: '评测中 ' + j.waiting, text: j.waiting + ' 条提交正在评测（最早的等了 ' + wait + '）' };
        return { state: 'ok', short: '正常', text: '没有等待评测的提交' };
    };
    /* 判题机区块的重画指纹：只含会改变显示的东西（按分钟） */
    HC.machinesSig = function (snap) {
        var m = snap.machines || {}, j = m.judge;
        return [m.stats, j && [j.waiting, j.slow, Math.floor(j.oldestWaitSec / 60)], Math.floor((snap.now || 0) / 60000)];
    };
    HC.judgeLine = function (snap) {
        var js = HC.judgeState(snap), cls = { ok: 'green', warn: 'red', idle: '' }[js.state];
        return '<div class="rowline"><b>评测</b>' + HC.badge(js.short, cls) + '<span class="grow">' + esc(js.text) + '</span></div>';
    };

    function stCls(st) { return st === 1 ? 'ok' : (HC.isJudging(st) || st === -1 ? 'wait' : 'bad'); }
    HC.isJudging = function (st) { return st === 0 || st === 20 || st === 21 || st === 22; };
    HC.queueList = function (rdocs, udict, limit) {
        if (!rdocs || !rdocs.length) return '<div class="muted">暂无提交</div>';
        return rdocs.slice(0, limit || 40).map(function (r) {
            var u = (udict || {})[r.uid] || {};
            return '<div class="rowline' + (HC.isJudging(r.status) ? ' hl' : '') + '"><span class="dot ' + stCls(r.status) + '"></span>' +
                '<span class="mono w-status">' + esc(HC.STATUS[r.status] || r.status) + '</span>' +
                '<span class="grow ellipsis">' + esc(u.displayName || u.uname || r.uid) + '</span>' +
                '<span class="mono muted">P' + esc(r.pid) + ' · ' + Math.round(r.time || 0) + 'ms</span></div>';
        }).join('');
    };

    HC.accessList = function (urls) {
        if (!urls || !urls.length) return '<div class="muted">-</div>';
        return urls.map(function (u) {
            return '<div class="rowline"><span class="muted w-iface">' + esc(u.iface) + '</span>' +
                '<a class="mono" href="' + esc(u.url) + '" target="_blank">' + esc(u.url) + '</a></div>';
        }).join('');
    };

    /* 开赛准备清单：state = ok | warn | bad | idle，fix 是"去处理"的路由 */
    HC.readiness = function (snap, cfg) {
        snap = snap || {}; cfg = cfg || {};
        var c = cfg.config || {}, m = snap.model;
        var configured = !!(c.baseUrl && c.contestId);
        var items = [];
        items.push(configured
            ? { state: 'ok', title: '已接入比赛', detail: c.baseUrl + (c.domain ? ' · 域 ' + c.domain : '') + ' · ' + c.contestId }
            : { state: 'bad', title: '还没接入比赛', detail: '填 OJ 地址和比赛 ID（可直接粘贴比赛链接）', fix: '/settings' });
        if (configured) {
            items.push(m && !snap.error
                ? { state: 'ok', title: '比赛数据正常', detail: m.name + ' · ' + m.teamList.length + ' 队 / ' + m.problems.length + ' 题 · ' + HC.phaseText(m.phase) }
                : { state: 'bad', title: '比赛数据拉取失败', detail: snap.error || '等待第一次拉取…', fix: '/settings' });
        }
        var js = HC.judgeState(snap);
        if (configured && js.state === 'warn') items.push({ state: 'warn', title: '判题可能卡住', detail: js.text, fix: '/monitor' });
        var loggedIn = snap.login === '已登录';
        items.push(loggedIn
            ? { state: 'ok', title: 'MOD 账号已登录', detail: c.username || '' }
            : { state: 'warn', title: 'MOD 账号未登录', detail: (snap.login || '未配置账号') + '（滚榜和大屏的判题队列需要；赛时榜单不受影响）', fix: '/settings' });
        items.push(cfg.adminPasswordIsDefault
            ? { state: 'warn', title: '管理员密码还是默认的 admin', detail: '同一内网的人都能登录控制台，建议改掉', fix: '/settings' }
            : { state: 'ok', title: '管理员密码已修改', detail: '' });
        var ended = m && m.phase === 'ended';
        if (snap.hasResolver) items.push({ state: 'ok', title: '滚榜数据已就绪', detail: '打开 /resolver 即可开始' });
        else items.push({ state: ended ? 'warn' : 'idle', title: '滚榜数据未拉取', detail: snap.resolverError || '比赛结束后在「滚榜」页点「拉取滚榜数据」', fix: '/resolver' });
        return items;
    };
    HC.checklist = function (items) {
        var icon = { ok: '✓', warn: '!', bad: '✕', idle: '·' };
        return '<div class="checklist">' + items.map(function (it) {
            return '<div class="ck ' + it.state + '"><span class="ck-ic">' + icon[it.state] + '</span>' +
                '<div class="grow"><div class="ck-t">' + esc(it.title) + '</div>' + (it.detail ? '<div class="ck-d">' + esc(it.detail) + '</div>' : '') + '</div>' +
                (it.fix ? '<a class="btn small" href="#' + it.fix + '">去处理</a>' : '') + '</div>';
        }).join('') + '</div>';
    };
})();
