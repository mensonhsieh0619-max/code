/**
 * JSON 檔案資料庫引擎。
 *
 * 用單一 JSON 檔當資料庫，在這個規模（Demo、數百筆資料、個位數同時連線）
 * 是合理的；但「直接 JSON.stringify 寫檔」有兩個會出事的地方，這支檔案就是
 * 為了處理它們而存在：
 *
 *   1. 寫到一半當掉 → 檔案毀損、資料全失。
 *      對策：先寫 db.json.tmp，fsync 後才 rename 覆蓋。rename 在同一個磁碟
 *      分割區上是原子操作，所以 db.json 永遠是「完整的舊版」或「完整的新版」，
 *      不會出現半截 JSON。
 *
 *   2. 兩個請求同時 read-modify-write → 後寫的把先寫的蓋掉（lost update）。
 *      對策：所有寫入排進同一條 Promise 佇列，序列化執行。Node 是單執行緒，
 *      只要不在讀寫之間 await，佇列就足以保證交易性。
 *
 * 另外每次寫入前會把舊檔複製到 data/backups/，保留最近 REV 個版本，
 * 讓 Demo 當天真的改壞時可以直接還原。
 */

"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

const { COLLECTIONS, SINGLETONS, keyOf } = require("./schema");
const { buildSeed } = require("./seed");

const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const TMP_FILE = path.join(DATA_DIR, "db.json.tmp");
const BACKUP_DIR = path.join(DATA_DIR, "backups");
const MAX_BACKUPS = 20;

/** 記憶體中的資料庫。檔案是持久化備份，讀取一律走記憶體，所以讀取是 O(1)。 */
let db = null;
/** 寫入佇列尾端。每個寫入都接在前一個之後，達成序列化。 */
let writeChain = Promise.resolve();

// ─── 檔案讀寫 ──────────────────────────────────────────────────────────

function ensureDirs() {
    for (const dir of [DATA_DIR, BACKUP_DIR]) {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }
}

/** 補齊 schema 有、但檔案裡缺少的欄位，讓舊資料檔也能被新版程式讀取。 */
function normalize(raw) {
    const seed = buildSeed();
    const out = {
        rev: Number(raw?.rev) || 0,
        updatedAt: raw?.updatedAt || new Date().toISOString(),
        collections: {},
        singletons: {}
    };
    for (const name of COLLECTIONS) {
        const value = raw?.collections?.[name];
        out.collections[name] = Array.isArray(value) ? value : (seed.collections[name] || []);
    }
    for (const name of SINGLETONS) {
        out.singletons[name] = raw?.singletons?.[name] !== undefined
            ? raw.singletons[name]
            : seed.singletons[name];
    }
    return out;
}

function load() {
    ensureDirs();
    if (!fs.existsSync(DB_FILE)) {
        const seed = buildSeed();
        db = normalize({ rev: 1, updatedAt: new Date().toISOString(), ...seed });
        fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), "utf8");
        console.log(`[db] 建立新資料庫：${DB_FILE}`);
        return db;
    }
    try {
        db = normalize(JSON.parse(fs.readFileSync(DB_FILE, "utf8")));
        console.log(`[db] 已載入資料庫 rev=${db.rev}`);
    } catch (error) {
        // 檔案毀損時不要靜靜地把資料清掉——先留證據再重建。
        const rescue = path.join(BACKUP_DIR, `corrupt-${Date.now()}.json`);
        try { fs.copyFileSync(DB_FILE, rescue); } catch { /* 連複製都失敗就算了 */ }
        console.error(`[db] db.json 解析失敗，已保留原檔於 ${rescue}，改用種子資料重建`);
        const seed = buildSeed();
        db = normalize({ rev: 1, updatedAt: new Date().toISOString(), ...seed });
    }
    return db;
}

function rotateBackups() {
    if (!fs.existsSync(DB_FILE)) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    try {
        fs.copyFileSync(DB_FILE, path.join(BACKUP_DIR, `db-${stamp}.json`));
        const files = fs.readdirSync(BACKUP_DIR)
            .filter((name) => name.startsWith("db-") && name.endsWith(".json"))
            .sort();
        for (const stale of files.slice(0, Math.max(0, files.length - MAX_BACKUPS))) {
            fs.unlinkSync(path.join(BACKUP_DIR, stale));
        }
    } catch (error) {
        console.warn("[db] 備份失敗（不影響寫入）：", error.message);
    }
}

/** 原子寫入：tmp → fsync → rename。 */
async function persist() {
    ensureDirs();
    rotateBackups();
    const payload = JSON.stringify(db, null, 2);
    const handle = await fsp.open(TMP_FILE, "w");
    try {
        await handle.writeFile(payload, "utf8");
        await handle.sync();           // 確保資料真的落到磁碟才 rename
    } finally {
        await handle.close();
    }
    await fsp.rename(TMP_FILE, DB_FILE);
}

// ─── 讀取 ──────────────────────────────────────────────────────────────

function snapshot() {
    if (!db) load();
    return JSON.parse(JSON.stringify(db));
}

function currentRev() {
    if (!db) load();
    return db.rev;
}

// ─── 寫入 ──────────────────────────────────────────────────────────────

/**
 * 套用一批操作並持久化。
 *
 * ops 形如：
 *   { type: "upsert",    collection: "healthRecords", records: [{ id, ... }] }
 *   { type: "delete",    collection: "healthRecords", ids: ["HR-001"] }
 *   { type: "replace",   collection: "watchLite",     records: [...] }   // 無 id 的集合
 *   { type: "singleton", name: "patient",             value: { ... } }
 *
 * 之所以用「操作」而不是「整份覆蓋」：兩個角色同時在線時，
 * 整份覆蓋會讓後送出的人把對方剛新增的資料整個洗掉；
 * 以 id 為單位的 upsert/delete 則能自然合併，互不干擾。
 */
function applyOps(ops) {
    const queued = writeChain.then(async () => {
        if (!db) load();
        const applied = [];

        for (const op of Array.isArray(ops) ? ops : []) {
            if (!op || typeof op !== "object") continue;

            if (op.type === "singleton") {
                if (!SINGLETONS.includes(op.name)) continue;
                db.singletons[op.name] = op.value;
                applied.push(`singleton:${op.name}`);
                continue;
            }

            if (!COLLECTIONS.includes(op.collection)) continue;
            const list = db.collections[op.collection];

            const key = keyOf(op.collection);

            if (op.type === "upsert") {
                for (const record of Array.isArray(op.records) ? op.records : []) {
                    if (!record || record[key] === undefined || record[key] === null) continue;
                    const index = list.findIndex((item) => item && item[key] === record[key]);
                    if (index >= 0) list[index] = record;
                    else list.push(record);
                    applied.push(`upsert:${op.collection}:${record[key]}`);
                }
            } else if (op.type === "delete") {
                const ids = new Set((Array.isArray(op.ids) ? op.ids : []).map(String));
                if (!ids.size) continue;
                const before = list.length;
                db.collections[op.collection] = list.filter((item) => !ids.has(String(item && item[key])));
                applied.push(`delete:${op.collection}:${before - db.collections[op.collection].length}`);
            } else if (op.type === "replace") {
                if (!Array.isArray(op.records)) continue;
                db.collections[op.collection] = op.records;
                applied.push(`replace:${op.collection}:${op.records.length}`);
            }
        }

        if (applied.length) {
            db.rev += 1;
            db.updatedAt = new Date().toISOString();
            await persist();
        }
        return { rev: db.rev, applied };
    });

    // 佇列本身不能因為單次失敗而斷掉，否則之後所有寫入都會被拒絕。
    writeChain = queued.catch(() => {});
    return queued;
}

/** 還原成出廠 Demo 資料。 */
function reset() {
    const queued = writeChain.then(async () => {
        const seed = buildSeed();
        const nextRev = (db ? db.rev : 0) + 1;
        db = normalize({ rev: nextRev, updatedAt: new Date().toISOString(), ...seed });
        await persist();
        console.log(`[db] 已重置為種子資料 rev=${db.rev}`);
        return { rev: db.rev };
    });
    writeChain = queued.catch(() => {});
    return queued;
}

/** 等待所有排隊中的寫入完成（關機時用）。 */
function flush() {
    return writeChain;
}

module.exports = { load, snapshot, currentRev, applyOps, reset, flush, DB_FILE };
