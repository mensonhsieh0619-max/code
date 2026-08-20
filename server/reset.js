/**
 * 命令列重置資料庫：npm run reset
 *
 * 有一個容易踩的坑：伺服器把資料庫**存在記憶體裡**，檔案只是持久化備份。
 * 如果這支腳本直接改寫 db.json，正在執行中的伺服器完全不知情，
 * 它下一次寫入就會用記憶體裡的舊資料把剛重置的檔案整個蓋回去 ——
 * 看起來像「重置沒有生效」。
 *
 * 所以順序是：
 *   1. 先問伺服器在不在。在的話走 POST /api/reset，讓它自己重置記憶體與檔案。
 *   2. 伺服器沒開，才直接改寫檔案。
 */

"use strict";

const PORT = Number(process.env.PORT) || 3000;
const BASE = `http://localhost:${PORT}`;

async function serverIsUp() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
        const response = await fetch(`${BASE}/api/health`, { signal: controller.signal });
        return response.ok;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

(async () => {
    if (await serverIsUp()) {
        const response = await fetch(`${BASE}/api/reset`, { method: "POST" });
        if (!response.ok) {
            console.error(`重置失敗：伺服器回應 HTTP ${response.status}`);
            process.exit(1);
        }
        const body = await response.json();
        console.log(`已透過執行中的伺服器重置為初始 Demo 資料，rev=${body.rev}`);
        console.log("各分頁會在下一次輪詢（最多 4 秒）自動同步到新資料。");
        return;
    }

    // 伺服器沒開：直接操作檔案
    const db = require("./db");
    db.load();
    const { rev } = await db.reset();
    await db.flush();
    console.log(`伺服器未執行，已直接重置資料庫檔案，rev=${rev}`);
})().catch((error) => {
    console.error("重置失敗：", error.message);
    process.exit(1);
});
