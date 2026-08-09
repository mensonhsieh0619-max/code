(function () {
    "use strict";

    document.addEventListener("DOMContentLoaded", function () {
        const LOGIN_KEY = "ai_health_platform_login_state_v2";
        const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
        const SVG_NS = "http://www.w3.org/2000/svg";
        const elements = {
            user: document.getElementById("insights-user"),
            score: document.getElementById("insights-score"),
            status: document.getElementById("insights-status"),
            latestSync: document.getElementById("insights-latest-sync"),
            syncCount: document.getElementById("insights-sync-count"),
            advice: document.getElementById("insights-advice"),
            heart: document.getElementById("insights-heart"),
            steps: document.getElementById("insights-steps"),
            sleep: document.getElementById("insights-sleep"),
            battery: document.getElementById("insights-battery"),
            lastUpdate: document.getElementById("insights-last-update"),
            statSync: document.getElementById("insights-stat-sync"),
            successRate: document.getElementById("insights-success-rate"),
            averageHeart: document.getElementById("insights-average-heart"),
            averageSleep: document.getElementById("insights-average-sleep"),
            totalSteps: document.getElementById("insights-total-steps"),
            heartChart: document.getElementById("insights-heart-chart"),
            stepsChart: document.getElementById("insights-steps-chart"),
            sleepChart: document.getElementById("insights-sleep-chart"),
            message: document.getElementById("insights-message")
        };
        const user = currentUser();
        elements.user.textContent = user.name;

        function text(value, fallback) {
            if (value === null || value === undefined || String(value).trim() === "") return fallback;
            return String(value);
        }

        function currentUser() {
            const guest = { id: "guest", name: "訪客模式" };
            try {
                const raw = window.localStorage.getItem(LOGIN_KEY);
                if (!raw) return guest;
                const stored = JSON.parse(raw);
                if (!stored || typeof stored !== "object" || Array.isArray(stored)) return guest;
                const loginAt = Number(stored.loginAt);
                if (Number.isFinite(loginAt) && Date.now() - loginAt > SESSION_MAX_AGE_MS) return guest;
                const current = stored.currentAccount;
                if (!current || typeof current !== "object" || Array.isArray(current)) return guest;
                const currentId = text(current.id || current.userId, "");
                const currentUsername = text(current.username || current.account, "");
                let account = current;
                if (Array.isArray(stored.accounts)) {
                    const match = stored.accounts.find(function (candidate) {
                        if (!candidate || typeof candidate !== "object") return false;
                        const id = text(candidate.id || candidate.userId, "");
                        const username = text(candidate.username || candidate.account, "");
                        return (currentId && id === currentId) || (currentUsername && username === currentUsername);
                    });
                    if (match) account = match;
                }
                const id = text(account.id || account.userId || currentId, "");
                if (!id) return guest;
                return {
                    id: id,
                    name: text(account.displayName || account.name || account.username || account.account, id)
                };
            } catch (error) {
                return guest;
            }
        }

        function showError(message) {
            elements.message.textContent = message;
            elements.message.hidden = false;
        }

        function numeric(value) {
            const number = Number(value);
            return Number.isFinite(number) ? number : null;
        }

        function dateNumber(record) {
            if (!record || typeof record !== "object") return 0;
            const date = new Date(record.syncedAt || record.measuredAt || record.createdAt || "");
            return Number.isFinite(date.getTime()) ? date.getTime() : 0;
        }

        function formatDate(value) {
            if (!value) return "尚未同步";
            const date = new Date(value);
            if (!Number.isFinite(date.getTime())) return "日期無效";
            return date.toLocaleString("zh-TW", {
                year: "numeric", month: "2-digit", day: "2-digit",
                hour: "2-digit", minute: "2-digit", hour12: false
            });
        }

        function isToday(record) {
            const value = record && (record.measuredAt || record.syncedAt || record.createdAt);
            if (!value) return false;
            const date = new Date(value);
            if (!Number.isFinite(date.getTime())) return false;
            const now = new Date();
            return date.getFullYear() === now.getFullYear()
                && date.getMonth() === now.getMonth()
                && date.getDate() === now.getDate();
        }

        function isSuccess(value) {
            const status = text(value, "").toLowerCase();
            return status === "success" || status === "同步成功";
        }

        function average(values) {
            return values.length ? values.reduce(function (sum, value) { return sum + value; }, 0) / values.length : 0;
        }

        function calculateScore(heart, steps, sleep) {
            let score = 0;
            if (sleep !== null && sleep >= 7 && sleep <= 9) score += 40;
            if (steps !== null && steps >= 8000) score += 30;
            if (heart !== null && heart >= 60 && heart <= 100) score += 30;
            return Math.max(0, Math.min(100, score));
        }

        function healthStatus(score) {
            if (score >= 90) return "Excellent";
            if (score >= 80) return "Good";
            if (score >= 60) return "Fair";
            return "Need Attention";
        }

        function renderAdvice(heart, steps, sleep) {
            const advice = [];
            if (sleep === null || sleep < 7) advice.push("建議今晚提早休息。");
            if (steps === null || steps < 8000) advice.push("建議增加步行30分鐘。");
            if (heart !== null && heart > 100) advice.push("建議放鬆並休息。");
            if (!advice.length) advice.push("今天維持得很好。");
            elements.advice.replaceChildren();
            advice.forEach(function (message) {
                const item = document.createElement("li");
                item.textContent = message;
                elements.advice.appendChild(item);
            });
        }

        function svgElement(name, attributes) {
            const element = document.createElementNS(SVG_NS, name);
            Object.keys(attributes || {}).forEach(function (key) {
                element.setAttribute(key, String(attributes[key]));
            });
            return element;
        }

        function chartRecords(records, dataType) {
            return records.filter(function (record) {
                return record && record.dataType === dataType && numeric(record.value) !== null;
            }).sort(function (a, b) { return dateNumber(a) - dateNumber(b); }).slice(-7);
        }

        function renderEmptyChart(container) {
            const empty = document.createElement("p");
            empty.className = "insights-chart-empty";
            empty.textContent = "尚無可繪製的資料";
            container.replaceChildren(empty);
        }

        function labelFor(record, index) {
            const date = new Date(record.measuredAt || record.syncedAt || record.createdAt || "");
            return Number.isFinite(date.getTime())
                ? (date.getMonth() + 1) + "/" + date.getDate()
                : String(index + 1);
        }

        function renderLineChart(container, records) {
            if (!records.length) { renderEmptyChart(container); return; }
            const width = 320, height = 190, left = 36, right = 12, top = 18, bottom = 30;
            const values = records.map(function (record) { return numeric(record.value); });
            const rawMin = Math.min.apply(null, values), rawMax = Math.max.apply(null, values);
            const padding = rawMin === rawMax ? Math.max(5, rawMin * 0.1) : (rawMax - rawMin) * 0.15;
            const min = Math.max(0, rawMin - padding), max = rawMax + padding;
            const svg = svgElement("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": "最近七次心率折線圖" });
            [0, 0.5, 1].forEach(function (ratio) {
                const y = top + (height - top - bottom) * ratio;
                svg.appendChild(svgElement("line", { x1: left, y1: y, x2: width - right, y2: y, class: "insights-grid-line" }));
                const label = svgElement("text", { x: 2, y: y + 3 });
                label.textContent = String(Math.round(max - (max - min) * ratio));
                svg.appendChild(label);
            });
            const points = values.map(function (value, index) {
                const x = records.length === 1 ? (left + width - right) / 2 : left + index * (width - left - right) / (records.length - 1);
                const y = top + (max - value) * (height - top - bottom) / Math.max(1, max - min);
                return { x: x, y: y, value: value };
            });
            svg.appendChild(svgElement("polyline", {
                points: points.map(function (point) { return point.x + "," + point.y; }).join(" "),
                class: "insights-line"
            }));
            points.forEach(function (point, index) {
                const circle = svgElement("circle", { cx: point.x, cy: point.y, r: 4, class: "insights-point" });
                const title = svgElement("title");
                title.textContent = labelFor(records[index], index) + "：" + point.value + " bpm";
                circle.appendChild(title);
                svg.appendChild(circle);
                const label = svgElement("text", { x: point.x, y: height - 8, "text-anchor": "middle" });
                label.textContent = labelFor(records[index], index);
                svg.appendChild(label);
            });
            container.replaceChildren(svg);
        }

        function renderBarChart(container, records, ariaLabel, unit, sleepClass) {
            if (!records.length) { renderEmptyChart(container); return; }
            const width = 320, height = 190, left = 34, right = 10, top = 18, bottom = 30;
            const values = records.map(function (record) { return numeric(record.value); });
            const max = Math.max(1, Math.max.apply(null, values) * 1.12);
            const plotWidth = width - left - right;
            const slot = plotWidth / records.length;
            const barWidth = Math.max(5, Math.min(28, slot * 0.58));
            const svg = svgElement("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": ariaLabel });
            [0, 0.5, 1].forEach(function (ratio) {
                const y = top + (height - top - bottom) * ratio;
                svg.appendChild(svgElement("line", { x1: left, y1: y, x2: width - right, y2: y, class: "insights-grid-line" }));
                const label = svgElement("text", { x: 2, y: y + 3 });
                label.textContent = String(Math.round(max * (1 - ratio)));
                svg.appendChild(label);
            });
            records.forEach(function (record, index) {
                const value = values[index];
                const barHeight = value / max * (height - top - bottom);
                const x = left + slot * index + (slot - barWidth) / 2;
                const y = height - bottom - barHeight;
                const bar = svgElement("rect", {
                    x: x, y: y, width: barWidth, height: barHeight,
                    rx: 3, class: sleepClass ? "insights-bar insights-bar-sleep" : "insights-bar"
                });
                const title = svgElement("title");
                title.textContent = labelFor(record, index) + "：" + value.toLocaleString("zh-TW") + " " + unit;
                bar.appendChild(title);
                svg.appendChild(bar);
                const label = svgElement("text", { x: x + barWidth / 2, y: height - 8, "text-anchor": "middle" });
                label.textContent = labelFor(record, index);
                svg.appendChild(label);
            });
            container.replaceChildren(svg);
        }

        function latestValue(service, dataType) {
            try {
                const record = service.getLatestRecord(user.id, dataType);
                return record && typeof record === "object" ? record : null;
            } catch (error) {
                showError("部分最新資料無法讀取。" );
                return null;
            }
        }

        function initialize() {
            const service = window.DeviceHealthService;
            if (!service
                || typeof service.getRecordsByUser !== "function"
                || typeof service.getLatestRecord !== "function"
                || typeof service.getSyncSummary !== "function") {
                showError("尚未建立裝置健康資料服務。");
                renderAdvice(null, null, null);
                renderEmptyChart(elements.heartChart);
                renderEmptyChart(elements.stepsChart);
                renderEmptyChart(elements.sleepChart);
                return;
            }

            let records = [];
            let summary = {};
            try {
                const result = service.getRecordsByUser(user.id);
                records = Array.isArray(result) ? result.filter(function (record) {
                    return record && typeof record === "object";
                }) : [];
            } catch (error) {
                showError("無法讀取健康洞察資料。" );
            }
            try {
                summary = service.getSyncSummary(user.id) || {};
            } catch (error) {
                showError("無法讀取同步摘要。" );
            }

            const latestHeart = latestValue(service, "heart-rate");
            const latestSteps = latestValue(service, "steps");
            const latestSleep = latestValue(service, "sleep-duration");
            const latestBattery = latestValue(service, "battery-level");
            const heart = numeric(latestHeart && latestHeart.value);
            const steps = numeric(latestSteps && latestSteps.value);
            const sleep = numeric(latestSleep && latestSleep.value);
            const battery = numeric(latestBattery && latestBattery.value);
            const today = records.filter(isToday);
            function latestTodayValue(dataType) {
                const record = today.filter(function (item) {
                    return item.dataType === dataType && numeric(item.value) !== null;
                }).sort(function (a, b) { return dateNumber(b) - dateNumber(a); })[0];
                return record ? numeric(record.value) : null;
            }
            const todayHeartValue = latestTodayValue("heart-rate");
            const todayStepsValue = latestTodayValue("steps");
            const todaySleepValue = latestTodayValue("sleep-duration");
            const score = calculateScore(todayHeartValue, todayStepsValue, todaySleepValue);
            const latestRecords = [latestHeart, latestSteps, latestSleep, latestBattery].filter(Boolean).sort(function (a, b) {
                return dateNumber(b) - dateNumber(a);
            });
            const latestUpdate = latestRecords[0]
                ? latestRecords[0].syncedAt || latestRecords[0].measuredAt || latestRecords[0].createdAt
                : summary.latestSyncAt;

            elements.score.textContent = String(score);
            elements.status.textContent = healthStatus(score);
            elements.latestSync.textContent = formatDate(summary.latestSyncAt);
            elements.syncCount.textContent = String(Math.max(0, Number(summary.todaySyncCount) || 0));
            elements.statSync.textContent = elements.syncCount.textContent;
            elements.heart.textContent = heart === null ? "--" : heart.toLocaleString("zh-TW");
            elements.steps.textContent = steps === null ? "--" : steps.toLocaleString("zh-TW");
            elements.sleep.textContent = sleep === null ? "--" : sleep.toLocaleString("zh-TW");
            elements.battery.textContent = battery === null ? "--" : battery.toLocaleString("zh-TW");
            elements.lastUpdate.textContent = "最後更新：" + formatDate(latestUpdate);
            renderAdvice(todayHeartValue, todayStepsValue, todaySleepValue);

            const todaySuccess = today.filter(function (record) { return isSuccess(record.syncStatus); }).length;
            const todayHeart = today.filter(function (record) { return record.dataType === "heart-rate"; }).map(function (record) { return numeric(record.value); }).filter(function (value) { return value !== null; });
            const todaySleep = today.filter(function (record) { return record.dataType === "sleep-duration"; }).map(function (record) { return numeric(record.value); }).filter(function (value) { return value !== null; });
            const todaySteps = today.filter(function (record) { return record.dataType === "steps"; }).map(function (record) { return numeric(record.value); }).filter(function (value) { return value !== null; });
            const successRate = today.length ? Math.round(todaySuccess / today.length * 100) : 0;
            elements.successRate.textContent = successRate + "%";
            elements.averageHeart.textContent = (todayHeart.length ? average(todayHeart).toFixed(1) : "0") + " bpm";
            elements.averageSleep.textContent = (todaySleep.length ? average(todaySleep).toFixed(1) : "0") + " 小時";
            elements.totalSteps.textContent = todaySteps.reduce(function (sum, value) { return sum + value; }, 0).toLocaleString("zh-TW") + " 步";

            renderLineChart(elements.heartChart, chartRecords(records, "heart-rate"));
            renderBarChart(elements.stepsChart, chartRecords(records, "steps"), "最近七次步數柱狀圖", "步", false);
            renderBarChart(elements.sleepChart, chartRecords(records, "sleep-duration"), "最近七次睡眠柱狀圖", "小時", true);
        }

        initialize();
    });
})();
