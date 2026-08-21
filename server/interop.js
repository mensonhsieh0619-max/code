/**
 * 跨系統互通中心 —— FHIR Interoperability Gateway。
 *
 * 這支模組負責平台與「外部 FHIR 系統」之間的三個方向：
 *
 *   ① Inbound      外部系統送來 Bundle → 驗證 → 正規化 → 進待採納收件匣
 *   ② Closed Loop  外部開立 ServiceRequest → 使用者執行 → Procedure 回報
 *   ③ Outbound     外部系統依同意讀取本平台資料，每次存取都留稽核
 *
 * ── 設計上最重要的一條 ────────────────────────────────────────────
 * 平台既有的 authorizations（使用者逐欄位勾選的授權）是「同意」的唯一事實來源。
 * 這裡產生的 Consent / Provenance / AuditEvent 是疊在它之上的「標準表達層」，
 * 不是取代品，也絕不繞過它。外部系統要讀到任何一欄資料，必須同時滿足：
 *
 *   (a) 該系統已註冊且 status === "active"，且該欄位在它的 allowedScopes 內；
 *   (b) 該使用者存在一份有效授權（→ Consent）涵蓋該欄位。
 *
 * (a) 是機構層級的上限，(b) 是使用者本人的同意。少了任何一個都回 403。
 */

"use strict";

const crypto = require("crypto");
const db = require("./db");

// ─── 術語與代碼 ───────────────────────────────────────────────────────
//
// 所有 code 都取自正式術語系統。沒有對應標準碼的一律走本地 CodeSystem，
// 不掛在 loinc.org 底下假裝自己是 LOINC。

const LOCAL_CODESYSTEM = "http://ai-health-platform.local/CodeSystem/local-observation";
const LOINC = "http://loinc.org";
const CONSENT_SCOPE_SYSTEM = "http://terminology.hl7.org/CodeSystem/consentscope";
const CONSENT_CATEGORY_SYSTEM = LOINC;
const PARTICIPATION_TYPE_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ParticipationType";
const AUDIT_TYPE_SYSTEM = "http://terminology.hl7.org/CodeSystem/audit-event-type";
const RESTFUL_INTERACTION_SYSTEM = "http://hl7.org/fhir/restful-interaction";
const PROVENANCE_AGENT_TYPE_SYSTEM = "http://terminology.hl7.org/CodeSystem/provenance-participant-type";
const OBSERVATION_CATEGORY_SYSTEM = "http://terminology.hl7.org/CodeSystem/observation-category";
const UCUM = "http://unitsofmeasure.org";

const ACCOUNT_IDENTIFIER_SYSTEM = "urn:ai-health-platform:account";

/**
 * 授權勾選框的資料範圍 → LOINC 代碼與健康紀錄欄位。
 *
 * 左邊那組中文字串就是使用者端「授權分享」頁 checkbox 的 value，
 * 三處（使用者端表單、外部系統註冊表單、這裡）必須完全一致，
 * 否則同意閘會因為字串對不上而默默放行或默默擋掉。
 */
const SCOPE_MAP = {
    "血壓":     { code: "85354-9", display: "Blood Pressure", fields: ["systolic", "diastolic"], panel: true },
    "體重":     { code: "29463-7", display: "Body Weight",    fields: ["weight"], unit: "kg" },
    "BMI":      { code: "39156-5", display: "Body Mass Index", fields: ["bmi"], unit: "kg/m2" },
    "心率":     { code: "8867-4",  display: "Heart Rate",     fields: ["heartRate"], unit: "beats/min" },
    "步數":     { code: "41950-7", display: "Steps",          fields: ["steps"], unit: "{steps}" },
    "運動紀錄": { code: "55411-3", display: "Exercise Duration", fields: ["exercise"], unit: "min" }
};

const ALL_SCOPES = Object.keys(SCOPE_MAP);

/** LOINC 代碼 → 資料範圍，供 ?code= 查詢時反查是否被同意。 */
const CODE_TO_SCOPE = Object.fromEntries(
    Object.entries(SCOPE_MAP).map(([scope, meta]) => [meta.code, scope])
);

/** UCUM 顯示單位對照，與 js/shared.js 的 UCUM_CODES 保持同一套。 */
const UCUM_DISPLAY = {
    "kg": "kg", "kg/m2": "kg/m2", "beats/min": "/min",
    "{steps}": "steps", "min": "min", "mm[Hg]": "mmHg"
};

// ─── 小工具 ───────────────────────────────────────────────────────────

const snapshot = () => db.snapshot().collections;

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex"));

/** "2026-06-28 10:30" / "2026-06-28" → ISO 8601。無法解析時回 undefined 而非假值。 */
function toIso(value) {
    if (!value) return undefined;
    const text = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T00:00:00Z`;
    const parsed = new Date(text.replace(" ", "T"));
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function nowText() {
    const d = new Date();
    const pad = (v) => String(v).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 拿掉值為 undefined 的鍵。FHIR 資源不該出現 "key": undefined 這種欄位。 */
function compact(object) {
    return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

// ─── 與 shared.js 對齊的授權判斷 ──────────────────────────────────────
//
// 前端 isAuthorizationValid() 已經處理了「有效／已生效／active」三種狀態字串
// 與 expiredAt / expiresAt / endDate 三種到期欄位名。後端這份必須認得同一組
// 詞彙，否則同一筆授權會在前端有效、在對外 API 無效（或反過來，更糟）。

function isAuthorizationValid(auth) {
    if (!auth) return false;
    if (!["有效", "已生效", "active"].includes(String(auth.status || ""))) return false;

    const expires = auth.expiredAt || auth.expiresAt || auth.endDate;
    if (!expires || String(expires).includes("永久")) return true;

    const time = new Date(String(expires).replace(" ", "T")).getTime();
    // 解析不出來時視為未到期：解析失敗不該讓資料無聲消失。
    return Number.isFinite(time) ? time >= Date.now() : true;
}

const authPatientId = (auth) => auth.patientId || auth.userId || "";

function authScopes(auth) {
    const list = Array.isArray(auth.dataScopes) ? auth.dataScopes
        : Array.isArray(auth.dataTypes) ? auth.dataTypes : [];
    return list.filter((scope) => ALL_SCOPES.includes(scope));
}

// ─── ① authorization → FHIR R4 Consent ────────────────────────────────

/**
 * 把平台既有的一筆 authorization 轉成 FHIR R4 Consent。
 *
 * 「永久授權」在平台裡是字串，轉 Consent 時是「省略 provision.period.end」——
 * 不是填一個 2099 年的假日期。一個不存在的結束日期，遠比一個編造的日期誠實。
 */
function toConsent(authorization, accounts = []) {
    const patientId = authPatientId(authorization);
    const patient = accounts.find((item) => item.id === patientId);
    const professional = accounts.find((item) => item.id === authorization.professionalId)
        || accounts.find((item) => item.name === authorization.targetName);
    const scopes = authScopes(authorization);

    const expires = authorization.expiredAt || authorization.expiresAt || authorization.endDate;
    const perpetual = !expires || String(expires).includes("永久");

    const period = compact({
        start: toIso(authorization.startDate || authorization.createdAt),
        end: perpetual ? undefined : toIso(expires)
    });

    return compact({
        resourceType: "Consent",
        id: String(authorization.id),
        meta: authorization.hash ? {
            // 既有的區塊鏈存證雜湊沒有標準欄位可放，用 extension 保留下來，
            // 這樣對外的 Consent 仍然指得回平台內的存證紀錄。
            extension: [{
                url: "http://ai-health-platform.local/StructureDefinition/consent-ledger-hash",
                valueString: String(authorization.hash)
            }]
        } : undefined,
        status: isAuthorizationValid(authorization) ? "active" : "inactive",
        scope: { coding: [{ system: CONSENT_SCOPE_SYSTEM, code: "patient-privacy", display: "Privacy Consent" }] },
        category: [{ coding: [{ system: CONSENT_CATEGORY_SYSTEM, code: "59284-0", display: "Consent Document" }] }],
        patient: { reference: `Patient/${patientId}`, display: patient?.name || authorization.patientName || undefined },
        dateTime: toIso(authorization.createdAt),
        provision: compact({
            type: "permit",
            period: Object.keys(period).length ? period : undefined,
            actor: professional || authorization.targetName ? [{
                role: {
                    coding: [{ system: PARTICIPATION_TYPE_SYSTEM, code: "IRCP", display: "information recipient" }],
                    text: authorization.targetRole || authorization.professionalRole || undefined
                },
                reference: {
                    reference: professional ? `Practitioner/${professional.id}` : undefined,
                    display: professional?.name || authorization.targetName || undefined
                }
            }] : undefined,
            // 被同意的資料範圍以 provision.code 表達：每一項對應一個 LOINC 觀測代碼。
            code: scopes.length ? scopes.map((scope) => ({
                coding: [{ system: LOINC, code: SCOPE_MAP[scope].code, display: SCOPE_MAP[scope].display }],
                text: scope
            })) : undefined
        })
    });
}

/** 某位使用者目前所有的 Consent。 */
function consentsForPatient(patientId) {
    const { authorizations, accounts } = snapshot();
    return authorizations
        .filter((auth) => authPatientId(auth) === patientId)
        .map((auth) => toConsent(auth, accounts));
}

// ─── ② 同意閘 ────────────────────────────────────────────────────────

/** 這份 Consent 是否允許這個資料範圍被讀取。 */
function consentAllows(consent, actorSystemId, scope) {
    if (!consent || consent.status !== "active") return false;
    if (consent.provision?.type !== "permit") return false;

    const end = consent.provision?.period?.end;
    if (end && new Date(end).getTime() < Date.now()) return false;

    const codes = consent.provision?.code || [];
    return codes.some((item) =>
        item.text === scope ||
        (item.coding || []).some((coding) => coding.code === SCOPE_MAP[scope]?.code));
}

/**
 * 同意閘的完整判斷。回傳 { ok, system, consent, scopes, reason }。
 *
 * 這是整個對外 API 唯一的守門點 —— 每一個 /api/fhir/* 讀取端點都必須先過這裡，
 * 且必須用它回傳的 scopes 去過濾欄位，不能自己另外決定要給什麼。
 */
function authorizeOutbound(patientId, actorSystemId, requestedScopes) {
    const { externalSystems } = snapshot();
    const system = externalSystems.find((item) => item.id === actorSystemId);

    if (!system) {
        return { ok: false, reason: "Unknown actor system. Register the system before requesting data.", system: null, scopes: [] };
    }
    if (system.status !== "active") {
        return { ok: false, reason: `External system "${system.name}" is revoked.`, system, scopes: [] };
    }

    const consents = consentsForPatient(patientId).filter((consent) => consent.status === "active");
    if (!consents.length) {
        return { ok: false, reason: "No active Consent permits this actor to read the requested scope.", system, scopes: [] };
    }

    const allowedBySystem = Array.isArray(system.allowedScopes) ? system.allowedScopes : [];
    const wanted = (requestedScopes && requestedScopes.length ? requestedScopes : ALL_SCOPES);

    // 機構上限 ∩ 使用者同意 ∩ 這次請求的範圍。三者的交集才是能給出去的欄位。
    const granted = [];
    const usedConsents = [];
    for (const scope of wanted) {
        if (!allowedBySystem.includes(scope)) continue;
        const consent = consents.find((item) => consentAllows(item, actorSystemId, scope));
        if (!consent) continue;
        granted.push(scope);
        if (!usedConsents.includes(consent.id)) usedConsents.push(consent.id);
    }

    if (!granted.length) {
        return { ok: false, reason: "No active Consent permits this actor to read the requested scope.", system, scopes: [] };
    }
    return { ok: true, system, scopes: granted, consentIds: usedConsents, consent: consents.find((c) => c.id === usedConsents[0]) };
}

// ─── ③ 標準資源產生器 ────────────────────────────────────────────────

function operationOutcome(severity, code, diagnostics) {
    return { resourceType: "OperationOutcome", issue: [{ severity, code, diagnostics }] };
}

function searchsetBundle(resources) {
    return {
        resourceType: "Bundle",
        type: "searchset",
        timestamp: new Date().toISOString(),
        total: resources.length,
        entry: resources.map((resource) => ({
            fullUrl: `urn:uuid:${uuid()}`,
            resource
        }))
    };
}

function toProvenance(inboxItem, externalSystem) {
    return compact({
        resourceType: "Provenance",
        id: `prov-${inboxItem.id}`,
        target: [{ reference: `${inboxItem.resourceType}/${inboxItem.id}` }],
        recorded: toIso(inboxItem.receivedAt) || new Date().toISOString(),
        agent: [{
            type: { coding: [{ system: PROVENANCE_AGENT_TYPE_SYSTEM, code: "assembler", display: "Assembler" }] },
            who: {
                identifier: { system: "urn:ai-health-platform:external-system", value: inboxItem.sourceSystemId },
                display: externalSystem?.organizationName || externalSystem?.name || inboxItem.sourceSystemId
            }
        }],
        entity: [{
            role: "source",
            what: { display: `${inboxItem.resourceType} received from ${externalSystem?.name || inboxItem.sourceSystemId}` }
        }]
    });
}

function toAuditEvent(log) {
    // AuditEvent.subtype 用 RESTful interaction；action 用 AuditEvent.action 的 C/R/U/D。
    const subtype = log.action === "C" ? "create" : log.action === "U" ? "update" : log.action === "D" ? "delete" : "read";
    return compact({
        resourceType: "AuditEvent",
        id: String(log.id),
        type: { system: AUDIT_TYPE_SYSTEM, code: "rest", display: "RESTful Operation" },
        subtype: [{ system: RESTFUL_INTERACTION_SYSTEM, code: subtype, display: subtype }],
        action: log.action || "R",
        recorded: toIso(log.recorded) || new Date().toISOString(),
        outcome: log.outcome || "0",
        outcomeDesc: log.outcomeDesc || undefined,
        agent: [{
            type: {
                coding: [{ system: PARTICIPATION_TYPE_SYSTEM, code: "IRCP", display: "information recipient" }],
                text: log.direction === "inbound" ? "sending system" : "requesting system"
            },
            who: {
                identifier: { system: "urn:ai-health-platform:external-system", value: log.actorSystemId || "unknown" },
                display: log.actorName || log.actorSystemId || "unknown"
            },
            requestor: true
        }],
        source: {
            observer: { display: "AI Health Platform Interoperability Gateway" },
            type: [{ system: "http://terminology.hl7.org/CodeSystem/security-source-type", code: "4", display: "Application Server" }]
        },
        entity: compactEntities(log)
    });
}

function compactEntities(log) {
    const entities = [];
    if (log.patientId) {
        entities.push({
            what: { reference: `Patient/${log.patientId}` },
            type: { system: "http://terminology.hl7.org/CodeSystem/audit-entity-type", code: "1", display: "Person" },
            role: { system: "http://terminology.hl7.org/CodeSystem/object-role", code: "1", display: "Patient" }
        });
    }
    if (log.consentId) {
        entities.push({
            what: { reference: `Consent/${log.consentId}` },
            type: { system: "http://terminology.hl7.org/CodeSystem/audit-entity-type", code: "2", display: "System Object" },
            description: "Consent relied upon for this access"
        });
    }
    if (log.resourceType) {
        entities.push({
            what: { display: log.resourceId ? `${log.resourceType}/${log.resourceId}` : log.resourceType },
            type: { system: "http://terminology.hl7.org/CodeSystem/audit-entity-type", code: "2", display: "System Object" }
        });
    }
    return entities.length ? entities : undefined;
}

function capabilityStatement() {
    return {
        resourceType: "CapabilityStatement",
        status: "active",
        date: new Date().toISOString(),
        kind: "instance",
        publisher: "AI Health Platform",
        description: "唯讀 FHIR 互通端點。任何讀取都必須通過使用者同意（Consent）檢查，並留下 AuditEvent 稽核紀錄。",
        software: { name: "AI Health Platform Interoperability Gateway", version: "1.0.0" },
        implementation: { description: "AI 健康追蹤與運動管理平台 —— 跨系統互通中心" },
        fhirVersion: "4.0.1",
        format: ["application/fhir+json"],
        rest: [{
            mode: "server",
            documentation: "外部系統需先註冊取得 actor 識別碼；讀取病人資料時以 ?actor={systemId} 帶入。",
            security: {
                description: "存取控制以使用者逐欄位授權（FHIR Consent）為準。未被同意的欄位不會出現在回應中。"
            },
            resource: [
                {
                    type: "Patient",
                    interaction: [{ code: "read" }],
                    documentation: "僅回傳被同意揭露的識別欄位。"
                },
                {
                    type: "Observation",
                    interaction: [{ code: "search-type" }],
                    searchParam: [
                        { name: "patient", type: "reference", documentation: "必填。要讀取的對象。" },
                        { name: "code", type: "token", documentation: "選填。LOINC 代碼，未帶時回傳所有被同意的項目。" }
                    ],
                    documentation: "逐欄位過濾：未被 Consent 允許的觀測項目完全不會出現，不以 null 或遮罩字串呈現。"
                },
                {
                    type: "Consent",
                    interaction: [{ code: "search-type" }],
                    searchParam: [{ name: "patient", type: "reference" }],
                    documentation: "由平台內的授權紀錄即時轉換而成。"
                },
                {
                    type: "AuditEvent",
                    interaction: [{ code: "search-type" }],
                    searchParam: [{ name: "patient", type: "reference" }],
                    documentation: "每一次跨系統存取（成功與被拒絕）都會留下紀錄。"
                }
            ]
        }]
    };
}

// ─── ④ 稽核寫入 ──────────────────────────────────────────────────────

async function writeInteropLog(entry) {
    const record = {
        id: `ILOG-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        direction: entry.direction,
        action: entry.action || "R",
        actorSystemId: entry.actorSystemId || "",
        actorName: entry.actorName || "",
        patientId: entry.patientId || "",
        resourceType: entry.resourceType || "",
        resourceId: entry.resourceId || "",
        consentId: entry.consentId || "",
        outcome: entry.outcome || "0",
        outcomeDesc: entry.outcomeDesc || "",
        recorded: nowText()
    };
    await db.applyOps([{ type: "upsert", collection: "interopLogs", records: [record] }]);
    return record;
}

// ─── ⑤ Inbound：驗證與正規化 ─────────────────────────────────────────

const SUPPORTED_INBOUND = ["Observation", "ServiceRequest", "DetectedIssue"];

/**
 * 驗證外部送來的 Bundle。
 * 回傳 { status, messages[], resources[] }，其中每個 resource 都帶自己的驗證結果，
 * 讓「整包有一筆壞掉」不會連累其他好的資料。
 */
function validateIncomingBundle(bundle) {
    const messages = [];
    const resources = [];

    if (!bundle || typeof bundle !== "object") {
        return { status: "error", messages: ["Bundle 不是有效的 JSON 物件"], resources: [] };
    }
    if (bundle.resourceType !== "Bundle") {
        return { status: "error", messages: [`最外層 resourceType 必須是 Bundle，收到的是 ${bundle.resourceType || "（缺少）"}`], resources: [] };
    }
    if (!Array.isArray(bundle.entry) || !bundle.entry.length) {
        return { status: "error", messages: ["Bundle.entry 是空的，沒有可匯入的資源"], resources: [] };
    }

    for (const entry of bundle.entry) {
        const resource = entry?.resource;
        if (!resource || typeof resource !== "object") {
            resources.push({ resource: null, validation: { status: "error", messages: ["entry 缺少 resource"] } });
            continue;
        }
        resources.push({ resource, validation: validateResource(resource) });
    }

    const worst = resources.some((item) => item.validation.status === "error") ? "error"
        : resources.some((item) => item.validation.status === "warning") ? "warning" : "valid";

    if (worst !== "valid") messages.push(`${resources.filter((r) => r.validation.status !== "valid").length} / ${resources.length} 筆資源有問題`);
    return { status: worst, messages, resources };
}

function validateResource(resource) {
    const errors = [];
    const warnings = [];
    const type = resource.resourceType;

    if (!type) errors.push("缺少 resourceType");
    else if (type === "CodeSystem") {
        // Bundle 內附的 CodeSystem 是本地代碼的說明文件，不需要匯入，也不算錯誤。
        return { status: "valid", messages: ["CodeSystem 資源已略過（僅作為本地代碼說明）"], skip: true };
    } else if (!SUPPORTED_INBOUND.includes(type)) {
        errors.push(`不支援的資源型別：${type}（目前支援 ${SUPPORTED_INBOUND.join("、")}）`);
    }

    const subject = resource.subject?.reference || resource.patient?.reference;
    if (!subject) errors.push("缺少 subject.reference（無法判斷這筆資料屬於誰）");
    else if (!resolvePatientId(subject, resource)) warnings.push(`找不到對應的平台帳號：${subject}`);

    if (type === "Observation") {
        if (resource.status !== "final") warnings.push(`Observation.status 建議為 final，收到 ${resource.status || "（缺少）"}`);
        const coding = resource.code?.coding?.[0];
        if (!coding?.code) errors.push("Observation.code.coding[0].code 缺少");
        else if (coding.system === LOINC && !CODE_TO_SCOPE[coding.code] && !KNOWN_LOINC.includes(coding.code)) {
            warnings.push(`代碼 ${coding.code} 不在平台已知的 LOINC 清單內，將以原始值保留但不併入健康時間軸`);
        }
        if (resource.valueQuantity == null && !Array.isArray(resource.component)) {
            errors.push("Observation 需要 valueQuantity 或 component");
        }
        if (!resource.effectiveDateTime && !resource.effectivePeriod) warnings.push("缺少 effectiveDateTime，將以匯入時間代替");
    }

    if (type === "ServiceRequest") {
        if (!resource.intent) errors.push("ServiceRequest.intent 是必填");
        if (!resource.status) errors.push("ServiceRequest.status 是必填");
        if (!resource.code) warnings.push("缺少 code，將以 note 內容顯示");
    }

    if (type === "DetectedIssue") {
        if (!resource.status) errors.push("DetectedIssue.status 是必填");
        if (resource.severity && !["high", "moderate", "low"].includes(resource.severity)) {
            warnings.push(`severity 應為 high / moderate / low，收到 ${resource.severity}`);
        }
    }

    const status = errors.length ? "error" : warnings.length ? "warning" : "valid";
    return { status, messages: [...errors, ...warnings] };
}

/** 平台已知、可併入健康時間軸的 LOINC 代碼。 */
const KNOWN_LOINC = [
    "8302-2", "29463-7", "39156-5", "8867-4", "40443-4", "41950-7",
    "93832-4", "55411-3", "41981-2", "8310-5", "59408-5", "85354-9",
    "8480-6", "8462-4", "8999-5"
];

/**
 * 從 subject.reference 解析出平台帳號 id。
 * 支援兩種寫法：直接寫平台 id（Patient/ACC-USER-DEMO），
 * 或用 identifier 帶平台帳號（外部系統較常見的做法）。
 */
function resolvePatientId(reference, resource) {
    const { accounts } = snapshot();
    const raw = String(reference || "").split("/")[1] || "";
    if (raw && accounts.some((item) => item.id === raw)) return raw;

    const identifier = resource?.subject?.identifier || resource?.patient?.identifier;
    if (identifier?.system === ACCOUNT_IDENTIFIER_SYSTEM && accounts.some((item) => item.id === identifier.value)) {
        return identifier.value;
    }
    return "";
}

/**
 * 外部 Observation → 平台健康紀錄欄位。
 * 認不出代碼時回 null（呼叫端會保留原始資源但不併入時間軸）。
 */
function normalizeObservation(observation) {
    const coding = observation?.code?.coding?.[0] || {};
    const date = String(observation?.effectiveDateTime || observation?.effectivePeriod?.start || "").slice(0, 10)
        || new Date().toISOString().slice(0, 10);

    // 血壓是 panel，值在 component 裡，不在 valueQuantity。
    if (coding.code === "85354-9") {
        const pick = (code) => observation.component?.find((item) =>
            (item.code?.coding || []).some((c) => c.code === code))?.valueQuantity?.value;
        const systolic = pick("8480-6");
        const diastolic = pick("8462-4");
        if (systolic == null && diastolic == null) return null;
        return { date, fields: compact({ systolic, diastolic }), label: "血壓", display: `${systolic ?? "--"}/${diastolic ?? "--"} mmHg` };
    }

    const FIELD_BY_CODE = {
        "8302-2": "height", "29463-7": "weight", "39156-5": "bmi",
        "8867-4": "heartRate", "40443-4": "heartRate", "41950-7": "steps",
        "93832-4": "sleep", "55411-3": "exercise", "41981-2": "calories",
        "8310-5": "temperature", "59408-5": "oxygenSaturation", "8999-5": "water"
    };
    const field = FIELD_BY_CODE[coding.code];
    const value = observation?.valueQuantity?.value;
    if (!field || value == null) return null;

    const unit = observation?.valueQuantity?.unit || UCUM_DISPLAY[observation?.valueQuantity?.code] || "";
    return {
        date,
        fields: { [field]: value },
        label: coding.display || observation?.code?.text || field,
        display: `${value}${unit ? ` ${unit}` : ""}`
    };
}

// ─── ⑥ Outbound：把健康紀錄轉成被同意的 Observation ──────────────────

function observationsForPatient(patientId, scopes, requestedCode) {
    const { healthRecords, accounts } = snapshot();
    const patient = accounts.find((item) => item.id === patientId);
    const records = healthRecords
        .filter((item) => item.accountId === patientId)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));

    const out = [];
    for (const record of records) {
        for (const scope of scopes) {
            const meta = SCOPE_MAP[scope];
            if (requestedCode && meta.code !== requestedCode) continue;

            if (meta.panel) {
                if (record.systolic == null && record.diastolic == null) continue;
                out.push(bloodPressureResource(record, patient));
                continue;
            }
            const field = meta.fields[0];
            if (record[field] == null) continue;
            out.push(simpleObservationResource(record, patient, meta, field));
        }
    }
    return out;
}

function observationBase(record, patient, code, display) {
    return {
        resourceType: "Observation",
        id: `${record.id}-${code}`,
        status: "final",
        category: [{ coding: [{ system: OBSERVATION_CATEGORY_SYSTEM, code: "vital-signs", display: "Vital Signs" }] }],
        code: { coding: [{ system: LOINC, code, display }], text: display },
        subject: { reference: `Patient/${record.accountId}`, display: patient?.name || undefined },
        effectiveDateTime: record.date
    };
}

function simpleObservationResource(record, patient, meta, field) {
    return compact({
        ...observationBase(record, patient, meta.code, meta.display),
        valueQuantity: {
            value: record[field],
            unit: UCUM_DISPLAY[meta.unit] || meta.unit,
            system: UCUM,
            code: meta.unit
        }
    });
}

function bloodPressureResource(record, patient) {
    const component = [];
    if (record.systolic != null) {
        component.push({
            code: { coding: [{ system: LOINC, code: "8480-6", display: "Systolic blood pressure" }] },
            valueQuantity: { value: record.systolic, unit: "mmHg", system: UCUM, code: "mm[Hg]" }
        });
    }
    if (record.diastolic != null) {
        component.push({
            code: { coding: [{ system: LOINC, code: "8462-4", display: "Diastolic blood pressure" }] },
            valueQuantity: { value: record.diastolic, unit: "mmHg", system: UCUM, code: "mm[Hg]" }
        });
    }
    return { ...observationBase(record, patient, "85354-9", "Blood Pressure"), component };
}

/**
 * 對外的 Patient。只放被同意揭露的識別欄位 ——
 * 沒有一個資料範圍叫「聯絡方式」，所以 telecom 一律不對外提供。
 */
function patientResource(patientId) {
    const { accounts, patientProfiles } = snapshot();
    const account = accounts.find((item) => item.id === patientId);
    if (!account) return null;
    const profile = (patientProfiles || []).find((item) => item.id === patientId) || {};
    return compact({
        resourceType: "Patient",
        id: account.id,
        identifier: [{ system: ACCOUNT_IDENTIFIER_SYSTEM, value: account.id }],
        name: [{ text: account.name }],
        gender: profile.gender || undefined,
        birthDate: profile.birthday || undefined
    });
}

// ─── ⑦ 匯出：Procedure 回報 Bundle ───────────────────────────────────

function exportReportBundle(patientId, procedureIds) {
    const { procedures, serviceRequests, externalSystems, accounts } = snapshot();
    const patient = accounts.find((item) => item.id === patientId);
    const selected = procedures.filter((item) =>
        item.patientId === patientId && (!procedureIds?.length || procedureIds.includes(item.id)));

    const entries = [];
    for (const procedure of selected) {
        const request = serviceRequests.find((item) => item.id === procedure.basedOn);
        const system = externalSystems.find((item) => item.id === request?.sourceSystemId);

        entries.push({
            fullUrl: `urn:uuid:${uuid()}`,
            resource: compact({
                resourceType: "Procedure",
                id: procedure.id,
                status: "completed",
                // basedOn 指回原處方 —— 這一行就是「閉環」在 FHIR 裡的具體證據。
                basedOn: procedure.basedOn ? [{ reference: `ServiceRequest/${procedure.basedOn}` }] : undefined,
                code: procedure.code ? {
                    coding: [{ system: LOINC, code: procedure.code, display: procedure.display }],
                    text: procedure.display
                } : { text: procedure.display },
                subject: { reference: `Patient/${patientId}`, display: patient?.name || undefined },
                performedDateTime: toIso(procedure.performedDateTime) || undefined,
                outcome: procedure.outcome ? { text: procedure.outcome } : undefined,
                note: procedure.note ? [{ text: procedure.note }] : undefined
            }),
            request: { method: "POST", url: "Procedure" }
        });

        entries.push({
            fullUrl: `urn:uuid:${uuid()}`,
            resource: compact({
                resourceType: "Provenance",
                target: [{ reference: `Procedure/${procedure.id}` }],
                recorded: toIso(procedure.reportedAt) || new Date().toISOString(),
                agent: [{
                    type: { coding: [{ system: PROVENANCE_AGENT_TYPE_SYSTEM, code: "author", display: "Author" }] },
                    who: { reference: `Patient/${patientId}`, display: patient?.name || undefined }
                }],
                entity: system ? [{
                    role: "source",
                    what: { display: `ServiceRequest issued by ${system.name}` }
                }] : undefined
            }),
            request: { method: "POST", url: "Provenance" }
        });
    }

    return {
        bundle: { resourceType: "Bundle", type: "transaction", timestamp: new Date().toISOString(), entry: entries },
        count: selected.length
    };
}

module.exports = {
    // 術語
    SCOPE_MAP, ALL_SCOPES, CODE_TO_SCOPE, LOCAL_CODESYSTEM,
    // 轉換
    toConsent, toProvenance, toAuditEvent, capabilityStatement, operationOutcome,
    consentsForPatient, searchsetBundle, patientResource, observationsForPatient,
    // 同意閘
    consentAllows, authorizeOutbound, isAuthorizationValid,
    // Inbound
    validateIncomingBundle, normalizeObservation, resolvePatientId,
    // 稽核與匯出
    writeInteropLog, exportReportBundle,
    // 內部工具（供路由層使用）
    nowText, uuid
};
