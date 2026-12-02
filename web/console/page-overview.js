/* 总览：开赛准备清单 + 快捷入口 + 各模块概况 */
(function () {
    'use strict';
    var HC = window.HC, q = HC.q, esc = HC.esc;
    function actions() {
        return '<div class="actions">' +
            '<a class="btn primary" href="/screen" target="_blank">打开赛时大屏</a>' +
            '<a class="btn" href="#/presentation">投到副屏</a>' +
            '<a class="btn" href="/resolver" target="_blank">打开滚榜</a>' +
            '</div><div class="muted small" style="margin-top:10px">大屏打开后按 F11 全屏；其他机器访问见「大屏」页的访问地址。</div>';
    }
    function counts(snap) {
        var m = snap.model, out = { teams: 0, problems: 0, ac: 0 };
        if (!m) return out;
        out.teams = m.teamList.length; out.problems = m.problems.length;
        m.teamList.forEach(function (t) {
            m.problems.forEach(function (p) { var c = t.probs[p.id]; if (c && c.status === 'ac') out.ac++; });
        });
        return out;
    }
    function modCard(icon, cls, title, metrics, href) {
        return '<a class="mod ' + cls + '" href="#' + href + '"><div class="ic">' + icon + '</div><div class="bd"><div class="name">' + title + '</div>' +
            metrics.map(function (x) { return '<div class="metric"><span>' + x[0] + '</span><b>' + esc(x[1]) + '</b></div>'; }).join('') +
            '</div></a>';
    }
    function modules(snap) {
        var c = counts(snap);
        var stats = (snap.machines && snap.machines.stats) || [];
        var online = stats.filter(function (s) { return s.online; }).length;
        var bal = snap.balloons || [];
        var balTodo = bal.filter(function (b) { return !b.done; }).length;
        return modCard('▦', 'c-blue', '比赛', [['队伍', c.teams], ['题目', c.problems], ['通过格', c.ac]], '/') +
            modCard('🖥', 'c-teal', '判题', [['评测', HC.judgeState(snap).short], ['上报正常', online + '/' + stats.length]], '/monitor') +
            modCard('🎈', 'c-orange', '气球', [['待送达', balTodo], ['总数', bal.length]], '/balloon') +
            modCard('🏁', 'c-violet', '滚榜', [['数据', snap.hasResolver ? '就绪' : '未就绪']], '/resolver');
    }

    var page = {
        path: '/', label: '总览', icon: '▦', order: 10,
        mount: function (root) {
            root.innerHTML = HC.pageHead('总览', '开赛前把左边清单都变成 ✓ 即可') +
                '<div class="grid g2">' + HC.paper('开赛准备', '', { id: 'ovCheck' }) + HC.paper('快捷入口', actions()) + '</div>' +
                '<div class="grid g4 mt" id="ovMods"></div>' +
                '<div class="grid g2 mt">' + HC.paper('判题机', '', { id: 'ovMachines' }) + HC.paper('最近提交', '', { id: 'ovQueue', cls: 'scroll' }) + '</div>';
        },
        update: function (snap) {
            var items = HC.readiness(snap, HC.store.cfg);
            if (HC.changed(page, 'check', items)) q('#ovCheck').innerHTML = HC.checklist(items);
            q('#ovMods').innerHTML = modules(snap);
            var stats = (snap.machines && snap.machines.stats) || [];
            if (HC.changed(page, 'mach', HC.machinesSig(snap)))   // 「N 分钟前」按分钟刷新
                q('#ovMachines').innerHTML = HC.judgeLine(snap) + HC.machinesTable(stats, 6, snap.now);
            var rec = snap.records || {};
            if (HC.changed(page, 'rec', rec.rdocs)) q('#ovQueue').innerHTML = HC.queueList(rec.rdocs, rec.udict, 14);
        }
    };
    HC.page(page);
})();
