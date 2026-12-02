/* 大屏：多显示器检测、副屏一键打开、其他机器访问地址 */
(function () {
    'use strict';
    var HC = window.HC, q = HC.q, esc = HC.esc;
    var screens = [];

    function detect() {
        var msg = q('#castMsg');
        if (!window.getScreenDetails) {
            HC.setMsg(msg, 'err', '当前浏览器不支持多显示器检测（需 Chrome/Edge 100+，且用 localhost 或 https 打开控制台）。可以点「直接打开大屏」后手动拖到副屏。');
            return Promise.resolve(false);
        }
        return window.getScreenDetails().then(function (d) {
            screens = d.screens || [];
            q('#screenInfo').innerHTML = screens.map(function (s, i) {
                return '<div class="rowline"><span class="mono">' + (i + 1) + '</span><span class="grow">' + esc(s.label || '显示器') + '</span>' +
                    '<span class="mono muted">' + s.width + '×' + s.height + '</span>' + (s.isPrimary ? HC.badge('主屏', 'amber') : HC.badge('副屏', 'green')) + '</div>';
            }).join('');
            HC.setMsg(msg, '', '检测到 ' + screens.length + ' 个显示器');
            return true;
        }).catch(function (e) { HC.setMsg(msg, 'err', '检测失败：' + (e.message || e) + '（需要允许“窗口管理”权限）'); return false; });
    }
    function cast() {
        var msg = q('#castMsg');
        var t = screens.filter(function (s) { return !s.isPrimary; })[0];
        if (!t) { HC.setMsg(msg, 'err', screens.length ? '只检测到一个显示器，请先接好副屏' : '先检测显示器'); return; }
        var left = t.availLeft || 0, top = t.availTop || 0, w = t.availWidth || t.width, h = t.availHeight || t.height;
        var win = window.open('/screen?cast=1', 'hydro-screen', 'left=' + left + ',top=' + top + ',width=' + w + ',height=' + h + ',menubar=no,toolbar=no,location=no,status=no');
        if (!win) { HC.setMsg(msg, 'err', '弹窗被拦截，请在地址栏右侧允许本站弹窗后再点一次'); return; }
        try { win.opener = null; } catch (e) { /* 断开反向引用：大屏页拿不到控制台的 sessionStorage（管理员令牌） */ }
        setTimeout(function () { try { win.moveTo(left, top); win.resizeTo(w, h); } catch (e) { /* 部分浏览器禁止移动窗口，忽略即可 */ } }, 500);
        HC.setMsg(msg, 'ok', '已在「' + (t.label || '副屏') + '」打开大屏，在大屏窗口里按 F11 全屏');
    }

    var page = {
        path: '/presentation', label: '大屏', icon: '▣', order: 20,
        mount: function (root) {
            root.innerHTML = HC.pageHead('大屏 / 投屏', '把赛时大屏放到第二个显示器或其他电脑') +
                '<div class="grid g2">' +
                HC.paper('本机副屏', '<div id="screenInfo" class="muted">点「检测显示器」查看已连接的屏幕</div>' +
                    '<div class="actions mt"><button class="btn" id="btnScreens">检测显示器</button>' +
                    '<button class="btn primary" id="btnCast">在副屏打开大屏</button>' +
                    '<a class="btn" href="/screen" target="_blank">直接打开大屏</a></div><div class="msg" id="castMsg"></div>') +
                HC.paper('其他电脑访问', '<div id="access"></div><div class="hint mt">同一内网的电脑用浏览器打开上面地址即可：<span class="tag">/screen</span> 大屏、<span class="tag">/resolver</span> 滚榜。打不开时在本机用管理员身份运行 <span class="tag">tools\\allow-firewall.bat</span> 放行端口。</div>') +
                '</div>';
            q('#btnScreens').addEventListener('click', detect);
            q('#btnCast').addEventListener('click', function () {
                if (screens.length) cast(); else detect().then(function (ok) { if (ok) cast(); });
            });
        },
        update: function (snap) {
            if (HC.changed(page, 'urls', snap.accessUrls)) q('#access').innerHTML = HC.accessList(snap.accessUrls);
        }
    };
    HC.page(page);
})();
