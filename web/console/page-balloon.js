/* 气球：一血生成送气球任务，可标记送达 / 撤销 */
(function () {
    'use strict';
    var HC = window.HC, q = HC.q, esc = HC.esc;
    var onlyTodo = false;

    function table(list) {
        if (!list.length) return '<div class="muted">' + (onlyTodo ? '没有待送达的气球' : '还没有气球任务（有队伍首次通过某题时自动生成）') + '</div>';
        return '<table><tr><th>题目</th><th>队伍</th><th>通过时间</th><th>状态</th><th></th></tr>' + list.map(function (b) {
            return '<tr><td class="mono">' + esc(b.problem) + '</td><td>' + esc(b.team) + '</td>' +
                '<td class="mono">' + Number(b.time || 0) + ' min</td>' +
                '<td>' + (b.done ? HC.badge('已送达', 'green') : HC.badge('待送达', 'amber')) + '</td>' +
                '<td><button class="btn small" data-key="' + esc(b.key) + '" data-done="' + (b.done ? '0' : '1') + '">' + (b.done ? '撤销' : '标记送达') + '</button></td></tr>';
        }).join('') + '</table>';
    }
    function render(snap) {
        var all = snap.balloons || [];
        var list = onlyTodo ? all.filter(function (b) { return !b.done; }) : all;
        q('#balCount').textContent = '待送达 ' + all.filter(function (b) { return !b.done; }).length + ' / 共 ' + all.length;
        q('#balTable').innerHTML = table(list);
    }
    function onClick(e) {
        var btn = e.target.closest('button[data-key]');
        if (!btn) return;
        btn.disabled = true;
        HC.api('/api/balloons', { method: 'POST', body: { key: btn.getAttribute('data-key'), done: btn.getAttribute('data-done') === '1' } })
            .then(function (r) {
                if (!r.ok) { btn.disabled = false; HC.toast(r.message || '操作失败', 'err'); return; }
                HC.store.snap.balloons = r.balloons;   // 先本地刷新，WebSocket 推送随后也会到
                if (q('#balTable')) render(HC.store.snap);
            });
    }

    var page = {
        path: '/balloon', label: '气球', icon: '🎈', order: 30,
        mount: function (root) {
            root.innerHTML = HC.pageHead('气球任务', '首次通过某题 → 生成送气球任务') +
                HC.paper('任务列表', '<div id="balTable"></div>', {
                    extra: '<span class="muted small" id="balCount"></span><button class="btn small push" id="btnOnlyTodo"></button>'
                });
            var t = q('#btnOnlyTodo');
            t.textContent = onlyTodo ? '显示全部' : '只看待送达';
            t.addEventListener('click', function () {
                onlyTodo = !onlyTodo;
                t.textContent = onlyTodo ? '显示全部' : '只看待送达';
                if (HC.store.snap) render(HC.store.snap);
            });
            q('#balTable').addEventListener('click', onClick);
        },
        update: function (snap) {
            if (HC.changed(page, 'bal', snap.balloons)) render(snap);
        }
    };
    HC.page(page);
})();
