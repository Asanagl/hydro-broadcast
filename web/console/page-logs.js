/* 日志：服务端事件 / 错误，最新在上 */
(function () {
    'use strict';
    var HC = window.HC, q = HC.q, esc = HC.esc;

    function rows(logs) {
        if (!logs.length) return '<div class="muted">暂无日志</div>';
        return logs.slice().reverse().map(function (l) {
            var cls = l.level === 'error' ? 'bad' : (l.level === 'warn' ? 'warn' : 'ok');
            return '<div class="rowline"><span class="dot ' + cls + '"></span><span class="mono muted w-clock">' + HC.fmtClock(l.t) + '</span>' +
                '<span class="grow">' + esc(l.msg) + '</span></div>';
        }).join('');
    }

    var page = {
        path: '/logs', label: '日志', icon: '≡', order: 60,
        mount: function (root) {
            root.innerHTML = HC.pageHead('日志', '登录、拉数失败、保存配置、滚榜就绪等服务端事件') +
                HC.paper('', '', { id: 'logList', cls: 'scroll tall' });
        },
        update: function (snap) {
            var logs = snap.logs || [];
            if (HC.changed(page, 'logs', logs)) q('#logList').innerHTML = rows(logs);
        }
    };
    HC.page(page);
})();
