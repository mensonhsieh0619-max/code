(function () {
    "use strict";

    document.addEventListener("DOMContentLoaded", function () {
        const LOGIN_STORAGE_KEY = "ai_health_platform_login_state_v2";
        const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
        const DISPLAY_LIMIT = 200;
        const elements = {
            userName: document.getElementById("sync-user-name"),
            total: document.getElementById("sync-total-count"),
            success: document.getElementById("sync-success-count"),
            failed: document.getElementById("sync-failed-count"),
            latest: document.getElementById("sync-latest-time"),
            typeFilter: document.getElementById("sync-type-filter"),
            statusFilter: document.getElementById("sync-status-filter"),
            deviceFilter: document.getElementById("sync-device-filter"),
            list: document.getElementById("sync-list"),
            message: document.getElementById("sync-message"),
            limitMessage: document.getElementById("sync-limit-message"),
            clearButton: document.getElementById("sync-clear-button"),
            confirm: document.getElementById("sync-confirm"),
            confirmClear: document.getElementById("sync-confirm-clear"),
            cancelClear: document.getElementById("sync-cancel-clear")
        };
        const state = {
            user: getCurrentUser(),
            records: []
        };

        elements.userName.textContent = state.user.name;

        function safeText(value, fallback) {
            if (value === null || value === undefined || String(value).trim() === "") return fallback;
            return String(value);
        }

        function getCurrentUser() {
            const guest = { id: "guest", name: "訪客模式" };
            try {
                const raw = window.localStorage.getItem(LOGIN_STORAGE_KEY);
                if (!raw) return guest;
                const stored = JSON.parse(raw);
                if (!stored || typeof stored !== "object" || Array.isArray(stored)) return guest;
                const loginAt = Number(stored.loginAt);
                if (Number.isFinite(loginAt) && Date.now() - loginAt > SESSION_MAX_AGE_MS) return guest;

                const current = stored.currentAccount;
                if (!current || typeof current !== "object" || Array.isArray(current)) return guest;
                const currentId = safeText(current.id || current.userId, "");
                const currentUsername = safeText(current.username || current.account, "");
                let account = current;

                if (Array.isArray(stored.accounts)) {
                    const matched = stored.accounts.find(function (item) {
                        if (!item || typeof item !== "object") return false;
                        const itemId = safeText(item.id || item.userId, "");
                        const itemUsername = safeText(item.username || item.account, "");
                        return (currentId && itemId === currentId)
                            || (currentUsername && itemUsername === currentUsername);
                    });
                    if (matched) account = matched;
                }

                const userId = safeText(account.id || account.userId || currentId, "");
                if (!userId) return guest;
                const name = safeText(
                    account.displayName || account.name || account.username || account.account
                        || current.displayName || current.name || currentUsername,
                    userId
                );
                return { id: userId, name: name };
            } catch (error) {
                return guest;
            }
        }

        function showMessage(text, kind) {
            elements.message.textContent = safeText(text, "發生未預期的錯誤。");
            elements.message.classList.toggle("sync-message-success", kind === "success");
            elements.message.hidden = false;
        }

        function clearMessage() {
            elements.message.textContent = "";
            elements.message.classList.remove("sync-message-success");
            elements.message.hidden = true;
        }

        function finiteCount(value, fallback) {
            const number = Number(value);
            return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
        }

        function dateValue(value) {
            if (value === null || value === undefined || value === "") return 0;
            const time = new Date(value).getTime();
            return Number.isFinite(time) ? time : 0;
        }

        function formatDate(value, emptyText) {
            if (value === null || value === undefined || value === "") return emptyText;
            const date = new Date(value);
            if (!Number.isFinite(date.getTime())) return "日期無效";
            return date.toLocaleString("zh-TW", {
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: false
            });
        }

        function recordTime(record) {
            if (!record || typeof record !== "object") return 0;
            return dateValue(record.syncedAt) || dateValue(record.measuredAt) || dateValue(record.createdAt);
        }

        function normalizedStatus(value) {
            const status = safeText(value, "").toLowerCase();
            if (status === "success" || status === "同步成功") return "success";
            if (status === "failed" || status === "同步失敗") return "failed";
            return "unknown";
        }

        function statusDetails(value) {
            const status = normalizedStatus(value);
            if (status === "success") return { text: "同步成功", className: "sync-status sync-status-success" };
            if (status === "failed") return { text: "同步失敗", className: "sync-status sync-status-failed" };
            return { text: "未知狀態", className: "sync-status sync-status-unknown" };
        }

        function qualityDetails(value) {
            const quality = safeText(value, "").toLowerCase();
            if (quality === "simulated" || quality === "模擬資料") {
                return { text: "模擬資料", className: "sync-quality sync-quality-simulated" };
            }
            if (quality === "good" || quality === "正常") {
                return { text: "正常", className: "sync-quality sync-quality-good" };
            }
            return { text: "一般資料", className: "sync-quality sync-quality-general" };
        }

        function typeName(value) {
            return {
                "heart-rate": "心率",
                steps: "步數",
                "sleep-duration": "睡眠時間",
                "battery-level": "裝置電量"
            }[value] || safeText(value, "未知資料");
        }

        function unitName(value) {
            return {
                bpm: "bpm",
                steps: "步",
                hours: "小時",
                "%": "%",
                percent: "%"
            }[value] || safeText(value, "");
        }

        function valueText(value) {
            if (value === null || value === undefined || value === "") return "--";
            const number = Number(value);
            return Number.isFinite(number) ? number.toLocaleString("zh-TW") : "數值無效";
        }

        function shortEventId(value) {
            const eventId = safeText(value, "--");
            return eventId.length > 18 ? eventId.slice(0, 18) + "…" : eventId;
        }

        function setSummary(summary) {
            const source = summary && typeof summary === "object" ? summary : {};
            const fallbackSuccess = state.records.filter(function (record) {
                return normalizedStatus(record && record.syncStatus) === "success";
            }).length;
            const fallbackFailed = state.records.filter(function (record) {
                return normalizedStatus(record && record.syncStatus) === "failed";
            }).length;
            elements.total.textContent = String(finiteCount(
                source.totalRecordCount ?? source.totalCount ?? source.total,
                state.records.length
            ));
            elements.success.textContent = String(finiteCount(
                source.successCount ?? source.successfulCount ?? source.success,
                fallbackSuccess
            ));
            elements.failed.textContent = String(finiteCount(
                source.failedCount ?? source.failureCount ?? source.failed,
                fallbackFailed
            ));
            elements.latest.textContent = formatDate(
                source.latestSyncAt ?? source.lastSyncAt ?? source.latestSyncedAt,
                "尚未同步"
            );
        }

        function updateDeviceOptions() {
            const selected = elements.deviceFilter.value;
            const names = new Set();
            state.records.forEach(function (record) {
                if (!record || typeof record !== "object") return;
                const name = safeText(record.deviceName, "");
                if (name) names.add(name);
            });
            while (elements.deviceFilter.options.length > 1) elements.deviceFilter.remove(1);
            Array.from(names).sort(function (a, b) {
                return a.localeCompare(b, "zh-TW");
            }).forEach(function (name) {
                const option = document.createElement("option");
                option.value = name;
                option.textContent = name;
                elements.deviceFilter.appendChild(option);
            });
            elements.deviceFilter.value = names.has(selected) ? selected : "all";
        }

        function addDetail(list, label, value, badge) {
            const wrapper = document.createElement("div");
            const term = document.createElement("dt");
            const description = document.createElement("dd");
            term.textContent = label;
            if (badge) {
                const span = document.createElement("span");
                span.className = badge.className;
                span.textContent = badge.text;
                description.appendChild(span);
            } else {
                description.textContent = value;
            }
            wrapper.appendChild(term);
            wrapper.appendChild(description);
            list.appendChild(wrapper);
        }

        function createRecord(record) {
            const safeRecord = record && typeof record === "object" ? record : {};
            const article = document.createElement("article");
            const header = document.createElement("div");
            const titleBox = document.createElement("div");
            const title = document.createElement("h2");
            const device = document.createElement("span");
            const value = document.createElement("strong");
            const details = document.createElement("dl");
            const unit = unitName(safeRecord.unit);

            article.className = "sync-record";
            header.className = "sync-record-header";
            titleBox.className = "sync-record-title";
            device.className = "sync-device-name";
            value.className = "sync-record-value";
            details.className = "sync-record-details";
            title.textContent = typeName(safeRecord.dataType);
            device.textContent = safeText(safeRecord.deviceName, "未知裝置");
            device.title = device.textContent;
            value.textContent = valueText(safeRecord.value) + (unit ? " " + unit : "");

            titleBox.appendChild(title);
            titleBox.appendChild(device);
            header.appendChild(titleBox);
            header.appendChild(value);
            article.appendChild(header);

            addDetail(details, "測量時間", formatDate(safeRecord.measuredAt, "未提供"));
            addDetail(details, "同步時間", formatDate(safeRecord.syncedAt, "未提供"));
            addDetail(details, "同步狀態", "", statusDetails(safeRecord.syncStatus));
            addDetail(details, "資料品質", "", qualityDetails(safeRecord.quality));
            addDetail(details, "事件識別", shortEventId(safeRecord.eventId));
            article.appendChild(details);
            return article;
        }

        function filteredRecords() {
            const type = elements.typeFilter.value;
            const status = elements.statusFilter.value;
            const device = elements.deviceFilter.value;
            return state.records.slice(0, DISPLAY_LIMIT).filter(function (record) {
                if (!record || typeof record !== "object") return type === "all" && status === "all" && device === "all";
                return (type === "all" || record.dataType === type)
                    && (status === "all" || normalizedStatus(record.syncStatus) === status)
                    && (device === "all" || safeText(record.deviceName, "") === device);
            });
        }

        function renderEmpty(message, includeLink) {
            const empty = document.createElement("div");
            const text = document.createElement("p");
            empty.className = "sync-empty";
            text.textContent = message;
            empty.appendChild(text);
            if (includeLink) {
                const link = document.createElement("a");
                link.className = "sync-button sync-button-secondary";
                link.href = "./watch.html";
                link.textContent = "前往手錶模式";
                empty.appendChild(link);
            }
            elements.list.appendChild(empty);
        }

        function renderList() {
            elements.list.replaceChildren();
            elements.limitMessage.hidden = state.records.length <= DISPLAY_LIMIT;
            if (!state.records.length) {
                renderEmpty("尚無同步紀錄，請先前往手錶模式執行同步。", true);
                return;
            }
            const matches = filteredRecords();
            if (!matches.length) {
                renderEmpty("目前篩選條件沒有符合的紀錄。", false);
                return;
            }
            matches.forEach(function (record) {
                try {
                    elements.list.appendChild(createRecord(record));
                } catch (error) {
                    const damaged = document.createElement("article");
                    damaged.className = "sync-record sync-message";
                    damaged.textContent = "此筆紀錄格式有誤，無法完整顯示。";
                    elements.list.appendChild(damaged);
                }
            });
        }

        function loadPage(successMessage) {
            if (!successMessage) clearMessage();
            const service = window.DeviceHealthService;
            if (!service
                || typeof service.getRecordsByUser !== "function"
                || typeof service.getSyncSummary !== "function") {
                state.records = [];
                setSummary({});
                updateDeviceOptions();
                renderList();
                showMessage("尚未建立裝置健康資料服務。");
                return;
            }
            try {
                const records = service.getRecordsByUser(state.user.id);
                state.records = Array.isArray(records) ? records.slice().sort(function (a, b) {
                    return recordTime(b) - recordTime(a);
                }) : [];
            } catch (error) {
                state.records = [];
                showMessage("無法讀取同步紀錄：" + safeText(error && error.message, "未知錯誤"));
            }
            try {
                setSummary(service.getSyncSummary(state.user.id));
            } catch (error) {
                setSummary({});
                showMessage("無法讀取同步摘要：" + safeText(error && error.message, "未知錯誤"));
            }
            updateDeviceOptions();
            renderList();
            if (successMessage) showMessage(successMessage, "success");
        }

        function showClearConfirmation() {
            elements.confirm.hidden = false;
            elements.confirmClear.focus();
        }

        function hideClearConfirmation() {
            elements.confirm.hidden = true;
            elements.clearButton.focus();
        }

        function clearCurrentUserRecords() {
            const service = window.DeviceHealthService;
            if (!service || typeof service.clearRecordsByUser !== "function") {
                elements.confirm.hidden = true;
                showMessage("尚未建立裝置健康資料服務。");
                return;
            }
            try {
                service.clearRecordsByUser(state.user.id);
                elements.confirm.hidden = true;
                loadPage("已清除目前使用者的同步紀錄");
            } catch (error) {
                elements.confirm.hidden = true;
                showMessage("清除同步紀錄失敗：" + safeText(error && error.message, "未知錯誤"));
            }
        }

        [elements.typeFilter, elements.statusFilter, elements.deviceFilter].forEach(function (filter) {
            filter.addEventListener("change", renderList);
        });
        elements.clearButton.addEventListener("click", showClearConfirmation);
        elements.cancelClear.addEventListener("click", hideClearConfirmation);
        elements.confirmClear.addEventListener("click", clearCurrentUserRecords);
        loadPage();
    });
})();
