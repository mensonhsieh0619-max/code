(function () {
    "use strict";

    document.addEventListener("DOMContentLoaded", function () {
        var LOGIN_STORAGE_KEY = "ai_health_platform_login_state_v2";
        var SYNC_STORAGE_KEY = "ai_health_watch_lite_sync_v1";
        var DEFAULT_USER = { userId: "guest", displayName: "訪客模式" };

        function element(id) {
            return document.getElementById(id);
        }

        function setText(id, value) {
            var target = element(id);
            if (target) target.textContent = String(value);
        }

        function showMessage(text, isError) {
            var target = element("watch-lite-sync-message");
            if (!target) return;
            target.textContent = text || "";
            if (isError) target.setAttribute("data-level", "error");
            else target.removeAttribute("data-level");
        }

        function safeParse(raw) {
            if (!raw) return null;
            try {
                return JSON.parse(raw);
            } catch (error) {
                return null;
            }
        }

        function textValue(source, fields) {
            if (!source || typeof source !== "object") return "";
            for (var index = 0; index < fields.length; index += 1) {
                var value = source[fields[index]];
                if (typeof value === "string" && value.trim()) return value.trim();
                if (typeof value === "number" && Number.isFinite(value)) return String(value);
            }
            return "";
        }

        function readCurrentUser() {
            var loginState;
            try {
                var raw = localStorage.getItem(LOGIN_STORAGE_KEY);
                if (!raw) return DEFAULT_USER;
                loginState = safeParse(raw);
            } catch (error) {
                showMessage("無法讀取登入資料，已使用訪客模式。", true);
                return DEFAULT_USER;
            }
            if (!loginState || typeof loginState !== "object") {
                showMessage("登入資料格式損壞，已使用訪客模式。", true);
                return DEFAULT_USER;
            }

            var current = loginState.currentAccount && typeof loginState.currentAccount === "object"
                ? loginState.currentAccount
                : (loginState.account && typeof loginState.account === "object" ? loginState.account : null);
            var accounts = Array.isArray(loginState.accounts) ? loginState.accounts : [];
            var currentId = textValue(current, ["id", "userId"]);
            var currentUsername = textValue(current, ["username"]);
            var account = accounts.find(function (item) {
                if (!item || typeof item !== "object") return false;
                var itemId = textValue(item, ["id", "userId"]);
                var itemUsername = textValue(item, ["username"]);
                return Boolean((currentId && itemId === currentId) || (currentUsername && itemUsername === currentUsername));
            }) || current;
            if (!account) return DEFAULT_USER;
            return {
                userId: textValue(account, ["id", "userId", "username"]) || currentId || currentUsername || "guest",
                displayName: textValue(account, ["name", "displayName", "username"]) || "訪客模式"
            };
        }

        function readSyncStore(showErrors) {
            if (window.HealthDB) return window.HealthDB.getSingleton("watchLiteSync", {}) || {};
            try {
                var raw = localStorage.getItem(SYNC_STORAGE_KEY);
                if (!raw) return {};
                var parsed = safeParse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    if (showErrors) showMessage("同步紀錄格式損壞，目前無法顯示。", true);
                    return null;
                }
                return parsed;
            } catch (error) {
                if (showErrors) showMessage("無法讀取同步紀錄。", true);
                return null;
            }
        }

        function safeNumber(value) {
            var number = Number(value);
            return Number.isFinite(number) && number >= 0 ? number : 0;
        }

        function validTime(value) {
            var time = new Date(value).getTime();
            return Number.isNaN(time) ? null : time;
        }

        function formatDate(value) {
            var time = validTime(value);
            return time === null ? "尚未同步" : new Date(time).toLocaleString("zh-TW");
        }

        function normalizeRecord(item) {
            var record = item && typeof item === "object" ? item : {};
            return {
                heartRate: safeNumber(record.heartRate),
                steps: safeNumber(record.steps),
                sleepHours: safeNumber(record.sleepHours),
                waterMl: safeNumber(record.waterMl),
                exerciseMinutes: safeNumber(record.exerciseMinutes),
                syncedAt: typeof record.syncedAt === "string" ? record.syncedAt : "",
                status: textValue(record, ["status"]) || "success",
                source: textValue(record, ["source"]) || "watch-lite"
            };
        }

        function currentRecords() {
            var store = readSyncStore(true);
            if (!store) return [];
            var records = Array.isArray(store[user.userId]) ? store[user.userId] : [];
            return records.map(normalizeRecord).sort(function (first, second) {
                return (validTime(second.syncedAt) || 0) - (validTime(first.syncedAt) || 0);
            });
        }

        function average(records, field) {
            if (!records.length) return 0;
            return records.reduce(function (total, record) {
                return total + safeNumber(record[field]);
            }, 0) / records.length;
        }

        function appendDetail(list, label, value) {
            var term = document.createElement("dt");
            var detail = document.createElement("dd");
            term.textContent = label;
            detail.textContent = value;
            list.appendChild(term);
            list.appendChild(detail);
        }

        function renderList(records) {
            var list = element("watch-lite-sync-list");
            if (!list) return;
            while (list.firstChild) list.removeChild(list.firstChild);

            if (!records.length) {
                var empty = document.createElement("p");
                empty.className = "watch-lite-sync-empty";
                empty.textContent = "尚無同步紀錄，請先前往手錶模式更新資料。";
                list.appendChild(empty);
                return;
            }

            records.forEach(function (record, index) {
                var article = document.createElement("article");
                var heading = document.createElement("h3");
                var details = document.createElement("dl");
                article.className = "watch-lite-sync-record";
                heading.textContent = "同步紀錄 " + String(index + 1);
                appendDetail(details, "同步時間", formatDate(record.syncedAt));
                appendDetail(details, "心率", Math.round(record.heartRate) + " bpm");
                appendDetail(details, "步數", Math.round(record.steps).toLocaleString("zh-TW"));
                appendDetail(details, "睡眠", record.sleepHours.toFixed(1).replace(/\.0$/, "") + " 小時");
                appendDetail(details, "飲水量", Math.round(record.waterMl).toLocaleString("zh-TW") + " ml");
                appendDetail(details, "運動時間", Math.round(record.exerciseMinutes) + " 分鐘");
                appendDetail(details, "狀態", record.status);
                appendDetail(details, "資料來源", record.source);
                article.appendChild(heading);
                article.appendChild(details);
                list.appendChild(article);
            });
        }

        function render() {
            var records = currentRecords();
            var latest = records.length ? records[0] : null;
            setText("watch-lite-sync-total", records.length);
            setText("watch-lite-sync-latest-time", latest ? formatDate(latest.syncedAt) : "尚未同步");
            setText("watch-lite-sync-average-heart", records.length ? Math.round(average(records, "heartRate")) : 0);
            setText("watch-lite-sync-average-sleep", records.length ? average(records, "sleepHours").toFixed(1).replace(/\.0$/, "") : 0);
            setText("watch-lite-sync-latest-steps", latest ? Math.round(latest.steps).toLocaleString("zh-TW") : 0);
            setText("watch-lite-sync-latest-water", latest ? Math.round(latest.waterMl).toLocaleString("zh-TW") : 0);
            setText("watch-lite-sync-latest-exercise", latest ? Math.round(latest.exerciseMinutes) : 0);
            renderList(records);
        }

        function setConfirmationVisible(visible) {
            var confirmation = element("watch-lite-sync-confirm");
            if (confirmation) confirmation.hidden = !visible;
        }

        function clearCurrentUserRecords() {
            var store = readSyncStore(true);
            if (!store) {
                showMessage("同步紀錄無法清除。", true);
                setConfirmationVisible(false);
                return;
            }
            try {
                delete store[user.userId];
                if (window.HealthDB) window.HealthDB.setSingleton("watchLiteSync", store);
                else localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(store));
                setConfirmationVisible(false);
                showMessage("已清除我的同步紀錄。", false);
                render();
            } catch (error) {
                showMessage("同步紀錄清除失敗。", true);
                setConfirmationVisible(false);
            }
        }

        var user = readCurrentUser();
        setText("watch-lite-sync-user-name", user.displayName);
        render();

        var clearButton = element("watch-lite-sync-clear-button");
        var confirmButton = element("watch-lite-sync-confirm-clear");
        var cancelButton = element("watch-lite-sync-cancel-clear");
        if (clearButton) clearButton.addEventListener("click", function () { setConfirmationVisible(true); });
        if (confirmButton) confirmButton.addEventListener("click", clearCurrentUserRecords);
        if (cancelButton) cancelButton.addEventListener("click", function () { setConfirmationVisible(false); });
    });
})();
