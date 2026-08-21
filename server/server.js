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
const interop = require("./interop");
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

// ─── 跨系統互通（FHIR Interoperability Gateway）────────────────────
//
// 這一段只做路由與參數處理，所有互通邏輯都在 server/interop.js。
// 必須註冊在靜態檔托管之前，否則 /api/fhir/* 會被 express.static 攔走。

/** 對外的 FHIR 回應一律標成 application/fhir+json，這是規範要求的 media type。 */
const fhirJson = (res, status, body) =>
    res.status(status).type("application/fhir+json").send(JSON.stringify(body));

/** 系統能力宣告。FHIR 定義的標準探索端點，不需要授權即可讀取。 */
app.get("/api/fhir/metadata", (req, res) => {
    fhirJson(res, 200, interop.capabilityStatement());
});

/** 某位使用者目前的所有同意書，由平台內的授權紀錄即時轉換而成。 */
app.get("/api/fhir/Consent", (req, res) => {
    const patientId = String(req.query.patient || "").replace(/^Patient\//, "");
    if (!patientId) {
        return fhirJson(res, 400, interop.operationOutcome("error", "required", "Missing required search parameter: patient"));
    }
    fhirJson(res, 200, interop.searchsetBundle(interop.consentsForPatient(patientId)));
});

/**
 * 對外讀取的共同守門流程。
 *
 * 拒絕與放行都會走到 writeInteropLog —— 「被拒絕的存取也要留下紀錄」
 * 才是稽核，只記成功的那叫日誌。
 */
async function guardedRead(req, res, options) {
    const patientId = String(req.query.patient || req.params.id || "").replace(/^Patient\//, "");
    const actorId = String(req.query.actor || "");

    if (!patientId || !actorId) {
        return fhirJson(res, 400, interop.operationOutcome("error", "required",
            "Both 'patient' and 'actor' parameters are required."));
    }

    const decision = interop.authorizeOutbound(patientId, actorId, options.requestedScopes);

    if (!decision.ok) {
        await interop.writeInteropLog({
            direction: "outbound", action: "R",
            actorSystemId: actorId, actorName: decision.system?.name || "未註冊系統",
            patientId, resourceType: options.resourceType,
            consentId: "", outcome: "8", outcomeDesc: decision.reason
        });
        return fhirJson(res, 403, interop.operationOutcome("error", "forbidden", decision.reason));
    }

    const body = options.build(decision);

    await interop.writeInteropLog({
        direction: "outbound", action: "R",
        actorSystemId: actorId, actorName: decision.system.name,
        patientId, resourceType: options.resourceType,
        consentId: decision.consentIds?.[0] || "",
        outcome: "0",
        outcomeDesc: `已依同意揭露欄位：${decision.scopes.join("、")}`
    });

    return fhirJson(res, 200, body);
}

app.get("/api/fhir/Patient/:id", (req, res) => {
    guardedRead(req, res, {
        resourceType: "Patient",
        build: () => interop.patientResource(String(req.params.id))
            || interop.operationOutcome("error", "not-found", "Patient not found")
    }).catch((error) => fhirJson(res, 500, interop.operationOutcome("fatal", "exception", error.message)));
});

app.get("/api/fhir/Observation", (req, res) => {
    const code = String(req.query.code || "");
    // 指定了 code 就只要求該欄位的同意；沒指定則求交集後全給。
    const scope = code ? interop.CODE_TO_SCOPE[code] : null;
    guardedRead(req, res, {
        resourceType: "Observation",
        requestedScopes: scope ? [scope] : null,
        build: (decision) => interop.searchsetBundle(
            interop.observationsForPatient(
                String(req.query.patient).replace(/^Patient\//, ""),
                decision.scopes,
                code || null
            )
        )
    }).catch((error) => fhirJson(res, 500, interop.operationOutcome("fatal", "exception", error.message)));
});

/** 稽核紀錄。這是「同意閘真的在運作」的證據，所以它本身不需要 actor。 */
app.get("/api/fhir/AuditEvent", (req, res) => {
    const patientId = String(req.query.patient || "").replace(/^Patient\//, "");
    const logs = db.snapshot().collections.interopLogs
        .filter((log) => !patientId || log.patientId === patientId)
        .sort((a, b) => String(b.recorded).localeCompare(String(a.recorded)));
    fhirJson(res, 200, interop.searchsetBundle(logs.map(interop.toAuditEvent)));
});

/**
 * 收下外部 Bundle。只負責驗證與入收件匣，不直接寫進 healthRecords ——
 * 採納與否是使用者的決定，不是外部系統的。
 */
app.post("/api/interop/import", async (req, res) => {
    const systemId = String(req.body?.systemId || "");
    const bundle = req.body?.bundle;
    const system = db.snapshot().collections.externalSystems.find((item) => item.id === systemId);

    if (!system) {
        return res.status(400).json({ error: "找不到這個外部系統，請先在互通中心註冊。" });
    }
    if (system.status !== "active") {
        return res.status(403).json({ error: `外部系統「${system.name}」目前為停用狀態，無法匯入資料。` });
    }

    const result = interop.validateIncomingBundle(bundle);
    if (!result.resources.length) {
        return res.status(400).json({ error: result.messages.join("；") || "Bundle 沒有可匯入的資源" });
    }

    const items = [];
    const extraOps = [];
    const receivedAt = interop.nowText();

    for (const { resource, validation } of result.resources) {
        if (validation.skip) continue;

        const patientId = resource
            ? interop.resolvePatientId(resource.subject?.reference || resource.patient?.reference, resource)
            : "";
        const normalized = resource?.resourceType === "Observation" && validation.status !== "error"
            ? interop.normalizeObservation(resource)
            : null;

        const item = {
            id: `INBOX-${Date.now().toString(36).toUpperCase()}-${items.length}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
            sourceSystemId: systemId,
            patientId,
            resourceType: resource?.resourceType || "Unknown",
            rawResource: resource || null,
            normalized,
            validation: { status: validation.status, messages: validation.messages },
            // 驗證有錯的項目直接標成 rejected，不讓它出現在使用者的待採納清單裡。
            //
            // 只有 Observation 需要使用者「採納」——那是要不要併入自己健康時間軸的決定。
            // ServiceRequest 與 DetectedIssue 是外部系統的既成事實（處方已開立、
            // 警示已判定），使用者要做的是執行與知悉，不是決定收不收，
            // 因此驗證通過就直接標成 accepted，不佔用待採納清單。
            status: validation.status === "error" ? "rejected"
                : resource?.resourceType === "Observation" ? "pending" : "accepted",
            receivedAt
        };
        items.push(item);

        // ServiceRequest 與 DetectedIssue 驗證通過就直接落到各自的集合，
        // 它們不需要使用者「採納」—— 處方與警示是外部系統的既成事實，
        // 使用者要做的是「執行」與「知悉」，不是決定要不要收下。
        if (validation.status !== "error" && patientId) {
            if (resource.resourceType === "ServiceRequest") {
                extraOps.push({ type: "upsert", collection: "serviceRequests", records: [serviceRequestFrom(resource, systemId, patientId, receivedAt)] });
            }
            if (resource.resourceType === "DetectedIssue") {
                extraOps.push({ type: "upsert", collection: "detectedIssues", records: [detectedIssueFrom(resource, systemId, patientId, receivedAt)] });
            }
        }
    }

    await db.applyOps([{ type: "upsert", collection: "interopInbox", records: items }, ...extraOps]);

    await interop.writeInteropLog({
        direction: "inbound", action: "C",
        actorSystemId: systemId, actorName: system.name,
        patientId: items.find((item) => item.patientId)?.patientId || "",
        resourceType: "Bundle",
        outcome: result.status === "error" ? "4" : "0",
        outcomeDesc: `收到 ${items.length} 筆資源，其中 ${items.filter((i) => i.validation.status === "error").length} 筆驗證失敗`
    });

    res.json({
        status: result.status,
        accepted: items.filter((item) => item.status !== "rejected").length,
        rejected: items.filter((item) => item.status === "rejected").length,
        items,
        rev: db.currentRev()
    });
});

function serviceRequestFrom(resource, systemId, patientId, receivedAt) {
    const coding = resource.code?.coding?.[0] || {};
    return {
        id: resource.id ? `SR-${resource.id}` : `SR-${Date.now().toString(36).toUpperCase()}`,
        sourceSystemId: systemId,
        patientId,
        code: coding.code || "",
        display: coding.display || resource.code?.text || "外部處方",
        intent: resource.intent || "order",
        category: resource.category?.[0]?.coding?.[0]?.code || resource.category?.[0]?.text || "general",
        occurrenceText: resource.occurrenceTiming?.code?.text || resource.occurrenceTiming?.repeat
            ? describeTiming(resource.occurrenceTiming) : (resource.occurrenceDateTime || ""),
        note: (resource.note || []).map((item) => item.text).filter(Boolean).join("\n"),
        authoredOn: resource.authoredOn || receivedAt,
        status: "active"
    };
}

/** 把 FHIR Timing 轉成人看得懂的一句話。 */
function describeTiming(timing) {
    if (!timing) return "";
    if (timing.code?.text) return timing.code.text;
    const repeat = timing.repeat || {};
    const parts = [];
    if (repeat.frequency && repeat.period) parts.push(`每${repeat.period}${periodUnitText(repeat.periodUnit)} ${repeat.frequency} 次`);
    if (repeat.duration && repeat.durationUnit) parts.push(`每次 ${repeat.duration} ${periodUnitText(repeat.durationUnit)}`);
    if (repeat.boundsDuration?.value) parts.push(`持續 ${repeat.boundsDuration.value} ${periodUnitText(repeat.boundsDuration.code)}`);
    return parts.join("，");
}

const periodUnitText = (unit) => ({ d: "天", wk: "週", mo: "個月", h: "小時", min: "分鐘", a: "年" }[unit] || unit || "");

function detectedIssueFrom(resource, systemId, patientId, receivedAt) {
    const coding = resource.code?.coding?.[0] || {};
    return {
        id: resource.id ? `DI-${resource.id}` : `DI-${Date.now().toString(36).toUpperCase()}`,
        sourceSystemId: systemId,
        patientId,
        severity: resource.severity || "moderate",
        code: coding.code || "",
        display: coding.display || resource.code?.text || "外部健康警示",
        detail: resource.detail || "",
        mitigation: (resource.mitigation || []).map((item) => item.action?.text || item.action?.coding?.[0]?.display).filter(Boolean).join("；"),
        identifiedDateTime: resource.identifiedDateTime || receivedAt,
        status: resource.status || "final"
    };
}

/** 產生執行回報用的 transaction Bundle（Procedure + Provenance）。 */
app.post("/api/interop/export", (req, res) => {
    const patientId = String(req.body?.patientId || "");
    if (!patientId) return res.status(400).json({ error: "缺少 patientId" });
    const result = interop.exportReportBundle(patientId, req.body?.procedureIds || []);
    if (!result.count) return res.status(404).json({ error: "沒有可回報的執行紀錄" });
    res.json(result.bundle);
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
