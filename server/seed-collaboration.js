/**
 * 協作示範資料（Care Team／授權／專業建議）的種子產生器。
 *
 * 這段邏輯原本在前端 js/professional-collaboration.js 的 seedCollaborationData()，
 * 由「每一個瀏覽器各自產生一份」。改成後端集中產生，順帶修掉三個原本的問題：
 *
 *   1. 隨機 id：原本通知用 uid("NOTI") 產生亂數 id，每個新瀏覽器都會再灌一批
 *      內容相同、id 不同的通知。集中式資料庫下這會讓通知無限增生，
 *      因此改用固定 id（NOTI-DEMO-n、INT-DEMO-p-i）。
 *   2. 明碼密碼：原本這四個示範帳號存 password: "123456" 明碼，
 *      與 initDefaultAccounts() 的 SHA-256 雜湊不一致。統一改為雜湊。
 *   3. 日期時區偏移：原本用 new Date("2026-07-15T00:00:00")（本地時間）
 *      再 toISOString()（UTC），在 UTC+8 會整批往前一天變成 07-14。
 *      這裡直接用固定日期字串，不受時區影響。
 */

"use strict";

const COACH_TYPES = ["運動", "步數", "心率", "睡眠", "體重"];
const NUTRITION_TYPES = ["體重", "BMI", "飲水", "飲食", "血糖"];

/**
 * 與前端 normalizedAuthorization() 相同的正規化演算法。
 * 必須保持一致，否則前端載入後會再正規化一次、產生「假異動」而不斷觸發同步。
 */
function normalizeAuthorization(raw, accounts) {
    const statusMap = { "有效": "active", "已生效": "active", "待確認": "pending", "已過期": "expired", "已撤銷": "revoked" };
    const byId = (id) => accounts.find((item) => item.id === id);
    const startDate = raw.startDate || String(raw.createdAt || "").slice(0, 10);
    const endDate = raw.endDate ||
        (raw.expiredAt && !String(raw.expiredAt).includes("永久") ? String(raw.expiredAt).slice(0, 10) : "2099-12-31");
    const professional = byId(raw.professionalId) ||
        accounts.find((item) => item.role === raw.targetRole && (!raw.targetName || item.name === raw.targetName));

    return {
        ...raw,
        id: raw.id,
        userId: raw.userId || raw.patientId,
        patientId: raw.patientId || raw.userId,
        professionalId: raw.professionalId || professional?.id || "",
        professionalRole: raw.professionalRole || raw.targetRole,
        targetRole: raw.targetRole || raw.professionalRole,
        dataTypes: Array.isArray(raw.dataTypes) ? raw.dataTypes : (raw.dataScopes || []),
        dataScopes: Array.isArray(raw.dataScopes) ? raw.dataScopes : (raw.dataTypes || []),
        startDate,
        endDate,
        status: statusMap[raw.status] || raw.status || "pending",
        purpose: raw.purpose || "健康管理與專業建議",
        createdAt: raw.createdAt,
        updatedAt: raw.updatedAt || raw.createdAt,
        revokedAt: raw.revokedAt || null,
        patientName: raw.patientName || byId(raw.userId || raw.patientId)?.name || "",
        targetName: raw.targetName || professional?.name || ""
    };
}

/** 額外的協作示範帳號（密碼同樣是 123456）。 */
function collaborationAccounts(sha256) {
    // phone 與 organization 原本沒填，於是管理員的帳號管理表格有四列是空的，
    // 看起來像資料掉了。欄位結構要與 seed.js 的四組 Demo 帳號一致。
    return [
        ["ACC-USER-002", "林怡君", "user02", "user", "0966111222", "ZZ科技大學"],
        ["ACC-USER-003", "陳志豪", "user03", "user", "0977333444", "AA企業"],
        ["ACC-COACH-002", "周教練", "coach02", "coach", "0988555666", "全民體適能中心"],
        ["ACC-NUTRITION-002", "林營養師", "nutrition02", "nutritionist", "0911777888", "健康飲食顧問所"]
    ].map(([id, name, username, role, phone, organization]) => ({
        id, name, username,
        email: `${username}@example.com`,
        password: sha256("123456"),
        phone, organization,
        role, status: "active",
        createdAt: "2026-07-01 09:00"
    }));
}

/**
 * 為 ACC-USER-002 / ACC-USER-003 產生 7 天健康紀錄。
 * ACC-USER-DEMO 已有 HR-001~003，依原邏輯跳過。
 */
function collaborationHealthRecords() {
    const records = [];
    // userIndex 0（ACC-USER-DEMO）已有紀錄，從 index 1 開始
    [["ACC-USER-002", 1], ["ACC-USER-003", 2]].forEach(([accountId, userIndex]) => {
        for (let day = 0; day < 7; day += 1) {
            const date = `2026-07-${String(15 + day).padStart(2, "0")}`;
            const weight = Number((64 + userIndex * 5 - day * 0.12).toFixed(1));
            const height = 165 + userIndex * 4;
            records.push({
                id: `HR-COLLAB-${userIndex + 1}-${day + 1}`,
                accountId,
                date,
                systolic: 116 + userIndex * 4,
                diastolic: 74 + userIndex * 2,
                weight, height,
                bmi: Number((weight / ((height / 100) ** 2)).toFixed(1)),
                heartRate: 68 + day + userIndex,
                steps: 6500 + day * 650 + userIndex * 400,
                exercise: 25 + day * 4,
                sleep: Number((7.6 - day * 0.08).toFixed(1)),
                water: 1600 + day * 100,
                diet: day % 2 ? "均衡餐盤" : "外食",
                bloodGlucose: 88 + day + userIndex * 3,
                createdAt: `${date} 20:00`
            });
        }
    });
    return records;
}

/** 六筆涵蓋 active／pending／expired／revoked 四種狀態的示範授權。 */
function collaborationAuthorizations(accounts) {
    const users = accounts.filter((a) => a.role === "user").slice(0, 3);
    const coaches = accounts.filter((a) => a.role === "coach").slice(0, 2);
    const diets = accounts.filter((a) => a.role === "nutritionist").slice(0, 2);

    const seeds = [
        [users[0], coaches[0], "coach", COACH_TYPES, "active", "2026-12-31"],
        [users[1], coaches[0], "coach", ["運動", "步數", "心率"], "active", "2026-11-30"],
        [users[2], coaches[1], "coach", ["睡眠", "體重"], "pending", "2026-10-31"],
        [users[0], diets[0], "nutritionist", NUTRITION_TYPES, "active", "2026-12-31"],
        [users[1], diets[1], "nutritionist", ["體重", "BMI", "飲水"], "expired", "2026-06-30"],
        [users[2], diets[0], "nutritionist", ["飲食", "血糖"], "revoked", "2026-12-31"]
    ];

    return seeds.map(([user, pro, role, types, status, end], index) => {
        if (!user || !pro) return null;
        return normalizeAuthorization({
            id: `AUTH-DEMO-${index + 1}`,
            userId: user.id,
            professionalId: pro.id,
            professionalRole: role,
            dataTypes: types,
            startDate: "2026-06-01",
            endDate: end,
            status,
            purpose: "示範健康管理",
            patientName: user.name,
            targetName: pro.name,
            createdAt: `2026-06-${String(index + 1).padStart(2, "0")} 09:00`,
            revokedAt: status === "revoked" ? "2026-06-20 09:00" : null
        }, accounts);
    }).filter(Boolean);
}

/** 每位專業人員 4 則建議，涵蓋四種進度狀態。 */
function collaborationAdvices(accounts) {
    const users = accounts.filter((a) => a.role === "user").slice(0, 3);
    const coaches = accounts.filter((a) => a.role === "coach").slice(0, 2);
    const diets = accounts.filter((a) => a.role === "nutritionist").slice(0, 2);
    const advices = [];

    [coaches[0], coaches[1], diets[0], diets[1]].forEach((pro, pi) => {
        if (!pro) return;
        for (let i = 0; i < 4; i += 1) {
            const user = users[i % users.length];
            const isCoach = pro.role === "coach";
            advices.push({
                id: `${isCoach ? "CA" : "NA"}-DEMO-${pi}-${i}`,
                professionalId: pro.id,
                professionalRole: pro.role,
                userId: user.id,
                title: isCoach ? `第 ${i + 1} 週運動計畫` : `第 ${i + 1} 週飲食計畫`,
                content: isCoach
                    ? "循序增加有氧與肌力活動，並依身體狀況調整。"
                    : "維持均衡餐盤、足量飲水並記錄每日飲食。",
                planPeriod: "每週",
                goal: isCoach ? "每週運動 150 分鐘" : "每日飲水 2000 ml",
                status: ["已發布", "使用者已閱讀", "進行中", "已完成"][i],
                createdAt: `2026-07-${String(10 + i).padStart(2, "0")} 10:00`,
                updatedAt: `2026-07-${String(10 + i).padStart(2, "0")} 10:00`,
                interactions: i > 1
                    ? [{
                        id: `INT-DEMO-${pi}-${i}`,
                        actorId: user.id,
                        actorRole: "user",
                        action: "reply",
                        content: "已開始執行，會持續回報。",
                        completion: i === 3 ? "100" : "50",
                        createdAt: `2026-07-${String(11 + i).padStart(2, "0")} 09:00`
                    }]
                    : []
            });
        }
    });
    return advices;
}

/** 前 10 則建議各發一則通知給對應使用者（固定 id，不會重複增生）。 */
function collaborationNotifications(advices) {
    return advices.slice(0, 10).map((item, index) => ({
        id: `NOTI-DEMO-${String(index + 1).padStart(2, "0")}`,
        accountId: item.userId,
        recipientId: item.userId,
        type: item.professionalRole === "coach" ? "coach-advice" : "nutrition-advice",
        title: "新的專業建議",
        message: item.title,
        createdAt: item.createdAt,
        read: false,
        isRead: false,
        relatedId: item.id,
        sourceId: item.id,
        relatedSection: "professional-advice-section",
        level: "info"
    }));
}

module.exports = {
    COACH_TYPES,
    NUTRITION_TYPES,
    normalizeAuthorization,
    collaborationAccounts,
    collaborationHealthRecords,
    collaborationAuthorizations,
    collaborationAdvices,
    collaborationNotifications
};
