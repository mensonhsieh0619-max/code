(function () {
    "use strict";
    const message = (text) => { const el = document.getElementById("watch-message"); if (el) { el.textContent = text; setTimeout(() => { el.textContent = ""; }, 2500); } };
    const set = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
    const account = () => window.currentAccount?.();
    function guard() {
        if (!window.isLoggedIn?.() || window.state.role !== "user" || !account()) { window.location.replace("index.html"); return false; }
        return true;
    }
    function newestReminder() {
        return (window.state.notifications || []).find((item) => item.accountId === account()?.id || item.accountId === "all");
    }
    function render() {
        if (!guard()) return;
        const summary = WatchModeService.getSummary(account().id), reminder = newestReminder();
        const hour = new Date().getHours();
        set("watch-greeting", hour < 12 ? "早安" : hour < 18 ? "午安" : "晚安");
        set("watch-user", account().name || "健康夥伴"); set("watch-score", summary.score);
        set("watch-heart", summary.heartRate); set("watch-steps", Number(summary.steps || 0).toLocaleString("zh-TW"));
        set("watch-sleep", summary.sleep || "--"); set("watch-water", summary.water || 0); set("watch-exercise", summary.exercise || 0);
        set("watch-reminder", reminder?.title || "目前沒有提醒"); set("watch-sync-status", summary.syncStatus);
        set("watch-last-sync", summary.lastSyncAt ? `上次 ${new Date(summary.lastSyncAt).toLocaleString("zh-TW")}` : "尚未同步");
        document.getElementById("watch-water-progress").value = Number(summary.water || 0);
    }
    function clock() { set("watch-clock", new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })); }
    function dailyRecord() {
        const today = new Date().toISOString().slice(0, 10);
        let record = (window.state.healthRecords || []).find((item) => item.accountId === account().id && item.date === today && item.source === "watch-mode");
        if (!record) { record = { id: `WATCH-${Date.now()}`, accountId: account().id, date: today, source: "watch-mode", createdAt: new Date().toISOString() }; window.state.healthRecords.push(record); }
        return record;
    }
    async function sync() {
        const summary = WatchModeService.getSummary(account().id);
        if (!summary.primary) { message("尚未連接主要裝置"); return; }
        try {
            message("同步中…");
            const syncLog = await DeviceSyncService.syncDeviceData(summary.primary.deviceId);
            let healthRecordFailed = false;
            if (syncLog.syncStatus === "同步成功") {
                try {
                    const latest = WatchModeService.getSummary(account().id);
                    const measuredAt = syncLog.completedAt || new Date().toISOString();
                    DeviceHealthService.addRecords([
                        { eventId: `${syncLog.syncId}:heart-rate`, userId: account().id, deviceId: summary.primary.deviceId, deviceName: summary.primary.deviceName, dataType: "heart-rate", value: latest.heartRate, unit: "bpm", measuredAt, syncedAt: measuredAt, syncStatus: "同步成功", quality: "正常" },
                        { eventId: `${syncLog.syncId}:steps`, userId: account().id, deviceId: summary.primary.deviceId, deviceName: summary.primary.deviceName, dataType: "steps", value: latest.steps, unit: "steps", measuredAt, syncedAt: measuredAt, syncStatus: "同步成功", quality: "正常" },
                        { eventId: `${syncLog.syncId}:sleep-duration`, userId: account().id, deviceId: summary.primary.deviceId, deviceName: summary.primary.deviceName, dataType: "sleep-duration", value: latest.sleepHours ?? latest.sleep, unit: "hours", measuredAt, syncedAt: measuredAt, syncStatus: "同步成功", quality: "正常" },
                        { eventId: `${syncLog.syncId}:battery-level`, userId: account().id, deviceId: summary.primary.deviceId, deviceName: summary.primary.deviceName, dataType: "battery-level", value: latest.batteryLevel ?? latest.primary?.batteryLevel, unit: "%", measuredAt, syncedAt: measuredAt, syncStatus: "同步成功", quality: "正常" }
                    ]);
                } catch (error) { healthRecordFailed = true; }
            }
            render();
            message(healthRecordFailed ? "同步完成，但健康資料紀錄失敗" : "同步完成");
        }
        catch (error) { message(error.message); render(); }
    }
    document.addEventListener("DOMContentLoaded", () => {
        if (!guard()) return; seedDeviceDemoData(); render(); clock(); setInterval(clock, 1000);
        document.getElementById("watch-sync-button").addEventListener("click", sync);
        document.getElementById("watch-water-button").addEventListener("click", () => { const r = dailyRecord(); r.water = Number(r.water || 0) + 250; r.waterMl = r.water; saveState(); render(); message("已記錄 250 ml"); });
        document.getElementById("watch-exercise-button").addEventListener("click", () => { const r = dailyRecord(); r.exercise = Math.max(30, Number(r.exercise || 0)); r.exerciseDuration = r.exercise; saveState(); render(); message("已標記完成運動"); });
        document.getElementById("watch-reminder-button").addEventListener("click", () => { const note = newestReminder(); message(note ? `${note.title}：${note.message}` : "目前沒有提醒"); });
    });
    window.addEventListener("device-sync-complete", render);
})();
