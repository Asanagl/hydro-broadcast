/* 滚榜：比赛结束后拉取解封数据（需 MOD 登录）或导入 CDP 文件、奖项数量 */
(function () {
    'use strict';
    var HC = window.HC, q = HC.q, esc = HC.esc;
    var awardsFilled = false;

    function status(snap) {
        var m = snap.model, ended = m && m.phase === 'ended';
        var loggedIn = snap.login === '已登录';
        return '<div class="kv">' +
            '<b>比赛阶段</b><span>' + HC.badge(HC.phaseText(m && m.phase), HC.phaseCls(m && m.phase)) + (m && !ended ? ' <span class="muted small">结束后才能拉取</span>' : '') + '</span>' +
            '<b>MOD 登录</b><span>' + (loggedIn ? HC.badge('已登录', 'green') : HC.badge('未登录', 'red') + ' <a href="#/settings">去设置</a>') + '</span>' +
            '<b>滚榜数据</b><span>' + (snap.hasResolver ? HC.badge('已就绪', 'green') + sourceText(snap.resolverSource) : HC.badge('未拉取', 'amber')) + '</span>' +
            (snap.resolverError ? '<b>上次错误</b><span class="err">' + esc(snap.resolverError) + '</span>' : '') +
            '</div>';
    }
    function sourceText(src) {
        var t = src === 'cdp-import' ? '导入的 CDP 文件' : src === 'cdp' ? '从 OJ 下载' : '';
        return t ? ' <span class="muted small">' + t + '</span>' : '';
    }
    /* 离线导入：选 Hydro 导出的榜单 CDP zip，原样上传给服务端解析 */
    function importZip() {
        var input = q('#cdpFile'), btn = q('#btnImport'), msg = q('#importMsg');
        var f = input.files && input.files[0];
        if (!f) { HC.setMsg(msg, 'err', '先选择一个 .zip 文件'); return; }
        if (f.size > 200 * 1024 * 1024) { HC.setMsg(msg, 'err', '文件超过 200MB'); return; }
        btn.disabled = true;
        HC.setMsg(msg, '', '正在上传并解析 ' + f.name + '…');
        HC.api('/api/resolver/import', { method: 'POST', raw: f }).then(function (r) {
            btn.disabled = false;
            if (r.ok) HC.setMsg(msg, 'ok', '已导入：' + r.summary + '。点「打开滚榜页」开始（已打开的滚榜页请点「重置」重新载入）。');
            else HC.setMsg(msg, 'err', '导入失败：' + (r.message || ''));
            HC.refreshSnapshot();
        });
    }
    /* 滚榜默认照片：定名次卡片背景的兜底图 */
    var PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    function photoView(ver) {
        q('#btnPhotoDel').disabled = !ver;
        return ver ? '<img class="photo-preview" src="/api/resolver/photo?v=' + encodeURIComponent(ver) + '" alt="滚榜默认照片" />'
            : '<span class="muted">未设置：没有照片的队伍用头像虚化做背景</span>';
    }
    function uploadPhoto() {
        var f = q('#photoFile').files && q('#photoFile').files[0], msg = q('#photoMsg');
        if (!f) { HC.setMsg(msg, 'err', '先选择一张图片'); return; }
        if (PHOTO_TYPES.indexOf(f.type) < 0) { HC.setMsg(msg, 'err', '只支持 PNG / JPG / WebP / GIF'); return; }
        if (f.size > 8 * 1024 * 1024) { HC.setMsg(msg, 'err', '图片超过 8MB'); return; }
        q('#btnPhoto').disabled = true;
        HC.setMsg(msg, '', '正在上传…');
        HC.api('/api/resolver/photo', { method: 'POST', raw: f }).then(function (r) {
            q('#btnPhoto').disabled = false;
            HC.setMsg(msg, r.ok ? 'ok' : 'err', r.ok ? '已设置，已打开的滚榜页会自动用上' : ('上传失败：' + (r.message || '')));
            HC.refreshSnapshot();
        });
    }
    function deletePhoto() {
        if (!window.confirm('删除滚榜默认照片？')) return;
        HC.api('/api/resolver/photo', { method: 'DELETE' }).then(function (r) {
            HC.setMsg(q('#photoMsg'), r.ok ? 'ok' : 'err', r.ok ? '已删除' : ('删除失败：' + (r.message || '')));
            HC.refreshSnapshot();
        });
    }
    function prepare() {
        var btn = q('#btnPrepare'), msg = q('#resolverMsg');
        btn.disabled = true;
        HC.setMsg(msg, '', '正在拉取解封数据…');
        HC.api('/api/resolver?refresh=1').then(function (r) {
            btn.disabled = false;
            if (r.ok) HC.setMsg(msg, 'ok', '已就绪：' + r.model.teamList.length + ' 队 / ' + r.model.problems.length + ' 题。点「打开滚榜页」开始，空格键逐步揭晓。');
            else HC.setMsg(msg, 'err', '拉取失败：' + (r.message || ''));
            HC.refreshSnapshot();
        });
    }
    function readAward(id) {
        var v = q('#' + id).value.trim();
        return /^\d{1,4}$/.test(v) ? Number(v) : NaN;
    }
    function saveAwards(e) {
        e.preventDefault();
        var a = { gold: readAward('gold'), silver: readAward('silver'), bronze: readAward('bronze') };
        var msg = q('#awardsMsg');
        if (isNaN(a.gold) || isNaN(a.silver) || isNaN(a.bronze)) { HC.setMsg(msg, 'err', '奖项数量要填 0 或正整数'); return; }
        HC.api('/api/awards', { method: 'POST', body: a }).then(function (r) {
            HC.setMsg(msg, r.ok ? 'ok' : 'err', r.ok ? ('已保存：金 ' + r.awards.gold + ' / 银 ' + r.awards.silver + ' / 铜 ' + r.awards.bronze) : (r.message || '保存失败'));
        });
    }
    function fillAwards(aw) {
        ['gold', 'silver', 'bronze'].forEach(function (k) { q('#' + k).value = aw && aw[k] != null ? aw[k] : ''; });
        awardsFilled = true;
    }
    function awardsForm() {
        function f(id, label) { return '<div class="field"><label for="' + id + '">' + label + '</label><input id="' + id + '" class="mono" inputmode="numeric" /></div>'; }
        return '<form id="awardsForm"><div class="formrow">' + f('gold', '金牌') + f('silver', '银牌') + f('bronze', '铜牌') + '</div>' +
            '<div class="actions mt"><button class="btn" type="submit">保存奖项</button></div><div class="msg" id="awardsMsg"></div></form>';
    }

    var page = {
        path: '/resolver', label: '滚榜', icon: '🏁', order: 50,
        mount: function (root) {
            awardsFilled = false;
            root.innerHTML = HC.pageHead('滚榜', '比赛结束 → 拉取滚榜数据 → 打开滚榜页') +
                '<div class="grid g2">' +
                HC.paper('滚榜数据', '<div id="resolverStatus"></div>' +
                    '<div class="actions mt"><button class="btn primary" id="btnPrepare">拉取滚榜数据</button>' +
                    '<a class="btn" href="/resolver" target="_blank">打开滚榜页</a></div><div class="msg" id="resolverMsg"></div>') +
                HC.paper('奖项数量', awardsForm()) +
                HC.paper('离线导入 CDP', '<div class="hint">没有网络、或想回放往届比赛时：用有 MOD 权限的账号在浏览器打开「比赛链接/scoreboard/cdp」下载 zip，在这里导入（会替换当前的滚榜数据）。</div>' +
                    '<div class="actions mt"><input type="file" id="cdpFile" accept=".zip,application/zip" />' +
                    '<button class="btn" id="btnImport">导入</button></div><div class="msg" id="importMsg"></div>') +
                HC.paper('滚榜默认照片', '<div class="hint">定名次全屏卡片的背景：队伍没有照片、照片打不开或太小（宽不足 480px）时用这张。建议横版 1920×1080，PNG / JPG / WebP，不超过 8MB。</div>' +
                    '<div id="photoBox" class="mt"></div>' +
                    '<div class="actions mt"><input type="file" id="photoFile" accept="image/png,image/jpeg,image/webp,image/gif" />' +
                    '<button class="btn" id="btnPhoto">上传</button><button class="btn" id="btnPhotoDel">删除</button></div><div class="msg" id="photoMsg"></div>') +
                '</div>';
            q('#btnPrepare').addEventListener('click', prepare);
            q('#btnImport').addEventListener('click', importZip);
            q('#btnPhoto').addEventListener('click', uploadPhoto);
            q('#btnPhotoDel').addEventListener('click', deletePhoto);
            q('#awardsForm').addEventListener('submit', saveAwards);
        },
        update: function (snap) {
            if (!awardsFilled) fillAwards(snap.awards);
            if (HC.changed(page, 'photo', snap.defaultPhoto || 0)) q('#photoBox').innerHTML = photoView(snap.defaultPhoto || 0);
            var view = { m: snap.model && snap.model.phase, l: snap.login, h: snap.hasResolver, s: snap.resolverSource, e: snap.resolverError };
            if (HC.changed(page, 'st', view)) q('#resolverStatus').innerHTML = status(snap);
        }
    };
    HC.page(page);
})();
