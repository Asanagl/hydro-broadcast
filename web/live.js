/* WebSocket 实时通道 + JSON 工具（所有页面共用） */
(function () {
    /* onStatus（可选）：连接状态变化回调，参数 "open" | "closed" */
    function connectLive(handler, onStatus) {
        function status(s) { if (onStatus) { try { onStatus(s); } catch (e) { console.error("[live] status error", e); } } }
        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        const url = proto + "//" + location.host + "/ws";
        let retry = 0, ws = null;
        function open() {
            try { ws = new WebSocket(url); } catch (e) { setTimeout(open, 1000); return; }
            ws.onopen = function () { retry = 0; status("open"); };
            ws.onmessage = function (ev) {
                try { handler(JSON.parse(ev.data)); } catch (e) { console.error("[live] handler error", e); }
            };
            ws.onclose = function () {
                status("closed");
                retry = Math.min(6, retry + 1);
                setTimeout(open, Math.min(8000, 400 * Math.pow(1.8, retry)));
            };
            ws.onerror = function () { try { ws.close(); } catch (e) { } };
        }
        open();
        return { socket: function () { return ws; } };
    }
    async function fetchJSON(url, opts) {
        const r = await fetch(url, Object.assign({ headers: { "Content-Type": "application/json" } }, opts || {}));
        return r.json();
    }
    window.connectLive = connectLive;
    window.fetchJSON = fetchJSON;
})();
