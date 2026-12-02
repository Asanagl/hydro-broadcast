/* 判题：判题机性能 + 最近提交 */
(function () {
    'use strict';
    var HC = window.HC, q = HC.q;

    var page = {
        path: '/monitor', label: '判题', icon: '🖥', order: 40,
        mount: function (root) {
            root.innerHTML = HC.pageHead('判题监控', '评测是否在走 / 判题机上报 / 最近提交（等待、评测中会高亮）') +
                HC.paper('判题机', '', { id: 'monMachines' }) +
                HC.paper('最近提交', '', { id: 'monQueue', cls: 'mt scroll tall' });
        },
        update: function (snap) {
            var stats = (snap.machines && snap.machines.stats) || [];
            if (HC.changed(page, 'mach', HC.machinesSig(snap)))
                q('#monMachines').innerHTML = HC.judgeLine(snap) + HC.machinesTable(stats, 40, snap.now);
            var rec = snap.records || {};
            if (HC.changed(page, 'rec', rec.rdocs)) q('#monQueue').innerHTML = HC.queueList(rec.rdocs, rec.udict, 80);
        }
    };
    HC.page(page);
})();
