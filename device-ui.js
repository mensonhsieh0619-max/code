(function () {
    "use strict";
    const esc = (value) => typeof window.escapeHTML === "function" ? window.escapeHTML(String(value ?? "")) : String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const mask = (serial) => serial?.length > 6 ? `${serial.slice(0, 3)}••••${serial.slice(-3)}` : "••••••";
    const toast = (message) => window.showToast?.(message);
    const currentId = () => window.currentAccount?.()?.id;
    function ensureUser() {
        if (!currentId() || window.state.role !== "user") { window.location.href = "index.html"; return false; }
        return true;
    }
    function permissionHTML(device) {
        return Object.entries(window.DATA_TYPES).map(([key, meta]) => `<label class="device-permission"><input type="checkbox" data-permission="${key}" ${device.permissions?.[key] ? "checked" : ""}> ${esc(meta.label)}</label>`).join("");
    }
    function card(device) {
        return `<article class="device-card" data-device-id="${device.deviceId}">
            <div class="device-card-head"><div><span class="device-type">${esc(device.deviceType)}</span><h3>${esc(device.deviceName)}</h3><p>${esc(device.brand)} ${esc(device.model)} · ${mask(device.serialNumber)}</p></div><span class="device-status">${esc(device.connectionStatus)}</span></div>
            <div class="device-meta"><span>電量 <strong>${device.batteryLevel}%</strong></span><span>韌體 ${esc(device.firmwareVersion)}</span><span>上次同步 ${device.lastSyncAt ? new Date(device.lastSyncAt).toLocaleString("zh-TW") : "尚未同步"}</span></div>
            <div class="device-switches"><label><input type="checkbox" data-action="sync-toggle" ${device.syncEnabled ? "checked" : ""}> 啟用同步</label><label><input type="radio" name="primary-device" data-action="primary" ${device.isPrimary ? "checked" : ""}> 主要裝置</label></div>
            <details><summary>裝置權限</summary><div class="permission-grid">${permissionHTML(device)}</div><button class="secondary-button" data-action="save-permissions">儲存權限</button></details>
            <div class="device-actions"><button class="primary-button" data-action="sync">開始同步</button><button class="secondary-button" data-action="today">產生今日模擬資料</button><button class="secondary-button" data-action="7days">最近 7 天</button><button class="secondary-button" data-action="30days">最近 30 天</button><button class="secondary-button" data-action="retry">重新同步失敗資料</button><button class="secondary-button" data-action="rename">編輯名稱</button><button class="danger-button" data-action="remove">解除連接</button></div>
        </article>`;
    }
    function logsHTML() {
        const devices = Object.fromEntries(DeviceService.getUserDevices().map((item) => [item.deviceId, item.deviceName]));
        const logs = SyncLogService.getSyncHistory().slice(0, 20);
        if (!logs.length) return `<div class="device-empty">尚無同步紀錄。</div>`;
        return logs.map((log) => `<article class="sync-log ${log.syncStatus === "同步失敗" ? "failed" : ""}">
            <div><strong>${esc(devices[log.deviceId] || "已解除裝置")}</strong><span>${new Date(log.completedAt || log.startedAt).toLocaleString("zh-TW")}</span></div>
            <p>${esc(log.syncStatus)} · 成功 ${log.successCount} · 失敗 ${log.failedCount} · 略過 ${log.skippedCount}</p>
            ${log.errorMessages?.length ? `<small>${esc(log.errorMessages.join("；"))}</small>` : ""}
            ${log.failedCount ? `<button class="mini-button" data-retry-device="${log.deviceId}">重新同步</button>` : ""}
        </article>`).join("");
    }
    function render() {
        const container = document.getElementById("device-list");
        if (!container || !ensureUser()) return;
        const devices = DeviceService.getUserDevices();
        container.innerHTML = devices.length ? devices.map(card).join("") : `<div class="device-empty">尚未連接裝置，請新增一台模擬裝置。</div>`;
        const queue = window.state.deviceData?.filter((item) => item.userId === currentId()) || [];
        document.getElementById("device-queue-summary").textContent = `原始資料 ${queue.length} 筆 · 待同步 ${queue.filter((i) => i.syncStatus === "待同步").length} · 失敗 ${queue.filter((i) => i.syncStatus === "同步失敗").length}`;
        document.getElementById("sync-log-list").innerHTML = logsHTML();
    }
    function formSubmit(event) {
        event.preventDefault();
        try {
            DeviceService.registerDevice({ deviceType: event.target.elements.deviceType.value, deviceName: event.target.elements.deviceName.value.trim() });
            event.target.reset(); render(); toast("模擬裝置已新增");
        } catch (error) { toast(error.message); }
    }
    async function handleClick(event) {
        const retry = event.target.closest("[data-retry-device]");
        if (retry) { await sync(retry.dataset.retryDevice, true); return; }
        const button = event.target.closest("[data-action]");
        if (!button) return;
        const cardEl = button.closest("[data-device-id]"), deviceId = cardEl?.dataset.deviceId;
        try {
            if (button.dataset.action === "sync") await sync(deviceId);
            if (button.dataset.action === "today") { DeviceSyncService.generateMockData(deviceId, 1); toast("已產生今日模擬資料"); }
            if (button.dataset.action === "7days") { DeviceSyncService.generateMockData(deviceId, 7); toast("已產生最近 7 天資料"); }
            if (button.dataset.action === "30days") { DeviceSyncService.generateMockData(deviceId, 30); toast("已產生最近 30 天資料"); }
            if (button.dataset.action === "retry") await sync(deviceId, true);
            if (button.dataset.action === "rename") {
                const name = prompt("裝置名稱", DeviceService.getById(deviceId).deviceName);
                if (name?.trim()) DeviceService.updateDevice(deviceId, { deviceName: name.trim() });
            }
            if (button.dataset.action === "remove" && confirm("確定解除這台裝置？原始同步紀錄會保留。")) DeviceService.removeDevice(deviceId);
            if (button.dataset.action === "save-permissions") {
                const permissions = Object.fromEntries([...cardEl.querySelectorAll("[data-permission]")].map((el) => [el.dataset.permission, el.checked]));
                DevicePermissionService.updateDevicePermissions(deviceId, permissions); toast("權限已更新");
            }
            render();
        } catch (error) { toast(error.message); render(); }
    }
    async function sync(deviceId, failedOnly = false) {
        toast("同步中…");
        const log = await DeviceSyncService.syncDeviceData(deviceId, { failedOnly });
        toast(`${log.syncStatus}：成功 ${log.successCount}、失敗 ${log.failedCount}、略過 ${log.skippedCount}`);
    }
    function change(event) {
        const action = event.target.dataset.action, deviceId = event.target.closest("[data-device-id]")?.dataset.deviceId;
        try {
            if (action === "sync-toggle") DeviceService.updateDevice(deviceId, { syncEnabled: event.target.checked, connectionStatus: event.target.checked ? "已連接" : "已停用" });
            if (action === "primary") DeviceService.setPrimaryDevice(deviceId);
            render();
        } catch (error) { toast(error.message); }
    }
    function clearMockData() {
        if (!confirm("清除所有尚未同步與失敗的模擬原始資料？已同步健康紀錄不會被刪除。")) return;
        window.state.deviceData = (window.state.deviceData || []).filter((item) => item.userId !== currentId() || item.syncStatus === "已同步" || item.syncStatus === "重複資料");
        window.saveState(); render(); toast("模擬佇列已清理");
    }
    document.addEventListener("DOMContentLoaded", () => {
        if (!document.getElementById("device-section")) return;
        seedDeviceDemoData();
        document.getElementById("device-add-form")?.addEventListener("submit", formSubmit);
        document.getElementById("device-section")?.addEventListener("click", handleClick);
        document.getElementById("device-section")?.addEventListener("change", change);
        document.getElementById("clear-device-data")?.addEventListener("click", clearMockData);
        render();
    });
    window.addEventListener("device-sync-complete", render);
    window.renderDeviceManagement = render;
})();
