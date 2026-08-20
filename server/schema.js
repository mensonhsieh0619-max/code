/**
 * 資料庫綱要定義。
 *
 * 這裡是「前端 state 有哪些欄位要進資料庫」的單一事實來源。
 * 前端 js/api-client.js 內有一份對應的清單，兩邊必須一致。
 *
 * 分類原則：
 *   COLLECTIONS  = 多筆、跨角色共用的資料，存在伺服器，以 id 做合併。
 *   SINGLETONS   = 單一物件／純量的全域設定，存在伺服器，整份覆蓋。
 *   SESSION_ONLY = 只屬於「這台瀏覽器這個人」的狀態，永遠不上傳伺服器。
 *                  （若把登入身分同步到伺服器，A 電腦登入教練會把 B 電腦的
 *                    使用者身分蓋掉，這是這套架構最容易踩的坑。）
 */

"use strict";

/** 陣列型集合：以每筆資料的 id 欄位做合併，支援多人同時編輯不同筆。 */
const COLLECTIONS = [
    "accounts",              // 帳號（含 SHA-256 密碼雜湊）
    "healthRecords",         // 健康紀錄（血壓/體重/心率/步數/運動）
    "authorizations",        // 資料授權
    "registrations",         // 競賽報名
    "trainingRecords",       // 教練訓練建議
    "nutritionRecords",      // 營養師飲食建議
    "blockchainLogs",        // 授權存證鏈
    "notifications",         // 通知
    "auditLogs",             // 稽核紀錄
    "professionalAdvices",   // 專業建議協作
    "careTeamMessages",      // Care Team 留言
    "assistantMessages",     // AI 助理對話
    "fhirSyncLogs",          // HAPI FHIR 上傳紀錄
    "devices",               // 已配對裝置
    "deviceData",            // 裝置量測資料
    "deviceSyncLogs",        // 裝置同步日誌
    "fhirDevices",           // FHIR Device 資源
    "fhirDeviceObservations",// FHIR Observation 資源
    "deviceRecords",         // device-health-service.js 的健康資料
    // AI 產生的健康建議快取，id = 使用者帳號 id。
    // 快取是為了控制 OpenAI 成本：只有健康數據真的變動時才重新呼叫，
    // 而不是每次重繪畫面都打一次 API。存在資料庫也讓教練／營養師
    // 看到的是同一份建議。
    "aiAdvice"
];

/**
 * 各集合的主鍵欄位。未列出者一律用 "id"。
 * deviceRecords 沿用它原本的 recordId，避免為了同步而改動既有資料格式。
 */
const COLLECTION_KEYS = {
    deviceRecords: "recordId"
};

const keyOf = (collection) => COLLECTION_KEYS[collection] || "id";

/** 單例欄位：整份覆蓋（沒有 id 可合併）。 */
const SINGLETONS = [
    "patient",               // 受試者基本資料與目標
    "hapiServerUrl",         // HAPI FHIR Server 位址
    "collaborationSeedVersion", // 協作示範資料的種子版本（改由後端管理，前端不再自行灌資料）
    // 手錶輕量版的兩份資料是「以 userId 為鍵的物件」而非陣列，
    // 沒有可逐筆合併的主鍵，因此當成單例整份覆蓋。
    "watchLite",             // 手錶輕量版量測
    "watchLiteSync"          // 手錶輕量版同步紀錄
];

/**
 * 僅存在於瀏覽器 localStorage、不同步的欄位。
 * 列在這裡是為了讓「為什麼某個欄位沒進資料庫」有據可查。
 */
const SESSION_ONLY = [
    "currentAccount", "role", "demoMode", "loginAt",
    "notificationFilter", "collabAuthFilter", "collabAdviceFilter",
    "collabSelectedUserId", "editingRegistrationId", "predictionScenario",
    "hapiStatusText", "hapiSyncSteps", "hapiMode",
    "securityEncryptedData", "securityDecryptedData",
    "generatedHealthReport", "lastEvidenceAdviceSignature"
];

module.exports = { COLLECTIONS, SINGLETONS, SESSION_ONLY, COLLECTION_KEYS, keyOf };
