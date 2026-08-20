/**
 * AI 健康追蹤與運動管理平台 —— 後端 API 伺服器。
 *
 * 同時做兩件事：
 *   1. 提供 REST API，把原本散在各瀏覽器 localStorage 的資料集中到一份 JSON 資料庫。
 *   2. 直接托管前端靜態檔（專案根目錄）。
 *
 * 第 2 點是刻意的：前後端同源就完全不會有 CORS 問題，
 * 部署時也只需要開一個 port、跑一個程序。
 *
 * 啟動：node server/server.js
 * 環境變數：PORT（預設 3000）、HOST（預設 0.0.0.0，讓區網其他裝置連得進來）
 */

"use strict";

const express = require("express");
const path = require("path");
const os = require("os");

const db = require("./db");
const ai = require("./ai");
const { COLLECTIONS, SINGLETONS } = require("./schema");

ai.loadEnv();   // 讀取 .env（必須在讀 process.env 之前）

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = path.join(__dirname, "..");

app.use(express.json({ limit: "10mb" }));   // 裝置資料批次上傳可能偏大
app.disable("x-powered-by");

// ─── 密碼處理 ──────────────────────────────────────────────────────────
//
// 帳號的密碼雜湊只留在伺服器，絕不隨 GET /api/db 送到瀏覽器。
// 相對地，前端 upsert 帳號時（例如管理員停用帳號）不會帶 password 欄位，
// 伺服器必須把原本的雜湊保留下來，否則帳號會在一次停用後就再也登不進去。

function stripPasswords(accounts) {
    return accounts.map(({ password, ...rest }) => rest);
}

function publicSnapshot() {
    const snap = db.snapshot();
    snap.collections.accounts = stripPasswords(snap.collections.accounts);
    return snap;
}

/** 補回前端沒帶、但伺服器已有的 password；並擋掉重複 username。 */
function guardAccountOps(ops) {
    const snap = db.snapshot();
    const accounts = snap.collections.accounts;
    const byId = new Map(accounts.map((item) => [String(item.id), item]));

    for (const op of ops) {
        if (op?.type !== "upsert" || op.collection !== "accounts") continue;
        for (const record of op.records || []) {
            const existing = byId.get(String(record.id));
            if (record.password === undefined || record.password === null || record.password === "") {
                if (existing) record.password = existing.password;
            }
            const clash = accounts.find((item) =>
                String(item.id) !== String(record.id) &&
                String(item.username || "").toLowerCase() === String(record.username || "").toLowerCase()
            );
            if (clash) {
                const error = new Error(`帳號名稱「${record.username}」已被使用`);
                error.status = 409;
                throw error;
            }
        }
    }
    return ops;
}

// ─── API ───────────────────────────────────────────────────────────────

/** 健康檢查／前端用來判斷後端在不在線。 */
app.get("/api/health", (req, res) => {
    res.json({ ok: true, rev: db.currentRev(), time: new Date().toISOString() });
});

/** 只回版本號，給輪詢用（比整包資料便宜得多）。 */
app.get("/api/rev", (req, res) => {
    res.json({ rev: db.currentRev() });
});

/**
 * 取得整份資料庫。
 * 帶 ?since=N 時，若版本沒變就回 304 語意的 { rev, unchanged: true }，省頻寬。
 */
app.get("/api/db", (req, res) => {
    const since = Number(req.query.since);
    const rev = db.currentRev();
    if (Number.isFinite(since) && since === rev) {
        return res.json({ rev, unchanged: true });
    }
    res.json(publicSnapshot());
});

/**
 * 套用一批寫入操作。
 * body: { ops: [...] }
 * 回傳套用後的完整資料，讓前端直接對齊伺服器狀態，不必再多打一次 GET。
 */
app.post("/api/sync", async (req, res) => {
    const ops = Array.isArray(req.body?.ops) ? req.body.ops : [];
    if (!ops.length) {
        return res.json({ ...publicSnapshot(), applied: [] });
    }
    try {
        const guarded = guardAccountOps(ops);
        const result = await db.applyOps(guarded);
        res.json({ ...publicSnapshot(), applied: result.applied });
    } catch (error) {
        const status = error.status || 500;
        if (status === 500) console.error("[api] sync 失敗：", error);
        res.status(status).json({ error: error.message || "同步失敗" });
    }
});

/**
 * 伺服器端驗證登入。
 * 前端送出的是 SHA-256 雜湊（與改造前 hashPassword() 相同），明碼不離開瀏覽器。
 */
app.post("/api/login", (req, res) => {
    const username = String(req.body?.username || "").trim().toLowerCase();
    const passwordHash = String(req.body?.passwordHash || "").toLowerCase();
    if (!username || !passwordHash) {
        return res.status(400).json({ error: "缺少帳號或密碼" });
    }
    const account = db.snapshot().collections.accounts
        .find((item) => String(item.username || "").toLowerCase() === username);

    // 帳號不存在與密碼錯誤回同一則訊息，避免洩漏哪些帳號存在。
    if (!account || String(account.password || "").toLowerCase() !== passwordHash) {
        return res.status(401).json({ error: "帳號或密碼錯誤" });
    }
    if (account.status !== "active") {
        return res.status(403).json({ error: "此帳號已停用" });
    }
    const { password, ...safe } = account;
    res.json({ account: safe });
});

/** 註冊：在伺服器端做唯一性檢查，避免兩個人同時搶同一個帳號名稱。 */
app.post("/api/register", async (req, res) => {
    const account = req.body?.account;
    if (!account || !account.id || !account.username || !account.password) {
        return res.status(400).json({ error: "帳號資料不完整" });
    }
    const accounts = db.snapshot().collections.accounts;
    const taken = accounts.some((item) =>
        String(item.username || "").toLowerCase() === String(account.username).toLowerCase());
    if (taken) return res.status(409).json({ error: "此帳號名稱已被註冊" });

    await db.applyOps([{ type: "upsert", collection: "accounts", records: [account] }]);
    const { password, ...safe } = account;
    res.json({ account: safe, rev: db.currentRev() });
});

/** 重置 Demo 資料。 */
app.post("/api/reset", async (req, res) => {
    await db.reset();
    res.json({ ...publicSnapshot(), reset: true });
});

/** 綱要資訊，方便除錯與驗收。 */
app.get("/api/schema", (req, res) => {
    const snap = db.snapshot();
    res.json({
        rev: snap.rev,
        updatedAt: snap.updatedAt,
        collections: COLLECTIONS.map((name) => ({ name, count: snap.collections[name].length })),
        singletons: SINGLETONS
    });
});

// ─── AI（OpenAI 代理）──────────────────────────────────────────────────
//
// 前端永遠不會拿到 API 金鑰，它只跟這幾個端點說話。

const clientIp = (req) =>
    String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket.remoteAddress || "unknown";

/** 前端用來判斷 AI 功能能不能用（不回傳金鑰本身，只回傳有沒有設定）。 */
app.get("/api/ai/status", (req, res) => {
    res.json({
        enabled: ai.isEnabled(),
        model: ai.isEnabled() ? ai.model() : null,
        rateLimit: ai.RATE_LIMIT
    });
});

function aiGuard(req, res) {
    if (!ai.isEnabled()) {
        res.status(503).json({ error: "伺服器尚未設定 OPENAI_API_KEY，AI 功能無法使用。" });
        return false;
    }
    const limited = ai.rateLimit(clientIp(req));
    if (!limited.ok) {
        res.status(429).json({ error: `請求過於頻繁，請於 ${limited.retryAfter} 秒後再試。` });
        return false;
    }
    return true;
}

/** AI 助理對話。body: { messages: [{role, content}], profile } */
app.post("/api/ai/chat", async (req, res) => {
    if (!aiGuard(req, res)) return;
    try {
        const result = await ai.chat(req.body?.messages, req.body?.profile);
        res.json(result);
    } catch (error) {
        console.error(`[ai] chat 失敗（${error.upstream || error.status}）：${error.message}`);
        res.status(error.status || 502).json({ error: error.message });
    }
});

/** 健康分析建議文字。body: { profile } */
app.post("/api/ai/analysis", async (req, res) => {
    if (!aiGuard(req, res)) return;
    try {
        const result = await ai.analysis(req.body?.profile);
        res.json(result);
    } catch (error) {
        console.error(`[ai] analysis 失敗（${error.upstream || error.status}）：${error.message}`);
        res.status(error.status || 502).json({ error: error.message });
    }
});

// ─── 靜態前端 ──────────────────────────────────────────────────────────

app.use(express.static(ROOT, {
    index: "index.html",
    extensions: ["html"],
    setHeaders(res, filePath) {
        // HTML 不快取，改版後重新整理就會拿到新版；靜態資源交給瀏覽器預設策略。
        if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
    }
}));

app.use("/api", (req, res) => res.status(404).json({ error: "找不到這個 API" }));

// ─── 啟動 ──────────────────────────────────────────────────────────────

function localAddresses() {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const net of list || []) {
            if (net.family === "IPv4" && !net.internal) out.push(net.address);
        }
    }
    return out;
}

if (require.main === module) {
    db.load();
    const server = app.listen(PORT, HOST, () => {
        console.log("");
        console.log("  AI 健康追蹤與運動管理平台 已啟動");
        console.log("  ─────────────────────────────────────────────");
        console.log(`  本機：      http://localhost:${PORT}`);
        for (const address of localAddresses()) {
            console.log(`  區域網路：  http://${address}:${PORT}   ← 同 Wi-Fi 的手機／電腦用這個`);
        }
        console.log(`  資料庫：    ${db.DB_FILE}`);
        console.log(`  AI 助理：   ${ai.isEnabled() ? `已啟用（${ai.model()}）` : "未啟用（.env 未設定 OPENAI_API_KEY）"}`);
        console.log("  ─────────────────────────────────────────────");
        console.log("");
    });

    const shutdown = async (signal) => {
        console.log(`\n[server] 收到 ${signal}，等待寫入完成後關閉…`);
        server.close();
        await db.flush();
        process.exit(0);
    };
    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
}

module.exports = app;
