/**
 * 資料庫初始種子資料。
 *
 * 內容對應改造前 js/shared.js 的 createDefaultState() 與 initDefaultAccounts()，
 * 讓「第一次啟動伺服器」與「舊版直接開 index.html」看到的 Demo 資料完全一致。
 *
 * 密碼一律以 SHA-256 雜湊儲存，與前端 hashPassword() 的演算法相同，
 * 因此前端送出的雜湊可以直接比對。四組 Demo 帳號的原始密碼都是 123456。
 */

"use strict";

const crypto = require("crypto");
const collab = require("./seed-collaboration");

const sha256 = (text) => crypto.createHash("sha256").update(String(text)).digest("hex");

function buildSeed() {
    const seed = buildBaseSeed();

    // 併入協作示範資料。原本這段由前端每個瀏覽器各自產生，現在集中在此，
    // 保證所有連線者看到的是同一份、id 固定、可重複重置的資料。
    seed.collections.accounts.push(...collab.collaborationAccounts(sha256));
    seed.collections.healthRecords.push(...collab.collaborationHealthRecords());

    const accounts = seed.collections.accounts;
    // 基礎的兩筆授權也要走同一套正規化，前端載入後才不會判定成「有異動」。
    seed.collections.authorizations = seed.collections.authorizations
        .map((auth) => collab.normalizeAuthorization(auth, accounts));
    seed.collections.authorizations.push(...collab.collaborationAuthorizations(accounts));

    const advices = collab.collaborationAdvices(accounts);
    seed.collections.professionalAdvices.push(...advices);
    seed.collections.notifications.push(...collab.collaborationNotifications(advices));

    seed.singletons.collaborationSeedVersion = 1;
    return seed;
}

function buildBaseSeed() {
    return {
        singletons: {
            patient: {
                name: "王小明",
                gender: "male",
                birthday: "1990-01-01",
                height: 175,
                targetWeight: 68,
                dailyStepGoal: 10000,
                weeklyExerciseGoal: 150,
                heightUpdatedAt: "2026-06-26 09:00"
            },
            hapiServerUrl: "https://hapi.fhir.org/baseR4",
            watchLite: {},
            watchLiteSync: {}
        },
        collections: {
            accounts: [
                { id: "ACC-USER-DEMO", name: "王小明", email: "user01@example.com", username: "user01", password: sha256("123456"), phone: "0912345678", organization: "XX大學", role: "user", status: "active", createdAt: "2026-06-23 10:30" },
                { id: "ACC-COACH-DEMO", name: "李教練", email: "coach01@example.com", username: "coach01", password: sha256("123456"), phone: "0922333444", organization: "健康運動中心", role: "coach", status: "active", createdAt: "2026-06-23 10:35" },
                { id: "ACC-NUTRITION-DEMO", name: "陳營養師", email: "nutrition01@example.com", username: "nutrition01", password: sha256("123456"), phone: "0933555666", organization: "營養照護中心", role: "nutritionist", status: "active", createdAt: "2026-06-23 10:40" },
                { id: "ACC-ADMIN-DEMO", name: "系統管理員", email: "admin01@example.com", username: "admin01", password: sha256("123456"), phone: "0944777888", organization: "平台管理部", role: "admin", status: "active", createdAt: "2026-06-23 10:45" }
            ],
            healthRecords: [
                { id: "HR-001", accountId: "ACC-USER-DEMO", date: "2026-06-20", systolic: 118, diastolic: 76, weight: 71.8, height: 170, heartRate: 72, steps: 7800, exercise: 30, bmi: 24.8 },
                { id: "HR-002", accountId: "ACC-USER-DEMO", date: "2026-06-22", systolic: 124, diastolic: 80, weight: 71.2, height: 170, heartRate: 76, steps: 9200, exercise: 45, bmi: 24.6 },
                { id: "HR-003", accountId: "ACC-USER-DEMO", date: "2026-06-26", systolic: 126, diastolic: 82, weight: 70.8, height: 170, heartRate: 74, steps: 10400, exercise: 55, bmi: 24.5 }
            ],
            // 個人資料改為每個帳號一份。singletons.patient 保留為新帳號的預設值範本。
            patientProfiles: [
                { id: "ACC-USER-DEMO", name: "王小明", gender: "male", birthday: "1990-01-01", height: 175, targetWeight: 68, dailyStepGoal: 10000, weeklyExerciseGoal: 150, heightUpdatedAt: "2026-06-26 09:00" },
                { id: "ACC-USER-002", name: "林怡君", gender: "female", birthday: "1994-05-12", height: 169, targetWeight: 62, dailyStepGoal: 9000, weeklyExerciseGoal: 150, heightUpdatedAt: "2026-07-01 09:00" },
                { id: "ACC-USER-003", name: "陳志豪", gender: "male", birthday: "1988-11-03", height: 173, targetWeight: 72, dailyStepGoal: 11000, weeklyExerciseGoal: 180, heightUpdatedAt: "2026-07-01 09:00" }
            ],
            authorizations: [
                { id: "AUTH-20260628-001", patientId: "ACC-USER-DEMO", patientName: "王小明", targetRole: "coach", targetName: "李教練", dataScopes: ["運動紀錄", "心率", "步數"], duration: "永久授權", status: "有效", hash: "0xA7F391BC8E44", createdAt: "2026-06-28 10:30", expiredAt: "永久授權" },
                { id: "AUTH-20260628-002", patientId: "ACC-USER-DEMO", patientName: "王小明", targetRole: "nutritionist", targetName: "陳營養師", dataScopes: ["BMI", "體重", "血壓"], duration: "永久授權", status: "有效", hash: "0x4B21E0889F02", createdAt: "2026-06-28 10:35", expiredAt: "永久授權" }
            ],
            registrations: [
                { id: "REG-20260623-001", accountId: "ACC-USER-DEMO", teamName: "FHIR 健康隊", projectName: "AI 健康追蹤與運動管理平台", category: "運動健康", leaderName: "王小明", email: "test@example.com", phone: "0912345678", organization: "XX大學", members: ["陳小華", "林小美"], description: "以 FHIR 串接健康紀錄，並提供 AI 建議與角色權限管理。", roles: "user, coach, nutritionist, admin", fhirResources: "Patient, Observation, Practitioner", githubUrl: "https://github.com/example/ai-health", demoUrl: "", note: "", status: "待審核", reviewComment: "", createdAt: "2026-06-23 10:30" }
            ],
            trainingRecords: [
                { id: "TR-001", coachId: "ACC-COACH-DEMO", studentName: "王小明", title: "本週訓練建議", content: "維持每週 150 分鐘中等強度有氧，加入 2 次肌力訓練。", createdAt: "2026-06-24 14:00" }
            ],
            nutritionRecords: [
                { id: "NR-001", nutritionistId: "ACC-NUTRITION-DEMO", caseName: "王小明", title: "飲食調整", content: "增加蔬菜與優質蛋白質，晚餐減少精緻澱粉。", createdAt: "2026-06-24 15:00" }
            ],
            blockchainLogs: [
                { id: "BC-001", hash: "0xA7F391BC8E44", source: "王小明", event: "授權 coach exercise", createdAt: "2026-06-24 10:00" },
                { id: "BC-002", hash: "0x4B21E0889F02", source: "王小明", event: "授權 nutritionist nutrition", createdAt: "2026-06-24 10:15" }
            ],
            notifications: [
                { id: "NT-001", accountId: "all", title: "系統已啟用正式登入", message: "請使用帳號密碼登入，或使用 Demo 快速登入體驗角色權限。", createdAt: "2026-06-26 09:00", isRead: false },
                { id: "NT-002", accountId: "ACC-USER-DEMO", title: "報名資料已建立", message: "你的競賽報名目前為待審核。", createdAt: "2026-06-23 10:30", isRead: false }
            ],
            auditLogs: [
                { id: "LOG-20260628-001", actor: "王小明", role: "user", action: "新增健康資料", target: "Observation", time: "2026-06-28 10:30", status: "Success" }
            ],
            professionalAdvices: [],
            careTeamMessages: [],
            assistantMessages: [],
            fhirSyncLogs: [],
            devices: [],
            deviceData: [],
            deviceSyncLogs: [],
            fhirDevices: [],
            fhirDeviceObservations: [],
            deviceRecords: [],
            aiAdvice: [],

            // ── 跨系統互通 ───────────────────────────────────────────
            // 一律以「類型」描述外部系統，不指名任何真實團隊或作品。
            // 這樣宣稱的是「任何符合這個類型的系統都能接」，比指名特定一家更強。
            externalSystems: [
                {
                    id: "EXT-MOTION-A", name: "Partner System A", kind: "motion-assessment",
                    organizationName: "外部運動評估系統", baseUrl: "https://partner-a.example.org/fhir",
                    status: "active", allowedScopes: ["步數", "心率", "運動紀錄"],
                    registeredAt: "2026-08-01 09:00"
                },
                {
                    id: "EXT-REHAB-B", name: "Partner System B", kind: "rehabilitation",
                    organizationName: "外部復健資訊系統", baseUrl: "https://partner-b.example.org/fhir",
                    status: "active", allowedScopes: ["運動紀錄", "心率", "體重"],
                    registeredAt: "2026-08-01 09:10"
                },
                {
                    id: "EXT-MEDSAFE-C", name: "Partner System C", kind: "medication-safety",
                    organizationName: "外部用藥安全系統", baseUrl: "https://partner-c.example.org/fhir",
                    status: "active", allowedScopes: ["血壓", "體重", "BMI"],
                    registeredAt: "2026-08-01 09:20"
                }
            ],
            interopInbox: [],
            serviceRequests: [],
            procedures: [],
            detectedIssues: [],
            interopLogs: []
        }
    };
}

module.exports = { buildSeed, sha256 };
