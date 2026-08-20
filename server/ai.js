/**
 * OpenAI 代理層。
 *
 * ── 為什麼一定要有這一層 ────────────────────────────────────────
 * API 金鑰**絕對不能**出現在前端。只要寫進 js/ 底下任何檔案，任何人按 F12
 * 就看得到；一旦部署到公開網址，金鑰會在數小時內被自動掃描程式撿走盜刷。
 * 所以呼叫路徑必須是：瀏覽器 → 這台伺服器 → OpenAI，
 * 金鑰只存在伺服器的環境變數裡，永遠不離開伺服器。
 *
 * ── 這一層還負責控制成本與濫用 ──────────────────────────────────
 * 公開網址等於把你的 OpenAI 帳單開放給全世界，所以這裡做了：
 *   · 每個 IP 的請求速率限制
 *   · 對話歷史長度與單則訊息長度上限
 *   · 逾時中斷
 * 沒有這些，一個惡意腳本就能在一夜之間把額度用完。
 */

"use strict";

const fs = require("fs");
const path = require("path");

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const DEFAULT_MODEL = "gpt-4o-mini";

// 成本與濫用防護的上限
const MAX_HISTORY = 12;          // 最多帶幾則對話歷史
const MAX_CHARS_PER_MESSAGE = 1200;
const MAX_OUTPUT_TOKENS = 600;
const REQUEST_TIMEOUT_MS = 30000;
const RATE_LIMIT = { windowMs: 5 * 60 * 1000, max: 30 };   // 每個 IP 每 5 分鐘 30 次

// ─── .env 載入 ─────────────────────────────────────────────────────────

/**
 * 讀取專案根目錄的 .env。
 * 刻意不用 dotenv 套件：這裡只需要十幾行，少一個相依就少一個安裝失敗的可能。
 * 已經存在於環境變數的值優先（雲端平台的設定不該被檔案覆蓋）。
 */
function loadEnv() {
    const file = path.join(__dirname, "..", ".env");
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const text = line.trim();
        if (!text || text.startsWith("#")) continue;
        const eq = text.indexOf("=");
        if (eq < 1) continue;
        const key = text.slice(0, eq).trim();
        let value = text.slice(eq + 1).trim();
        // 去掉包住值的引號
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        if (process.env[key] === undefined) process.env[key] = value;
    }
}

/**
 * 金鑰是否已正確填入。
 *
 * 不能只判斷「有沒有值」：如果使用者複製了 .env.example 卻忘了替換，
 * 變數裡會是範本文字，Boolean() 判定為 true，於是伺服器宣稱 AI 已啟用，
 * 但每一次呼叫都失敗。與其這樣，不如直接視為未設定，退回規則式回覆。
 *
 * 真正的 OpenAI 金鑰格式是 sk- 開頭，後面只有英數、底線與連字號。
 */
function isEnabled() {
    const key = String(process.env.OPENAI_API_KEY || "").trim();
    return /^sk-[A-Za-z0-9_-]{20,}$/.test(key);
}
const model = () => process.env.OPENAI_MODEL || DEFAULT_MODEL;

// ─── 速率限制 ──────────────────────────────────────────────────────────

const hits = new Map();   // ip → 時間戳陣列

function rateLimit(ip) {
    const now = Date.now();
    const list = (hits.get(ip) || []).filter((t) => now - t < RATE_LIMIT.windowMs);
    if (list.length >= RATE_LIMIT.max) {
        const retryAfter = Math.ceil((RATE_LIMIT.windowMs - (now - list[0])) / 1000);
        return { ok: false, retryAfter };
    }
    list.push(now);
    hits.set(ip, list);
    // 避免 Map 無限成長
    if (hits.size > 500) {
        for (const [key, times] of hits) {
            if (!times.some((t) => now - t < RATE_LIMIT.windowMs)) hits.delete(key);
        }
    }
    return { ok: true };
}

// ─── 提示詞 ────────────────────────────────────────────────────────────

/**
 * 共用的角色設定。
 *
 * 醫療情境的責任邊界要寫死在系統提示裡，不能指望使用者不問診斷問題：
 * 模型必須維持在「一般健康促進建議」，遇到危險數值要引導就醫，不做診斷。
 */
const SAFETY_RULES = [
    "你是「AI 健康追蹤與運動管理平台」的健康助理，服務對象是一般民眾。",
    "一律使用繁體中文（台灣用語）回答，語氣專業但親切。",
    "你提供的是一般健康促進與生活型態建議，不是醫療診斷。",
    "絕對不要診斷疾病、不要建議使用或停用任何藥物、不要解讀為醫囑。",
    "當數值達到危險範圍（例如收縮壓 ≥140 或舒張壓 ≥90、心率 >120 或 <45），必須明確建議儘速諮詢醫療專業人員。",
    "只根據提供的數據作答；沒有資料時直接說明缺少哪項資料，不要編造數字。",
    "回答簡潔，控制在 200 字以內，必要時使用短條列。"
].join("\n");

function profileBlock(profile) {
    if (!profile || typeof profile !== "object") return "目前沒有可用的健康數據。";
    const rows = [
        ["姓名", profile.name],
        ["最新量測日期", profile.date],
        ["BMI", profile.bmi],
        ["身高(cm)", profile.height],
        ["體重(kg)", profile.weight],
        ["血壓(mmHg)", profile.systolic && profile.diastolic ? `${profile.systolic}/${profile.diastolic}` : null],
        ["心率(bpm)", profile.heartRate],
        ["步數", profile.steps],
        ["睡眠(小時)", profile.sleep],
        ["飲水(ml)", profile.water],
        ["本週運動(分鐘)", profile.weeklyExercise],
        ["健康分數", profile.score],
        ["風險等級", profile.riskLevel],
        ["風險標籤", Array.isArray(profile.riskTags) && profile.riskTags.length ? profile.riskTags.join("、") : null]
    ].filter(([, value]) => value !== undefined && value !== null && value !== "" && value !== "--");

    if (!rows.length) return "目前沒有可用的健康數據。";
    return rows.map(([label, value]) => `- ${label}：${value}`).join("\n");
}

// ─── 呼叫 OpenAI ───────────────────────────────────────────────────────

async function callOpenAI(messages, { jsonMode = false, maxTokens = MAX_OUTPUT_TOKENS } = {}) {
    if (!isEnabled()) {
        const error = new Error("伺服器尚未設定 OPENAI_API_KEY");
        error.status = 503;
        throw error;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
        const response = await fetch(OPENAI_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${process.env.OPENAI_API_KEY}`
            },
            body: JSON.stringify({
                model: model(),
                messages,
                max_tokens: maxTokens,
                temperature: 0.7,
                ...(jsonMode ? { response_format: { type: "json_object" } } : {})
            }),
            signal: controller.signal
        });

        const body = await response.json().catch(() => ({}));

        if (!response.ok) {
            // 把 OpenAI 的錯誤翻成使用者看得懂的訊息。
            // 注意：絕不能把原始錯誤直接吐回前端，裡面可能含有請求細節。
            const code = body?.error?.code || body?.error?.type || "";
            const map = {
                invalid_api_key: "OpenAI 金鑰無效，請確認 .env 裡的 OPENAI_API_KEY。",
                insufficient_quota: "OpenAI 帳戶額度不足，請至 OpenAI 後台確認用量與付款方式。",
                model_not_found: `找不到模型「${model()}」，請確認帳戶是否有此模型的存取權。`,
                rate_limit_exceeded: "OpenAI 目前限流中，請稍候再試。"
            };
            const error = new Error(map[code] || `OpenAI 回應錯誤（HTTP ${response.status}）`);
            error.status = response.status === 401 ? 502 : 502;
            error.upstream = code || String(response.status);
            throw error;
        }

        const text = body?.choices?.[0]?.message?.content;
        if (!text) {
            const error = new Error("OpenAI 沒有回傳內容");
            error.status = 502;
            throw error;
        }
        return { text, usage: body.usage || null };
    } catch (error) {
        if (error.name === "AbortError") {
            const timeout = new Error(`OpenAI 回應逾時（超過 ${REQUEST_TIMEOUT_MS / 1000} 秒）`);
            timeout.status = 504;
            throw timeout;
        }
        if (!error.status) {
            error.status = 502;
            error.message = `無法連線 OpenAI：${error.message}`;
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

// ─── 對外功能 ──────────────────────────────────────────────────────────

/** AI 助理對話。 */
async function chat(history, profile) {
    const trimmed = (Array.isArray(history) ? history : [])
        .slice(-MAX_HISTORY)
        .filter((item) => item && (item.role === "user" || item.role === "assistant") && item.content)
        .map((item) => ({
            role: item.role,
            content: String(item.content).slice(0, MAX_CHARS_PER_MESSAGE)
        }));

    if (!trimmed.length) {
        const error = new Error("沒有可回答的問題");
        error.status = 400;
        throw error;
    }

    const messages = [
        {
            role: "system",
            content: `${SAFETY_RULES}\n\n以下是這位使用者目前的健康數據，回答時請以這些數據為準：\n${profileBlock(profile)}`
        },
        ...trimmed
    ];

    const { text, usage } = await callOpenAI(messages);
    return { reply: text.trim(), usage };
}

/**
 * 產生健康分析建議文字。
 *
 * 分數、風險等級、風險標籤是前端用固定規則算出來的，這裡不重算 ——
 * 競賽場合被問到「這個分數怎麼來的」必須答得出計算依據，
 * 交給模型算會變成無法重現、也無法解釋的黑箱。模型只負責把數據寫成建議。
 */
async function analysis(profile) {
    const messages = [
        {
            role: "system",
            content: `${SAFETY_RULES}

你要輸出一份健康建議，格式為 JSON 物件，鍵值如下（全部都必須有，值為繁體中文字串）：
{
  "summary": "整體摘要，2-3 句，點出最需要注意的一項",
  "dietAdvice": "飲食建議",
  "exerciseAdvice": "運動建議",
  "sleepAdvice": "睡眠建議",
  "waterAdvice": "飲水建議",
  "medicalAdvice": "就醫或追蹤建議",
  "lifestyleAdvice": "生活型態建議"
}
每項 40-70 字，必須具體對應下方數據，不要寫空泛的通則。只輸出 JSON，不要加任何說明文字。`
        },
        {
            role: "user",
            content: `這是使用者的健康數據：\n${profileBlock(profile)}`
        }
    ];

    const { text, usage } = await callOpenAI(messages, { jsonMode: true, maxTokens: 900 });

    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        const error = new Error("AI 回傳的格式無法解析");
        error.status = 502;
        throw error;
    }

    const keys = ["summary", "dietAdvice", "exerciseAdvice", "sleepAdvice", "waterAdvice", "medicalAdvice", "lifestyleAdvice"];
    const out = {};
    for (const key of keys) {
        if (typeof parsed[key] === "string" && parsed[key].trim()) out[key] = parsed[key].trim();
    }
    if (!Object.keys(out).length) {
        const error = new Error("AI 回傳的內容不完整");
        error.status = 502;
        throw error;
    }
    return { advice: out, usage };
}

module.exports = { loadEnv, isEnabled, model, rateLimit, chat, analysis, RATE_LIMIT };
