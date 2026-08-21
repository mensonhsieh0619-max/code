(function () {
    "use strict";

    document.addEventListener("DOMContentLoaded", function () {
        var LOGIN_STORAGE_KEY = "ai_health_platform_login_state_v2";
        var WATCH_STORAGE_KEY = "ai_health_watch_lite_v1";
        var SYNC_STORAGE_KEY = "ai_health_watch_lite_sync_v1";
        var DEFAULT_USER = { userId: "guest", displayName: "訪客模式" };
        var DEFAULT_DATA = {
            userId: "guest",
            heartRate: 72,
            steps: 0,
            sleepHours: 7,
            waterMl: 0,
            exerciseMinutes: 0,
            updatedAt: null
        };
        var clockTimer = null;
        var resetButtonTimer = null;
        var updateInProgress = false;

        function element(id) {
            return document.getElementById(id);
        }

        function setText(id, value) {
            var target = element(id);
            if (target) target.textContent = String(value);
        }

        function showMessage(text, isError) {
            var target = element("watch-lite-message");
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
                loginState = safeParse(localStorage.getItem(LOGIN_STORAGE_KEY));
            } catch (error) {
                showMessage("無法讀取登入資料，已使用訪客模式。", true);
                return DEFAULT_USER;
            }

            if (!loginState || typeof loginState !== "object") {
                if (loginState === null) showMessage("登入資料無法使用，已使用訪客模式。", true);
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

        function finiteNumber(value, fallback, minimum) {
            var number = Number(value);
            return Number.isFinite(number) && number >= minimum ? number : fallback;
        }

        function normalizeData(source, userId) {
            var data = source && typeof source === "object" ? source : {};
            var updatedAt = typeof data.updatedAt === "string" && !Number.isNaN(new Date(data.updatedAt).getTime())
                ? data.updatedAt
                : null;
            return {
                userId: userId,
                heartRate: finiteNumber(data.heartRate, DEFAULT_DATA.heartRate, 0),
                steps: finiteNumber(data.steps, DEFAULT_DATA.steps, 0),
                sleepHours: finiteNumber(data.sleepHours, DEFAULT_DATA.sleepHours, 0),
                waterMl: finiteNumber(data.waterMl, DEFAULT_DATA.waterMl, 0),
                exerciseMinutes: finiteNumber(data.exerciseMinutes, DEFAULT_DATA.exerciseMinutes, 0),
                updatedAt: updatedAt
            };
        }

        // 手錶量測與同步紀錄改存後端，使用者在手錶頁按「同步」之後，
        // 教練端／營養師端才看得到；連不到後端時仍走原本的 localStorage。

        function readWatchStore() {
            if (window.HealthDB) return window.HealthDB.getSingleton("watchLite", {}) || {};
            try {
                var raw = localStorage.getItem(WATCH_STORAGE_KEY);
                if (!raw) return {};
                var parsed = safeParse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    showMessage("手錶資料格式損壞，將使用頁面預設值。", true);
                    return {};
                }
                return parsed;
            } catch (error) {
                showMessage("無法讀取手錶資料，將使用頁面預設值。", true);
                return {};
            }
        }

        function writeWatchStore(store) {
            if (window.HealthDB) { window.HealthDB.setSingleton("watchLite", store); return true; }
            try {
                localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(store));
                return true;
            } catch (error) {
                showMessage("無法儲存資料；本次更新只會保留到頁面關閉。", true);
                return false;
            }
        }

        function render(data) {
            setText("watch-lite-heart-rate", Math.round(data.heartRate));
            setText("watch-lite-steps", Math.round(data.steps).toLocaleString("zh-TW"));
            setText("watch-lite-sleep-hours", Number(data.sleepHours).toFixed(1).replace(/\.0$/, ""));
            setText("watch-lite-water-ml", Math.round(data.waterMl).toLocaleString("zh-TW"));
            setText("watch-lite-exercise-minutes", Math.round(data.exerciseMinutes));

            if (!data.updatedAt) {
                setText("watch-lite-updated-at", "尚未更新");
                return;
            }
            var updatedDate = new Date(data.updatedAt);
            setText("watch-lite-updated-at", Number.isNaN(updatedDate.getTime())
                ? "更新時間無效"
                : updatedDate.toLocaleString("zh-TW"));
        }

        function updateClock() {
            setText("watch-lite-current-time", new Date().toLocaleTimeString("zh-TW"));
        }

        function randomInteger(minimum, maximum) {
            return Math.floor(Math.random() * (maximum - minimum + 1)) + minimum;
        }

        function createSyncId() {
            if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
                return crypto.randomUUID();
            }
            return String(Date.now()) + "-" + Math.random().toString(36).slice(2, 10);
        }

        function saveSyncRecord(updatedData) {
            try {
                var syncStore;
                if (window.HealthDB) {
                    syncStore = window.HealthDB.getSingleton("watchLiteSync", {}) || {};
                } else {
                    var raw = localStorage.getItem(SYNC_STORAGE_KEY);
                    syncStore = raw ? safeParse(raw) : {};
                }
                if (!syncStore || typeof syncStore !== "object" || Array.isArray(syncStore)) return false;
                var userRecords = Array.isArray(syncStore[user.userId]) ? syncStore[user.userId].slice() : [];
                userRecords.push({
                    syncId: createSyncId(),
                    userId: user.userId,
                    heartRate: updatedData.heartRate,
                    steps: updatedData.steps,
                    sleepHours: updatedData.sleepHours,
                    waterMl: updatedData.waterMl,
                    exerciseMinutes: updatedData.exerciseMinutes,
                    syncedAt: new Date().toISOString(),
                    status: "success",
                    source: "watch-lite"
                });
                syncStore[user.userId] = userRecords.slice(-100);
                if (window.HealthDB) window.HealthDB.setSingleton("watchLiteSync", syncStore);
                else localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(syncStore));
                return true;
            } catch (error) {
                return false;
            }
        }

        var user = readCurrentUser();
        var store = readWatchStore();
        var data = normalizeData(store[user.userId], user.userId);
        var updateButton = element("watch-lite-update-button");

        setText("watch-lite-user-name", user.displayName);
        render(data);
        updateClock();
        clockTimer = window.setInterval(updateClock, 1000);

        if (updateButton) {
            updateButton.addEventListener("click", function () {
                if (updateInProgress) return;
                updateInProgress = true;
                updateButton.disabled = true;
                updateButton.textContent = "更新中…";

                data = {
                    userId: user.userId,
                    heartRate: randomInteger(60, 100),
                    steps: data.steps + randomInteger(100, 500),
                    sleepHours: randomInteger(55, 90) / 10,
                    waterMl: data.waterMl + randomInteger(100, 300),
                    exerciseMinutes: data.exerciseMinutes + randomInteger(5, 20),
                    updatedAt: new Date().toISOString()
                };
                store[user.userId] = data;
                var saved = writeWatchStore(store);
                render(data);
                if (saved) {
                    if (saveSyncRecord(data)) showMessage("資料已更新", false);
                    else showMessage("資料已更新，但同步紀錄儲存失敗", true);
                }

                resetButtonTimer = window.setTimeout(function () {
                    updateInProgress = false;
                    updateButton.disabled = false;
                    updateButton.textContent = "更新模擬資料";
                }, 1000);
            });
        }

        window.addEventListener("pagehide", function () {
            if (clockTimer !== null) window.clearInterval(clockTimer);
            if (resetButtonTimer !== null) window.clearTimeout(resetButtonTimer);
        }, { once: true });
    });
})();
