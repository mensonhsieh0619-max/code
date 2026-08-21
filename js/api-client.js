/**
 * HealthDB —— 前端資料同步層。
 *
 * 這支檔案是「瀏覽器 localStorage」與「後端 JSON 資料庫」之間唯一的橋。
 * 必須在其他所有 js/ 檔案之前載入。
 *
 * ── 為什麼不是「整包上傳、整包下載」──────────────────────────────
 * 最直覺的做法是每次存檔就把整個 state 丟給伺服器覆蓋。但四個角色同時上線時，
 * 後送出的人會把對方剛新增的資料整個洗掉（lost update）。
 * 所以這裡改成：比對「上次伺服器狀態」與「現在的 state」，算出差異後
 * 只送出 upsert／delete 這種以 id 為單位的操作，伺服器再逐筆合併。
 * 這樣兩個人同時改不同筆資料完全不會互相覆蓋。
 *
 * 好處是：原本 54 處呼叫 saveState() 的程式碼一行都不用改，
 * 差異由這裡自動算出來，不會有「漏改某個按鈕」的問題。
 *
 * ── 離線 ────────────────────────────────────────────────────────
 * 連不到伺服器時一切照舊走 localStorage，不會壞。恢復連線後，
 * 因為差異是拿「現在的 state」跟「上次伺服器狀態」比，離線期間的所有修改
 * 會在下一次同步時自動補送，不需要額外的待送佇列。
 */

(function () {
    "use strict";

    // ── 綱要：必須與 server/schema.js 一致 ──────────────────────────
    const COLLECTIONS = [
        "accounts", "healthRecords", "patientProfiles", "authorizations", "registrations",
        "trainingRecords", "nutritionRecords", "blockchainLogs", "notifications",
        "auditLogs", "professionalAdvices", "careTeamMessages", "assistantMessages",
        "fhirSyncLogs", "devices", "deviceData", "deviceSyncLogs",
        "fhirDevices", "fhirDeviceObservations",
        "deviceRecords", "aiAdvice",
        // 跨系統互通。與 server/schema.js 一字不差 —— 漏掉任何一邊，新集合就不會同步。
        "externalSystems", "interopInbox", "serviceRequests",
        "procedures", "detectedIssues", "interopLogs"
    ];
    const SINGLETONS = [
        "patient", "hapiServerUrl", "collaborationSeedVersion",
        // 手錶輕量版的兩份資料是以 userId 為鍵的物件、不是陣列，整份覆蓋即可
        "watchLite", "watchLiteSync"
    ];
    /** 各集合的主鍵欄位（未列出者用 "id"）。必須與 server/schema.js 一致。 */
    const COLLECTION_KEYS = { deviceRecords: "recordId" };
    const keyOf = (collection) => COLLECTION_KEYS[collection] || "id";

    const CACHE_KEY = "ai_health_db_cache_v1";
    const POLL_INTERVAL_MS = 4000;   // 其他角色的修改多久會出現在畫面上
    const PUSH_DEBOUNCE_MS = 250;    // 連續 saveState() 合併成一次請求
    const REQUEST_TIMEOUT_MS = 8000;      // 資料庫同步：本機請求，8 秒綽綽有餘
    // AI 請求要等 OpenAI 生成，10-20 秒是常態。沿用 8 秒的話瀏覽器會在
    // 伺服器回應前就自己中斷，畫面上出現 "signal is aborted without reason"
    // 這種看不懂的錯誤 —— 而且只在模型比較慢的時候才發生，最難重現。
    // 設得比伺服器端的 30 秒逾時再長一些，讓伺服器有機會回傳它翻譯過的錯誤訊息。
    const AI_TIMEOUT_MS = 45000;

    const API = (path) => `${window.location.origin}/api${path}`;

    // ── 工具 ────────────────────────────────────────────────────────

    const clone = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

    /**
     * 鍵值排序後再序列化。
     * 若直接用 JSON.stringify 比對，物件只是鍵的順序不同就會被判定成「有異動」，
     * 造成每次載入都送一次沒必要的同步，嚴重時會變成無窮同步迴圈。
     */
    function stableStringify(value) {
        if (value === null || typeof value !== "object") return JSON.stringify(value);
        if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
        const keys = Object.keys(value).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
    }

    const sameValue = (a, b) => stableStringify(a) === stableStringify(b);

    /** 整個陣列每一筆都有主鍵才能做逐筆合併；否則只能整份取代。 */
    function hasStableIds(list, key) {
        return Array.isArray(list) && list.every((item) => item && item[key] !== undefined && item[key] !== null);
    }

    async function request(path, options = {}) {
        const { timeoutMs = REQUEST_TIMEOUT_MS, ...init } = options;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(API(path), {
                ...init,
                headers: { "Content-Type": "application/json", ...(init.headers || {}) },
                signal: controller.signal
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
                const error = new Error(body.error || `HTTP ${response.status}`);
                error.status = response.status;
                error.handled = true;   // 伺服器有回應，不算離線
                throw error;
            }
            return body;
        } catch (error) {
            if (error.name === "AbortError") {
                const timeout = new Error(`請求逾時（超過 ${Math.round(timeoutMs / 1000)} 秒），請稍後再試。`);
                timeout.status = 408;
                timeout.handled = true;
                throw timeout;
            }
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }

    // ── 差異計算 ────────────────────────────────────────────────────

    /**
     * 比對單一集合，產出 upsert / delete / replace 操作。
     * 沒有 id 可依循的集合退回「整份取代」。
     */
    function diffCollection(name, before, after) {
        const ops = [];
        const prev = Array.isArray(before) ? before : [];
        const next = Array.isArray(after) ? after : [];
        const key = keyOf(name);

        if (!hasStableIds(prev, key) || !hasStableIds(next, key)) {
            if (!sameValue(prev, next)) ops.push({ type: "replace", collection: name, records: next });
            return ops;
        }

        const prevById = new Map(prev.map((item) => [String(item[key]), item]));
        const upserts = [];
        const seen = new Set();

        for (const record of next) {
            const id = String(record[key]);
            seen.add(id);
            const existing = prevById.get(id);
            if (!existing || !sameValue(existing, record)) upserts.push(record);
        }
        const deletes = [...prevById.keys()].filter((key) => !seen.has(key));

        if (upserts.length) ops.push({ type: "upsert", collection: name, records: upserts });
        if (deletes.length) ops.push({ type: "delete", collection: name, ids: deletes });
        return ops;
    }

    function diffAll(before, after) {
        const ops = [];
        for (const name of COLLECTIONS) {
            ops.push(...diffCollection(name, before.collections[name], after.collections[name]));
        }
        for (const name of SINGLETONS) {
            if (after.singletons[name] === undefined) continue;
            if (!sameValue(before.singletons[name], after.singletons[name])) {
                ops.push({ type: "singleton", name, value: after.singletons[name] });
            }
        }
        return ops;
    }

    // ── HealthDB ────────────────────────────────────────────────────

    const listeners = [];
    let pushTimer = null;
    let pollTimer = null;
    /** 同步佇列的尾端。所有同步請求依序執行，避免互相覆蓋或被丟棄。 */
    let syncChain = Promise.resolve();
    /**
     * 尚未送出的操作。
     * replace()／setSingleton() 這類「直接改 data」的呼叫會就地覆蓋掉差異比對的
     * 基準，事後就算不出差異了，所以它們必須在當下就把操作記在這裡。
     * 以 state 為基礎的 saveState() 則不需要，差異能在推送當下重算。
     */
    let pendingOps = [];

    const HealthDB = {
        /** 後端是否連得上。連不上就純本機運作。 */
        online: false,
        /** 伺服器目前的版本號。 */
        rev: 0,
        /** 上一次已知的伺服器狀態，同時也是差異比對的基準。 */
        data: { collections: {}, singletons: {} },
        /** init() 完成的 Promise，其他模組可以 await。 */
        ready: null,
        /**
         * 是否曾經成功與伺服器對齊過。
         * 在第一次成功拉取之前一律不准推送 —— 否則一台全新的瀏覽器會拿
         * 它本機的預設 Demo 資料（帳號 4 筆、健康紀錄 3 筆）去 upsert，
         * 把伺服器上完整的共用資料（8 筆、17 筆）覆蓋成殘缺版本。
         */
        everSynced: false,

        // ── 集合層 API（給沒有 shared.js 的頁面用，例如手錶模式）──

        get(name) {
            return clone(this.data.collections[name]) || [];
        },

        /** 整份取代某個集合並排程同步。 */
        replace(name, records) {
            const next = clone(records) || [];
            pendingOps.push(...diffCollection(name, this.data.collections[name], next));
            this.data.collections[name] = next;
            this.saveCache();
            this.schedulePush();
        },

        /** 讀取單例欄位（例如手錶模式那份以 userId 為鍵的物件）。 */
        getSingleton(name, fallback) {
            const value = this.data.singletons[name];
            return value === undefined ? fallback : clone(value);
        },

        /** 寫入單例欄位並排程同步。 */
        setSingleton(name, value) {
            const next = clone(value);
            if (!sameValue(this.data.singletons[name], next)) {
                pendingOps.push({ type: "singleton", name, value: next });
            }
            this.data.singletons[name] = next;
            this.saveCache();
            this.schedulePush();
        },

        // ── 快取 ────────────────────────────────────────────────

        saveCache() {
            try {
                localStorage.setItem(CACHE_KEY, JSON.stringify({ rev: this.rev, ...this.data }));
            } catch (error) {
                console.warn("[HealthDB] 快取寫入失敗（可能是 localStorage 已滿）", error);
            }
        },

        loadCache() {
            const empty = { collections: {}, singletons: {} };
            for (const name of COLLECTIONS) empty.collections[name] = [];
            try {
                const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
                if (!raw) return empty;
                for (const name of COLLECTIONS) {
                    if (Array.isArray(raw.collections?.[name])) empty.collections[name] = raw.collections[name];
                }
                for (const name of SINGLETONS) {
                    if (raw.singletons?.[name] !== undefined) empty.singletons[name] = raw.singletons[name];
                }
                this.rev = Number(raw.rev) || 0;
            } catch (error) {
                console.warn("[HealthDB] 快取解析失敗，改用空資料", error);
            }
            return empty;
        },

        // ── 伺服器往返 ──────────────────────────────────────────

        adopt(payload) {
            if (!payload || payload.unchanged) return false;
            const changed = payload.rev !== this.rev ||
                !sameValue(payload.collections, this.data.collections) ||
                !sameValue(payload.singletons, this.data.singletons);
            this.rev = payload.rev;
            for (const name of COLLECTIONS) {
                this.data.collections[name] = Array.isArray(payload.collections?.[name])
                    ? payload.collections[name] : [];
            }
            this.data.singletons = payload.singletons || {};
            this.saveCache();
            return changed;
        },

        async init() {
            this.data = this.loadCache();
            try {
                const payload = await request("/db");
                this.adopt(payload);
                this.online = true;
                this.everSynced = true;
                console.log(`[HealthDB] 已連線後端，rev=${this.rev}`);
            } catch (error) {
                this.online = false;
                console.warn("[HealthDB] 後端未連線，改用本機 localStorage 模式。", error.message);
            }
            this.emit();
            return this.online;
        },

        /**
         * 對外的同步入口。
         *
         * 所有同步都排進同一條 Promise 佇列依序執行。
         * 先前的寫法是「已有請求在跑就直接回傳那個請求」，看起來像去重，
         * 實際上會把這一次要送的資料整批丟掉 —— 每當 4 秒輪詢剛好和使用者
         * 的存檔重疊，那次修改就無聲消失。這種只在時序重疊時才發生的錯誤
         * 最難事後追查，所以改成排隊，不丟工作。
         */
        sync(nextShared) {
            const task = syncChain.then(() => this.syncOnce(nextShared));
            syncChain = task.catch(() => {});
            return task;
        },

        /** 一次同步循環：有本機差異就推送，沒有就拉取更新。 */
        async syncOnce(nextShared) {
            try {
                // 還沒跟伺服器對齊過（例如開站時後端沒開、之後才啟動）：
                // 一律先拉取，並丟掉這段期間累積的操作，因為它們是拿
                // 錯誤的基準算出來的。
                if (!this.everSynced) {
                    const payload = await request("/db");
                    this.adopt(payload);
                    this.online = true;
                    this.everSynced = true;
                    pendingOps = [];
                    this.pendingShared = null;
                    this.emit();
                    return true;
                }

                // 有排程中、尚未送出的推送時，把這次拉取升級成推送。
                // 否則拉取回來的舊資料會覆蓋掉使用者剛改好、還在去抖動等待中的內容。
                if (!nextShared && this.pendingShared) {
                    nextShared = this.pendingShared;
                    this.pendingShared = null;
                    clearTimeout(pushTimer);
                }

                let changed = false;
                const ops = pendingOps.concat(nextShared ? diffAll(this.data, nextShared) : []);
                if (ops.length) {
                    // 先清空待送佇列再送出：若請求失敗，本機 data 仍保有最新值，
                    // 下一輪 saveState() 的差異比對會自然把它補回去。
                    pendingOps = [];
                    const payload = await request("/sync", { method: "POST", body: JSON.stringify({ ops }) });
                    this.adopt(payload);
                    this.online = true;
                    changed = true;
                }
                if (!changed) {
                    const payload = await request(`/db?since=${this.rev}`);
                    if (this.adopt(payload)) changed = true;
                    this.online = true;
                }
                if (changed) this.emit();
                return changed;
            } catch (error) {
                if (!error.handled) {
                    this.online = false;
                } else {
                    console.warn("[HealthDB] 同步被伺服器拒絕：", error.message);
                    // 409（例如帳號名稱重複）代表這批資料伺服器永遠不會接受。
                    // 如果只是記下來就算了，下一次差異比對會拿同一份 state
                    // 再算出同一批操作、再被拒一次 —— 這台瀏覽器從此所有修改
                    // 都同步不上去，而畫面上完全看不出來。
                    // 因此把伺服器端已存在的版本重新拉回來，讓本機對齊它。
                    if (error.status === 409) {
                        this.everSynced = false;
                        this.pendingShared = null;
                        pendingOps = [];
                        if (typeof window !== "undefined" && typeof window.showToast === "function") {
                            window.showToast(`同步被拒絕：${error.message}，已重新載入伺服器資料。`);
                        }
                    }
                }
                this.emit();
                return false;
            }
        },

        /** 由 saveState() 觸發，去抖動後推送。 */
        schedulePush(nextShared) {
            if (nextShared) this.pendingShared = nextShared;
            clearTimeout(pushTimer);
            pushTimer = setTimeout(() => {
                const shared = this.pendingShared;
                this.pendingShared = null;
                this.sync(shared || null);
            }, PUSH_DEBOUNCE_MS);
        },

        startPolling() {
            if (pollTimer) return;
            pollTimer = setInterval(() => {
                if (document.hidden) return;      // 分頁在背景就不用一直問
                this.sync(null);
            }, POLL_INTERVAL_MS);
            // 切回分頁時立刻補一次，不用等下一輪
            document.addEventListener("visibilitychange", () => {
                if (!document.hidden) this.sync(null);
            });
            window.addEventListener("online", () => this.sync(null));
        },

        async reset() {
            const payload = await request("/reset", { method: "POST" });
            this.adopt(payload);
            this.emit();
            return payload;
        },

        async login(username, passwordHash) {
            return request("/login", { method: "POST", body: JSON.stringify({ username, passwordHash }) });
        },

        async register(account) {
            return request("/register", { method: "POST", body: JSON.stringify({ account }) });
        },

        // ── 事件 ────────────────────────────────────────────────

        onChange(callback) {
            if (typeof callback === "function") listeners.push(callback);
        },

        emit() {
            for (const callback of listeners) {
                try { callback(this); } catch (error) { console.error("[HealthDB] 監聽器錯誤", error); }
            }
        },

        // ── 與 shared.js 的 state 對接 ──────────────────────────

        /** 從 state 取出要同步的部分。state 沒有的欄位沿用伺服器現值，避免被誤判成刪除。 */
        extractShared(state) {
            const out = { collections: {}, singletons: {} };
            for (const name of COLLECTIONS) {
                out.collections[name] = Array.isArray(state[name])
                    ? state[name]
                    : (this.data.collections[name] || []);
            }
            for (const name of SINGLETONS) {
                out.singletons[name] = state[name] !== undefined
                    ? state[name]
                    : this.data.singletons[name];
            }
            return clone(out);
        },

        /** 把伺服器資料寫回 state（只覆蓋共用欄位，登入身分等 session 欄位不動）。 */
        applyToState(state) {
            for (const name of COLLECTIONS) {
                state[name] = clone(this.data.collections[name]) || [];
            }
            for (const name of SINGLETONS) {
                if (this.data.singletons[name] !== undefined) {
                    state[name] = clone(this.data.singletons[name]);
                }
            }
            return state;
        },

        COLLECTIONS,
        SINGLETONS
    };

    // ── HealthAI：OpenAI 功能的前端入口 ──────────────────────────────
    //
    // 這裡沒有、也永遠不會有 API 金鑰。金鑰只存在伺服器的環境變數，
    // 前端一律透過自家後端的 /api/ai/* 代理端點呼叫。

    const HealthAI = {
        /** 伺服器是否已設定金鑰。未啟用時前端會沿用原本的規則式回覆。 */
        enabled: false,
        model: null,
        /** status 查詢完成的 Promise。 */
        ready: null,

        async init() {
            try {
                const status = await request("/ai/status");
                this.enabled = Boolean(status.enabled);
                this.model = status.model;
                console.log(this.enabled
                    ? `[HealthAI] 已啟用，模型：${this.model}`
                    : "[HealthAI] 未啟用（伺服器未設定 OPENAI_API_KEY），使用內建規則式回覆");
            } catch (error) {
                this.enabled = false;
                console.warn("[HealthAI] 無法取得 AI 狀態：", error.message);
            }
            return this.enabled;
        },

        /** AI 助理對話。history 為 [{ role: "user"|"assistant", content }]。 */
        async chat(history, profile) {
            return request("/ai/chat", {
                method: "POST",
                timeoutMs: AI_TIMEOUT_MS,
                body: JSON.stringify({ messages: history, profile })
            });
        },

        /** 產生健康建議文字。 */
        async analysis(profile) {
            return request("/ai/analysis", {
                method: "POST",
                timeoutMs: AI_TIMEOUT_MS,
                body: JSON.stringify({ profile })
            });
        }
    };

    window.HealthAI = HealthAI;

    // ── 連線狀態指示器 ──────────────────────────────────────────────
    //
    // 放在這裡而不是 shared.js，是因為手錶模式、健康洞察、同步紀錄這幾頁
    // 並不載入 shared.js，但同樣需要看得出資料到底有沒有進資料庫。
    // 樣式一併用 JS 注入，才不必去改十一支 CSS。

    const BADGE_CSS = `
        #db-connection-badge {
            position: fixed; left: 16px; bottom: 16px; z-index: 9999;
            display: inline-flex; align-items: center; gap: 8px;
            padding: 8px 14px; border-radius: 999px; cursor: pointer;
            font: 500 13px/1.2 system-ui, "Noto Sans TC", sans-serif;
            border: 1px solid transparent; user-select: none;
            box-shadow: 0 4px 14px rgba(15, 23, 42, .18);
            transition: transform .15s ease, opacity .15s ease;
        }
        #db-connection-badge:hover { transform: translateY(-2px); }
        #db-connection-badge small { opacity: .75; font-weight: 400; }
        #db-connection-badge .db-dot {
            width: 8px; height: 8px; border-radius: 50%; flex: none;
        }
        .db-badge-online  { background: #ecfdf5; color: #065f46; border-color: #a7f3d0; }
        .db-badge-online  .db-dot { background: #10b981; box-shadow: 0 0 0 3px rgba(16,185,129,.2); }
        .db-badge-offline { background: #fff7ed; color: #9a3412; border-color: #fed7aa; }
        .db-badge-offline .db-dot { background: #f97316; box-shadow: 0 0 0 3px rgba(249,115,22,.2); }
        .db-badge-syncing { opacity: .6; }
        @media (prefers-color-scheme: dark) {
            .db-badge-online  { background: #052e21; color: #6ee7b7; border-color: #065f46; }
            .db-badge-offline { background: #3b1d06; color: #fdba74; border-color: #9a3412; }
        }
    `;

    function renderBadge() {
        if (!document.body) return;
        let style = document.getElementById("db-connection-badge-style");
        if (!style) {
            style = document.createElement("style");
            style.id = "db-connection-badge-style";
            style.textContent = BADGE_CSS;
            document.head.appendChild(style);
        }
        let badge = document.getElementById("db-connection-badge");
        if (!badge) {
            badge = document.createElement("div");
            badge.id = "db-connection-badge";
            badge.title = "點擊立即與資料庫同步";
            badge.addEventListener("click", () => {
                badge.classList.add("db-badge-syncing");
                HealthDB.sync(null).finally(() => badge.classList.remove("db-badge-syncing"));
            });
            document.body.appendChild(badge);
        }
        badge.className = HealthDB.online ? "db-badge db-badge-online" : "db-badge db-badge-offline";
        badge.innerHTML = HealthDB.online
            ? `<span class="db-dot"></span>資料庫已連線 <small>rev ${HealthDB.rev}</small>`
            : `<span class="db-dot"></span>離線模式 <small>僅存本機</small>`;
    }

    HealthDB.onChange(renderBadge);
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", renderBadge);
    } else {
        renderBadge();
    }

    HealthDB.data = HealthDB.loadCache();
    window.HealthDB = HealthDB;
    HealthDB.ready = HealthDB.init();
    HealthAI.ready = HealthAI.init();
})();
