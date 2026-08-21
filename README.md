# FHIR 競賽專案

本專案依照競賽規則建立，包含規劃文件、實作內容及學習紀錄。

## 目錄結構說明

- `規劃文件/`: **規劃文件**
  - 包含情境敘述、目標、需求分析、工作流程、使用角色及主要 FHIR Resource。
- `實作內容/`: **FHIR 基礎實作**
  - `規格/`: 資料規格文件。
  - `程式原始碼/`: 程式碼（可由 AI 輔助產生）。
  - `執行結果/`: 執行結果與 HAPI FHIR Server 讀取/上傳證明。
- `學習紀錄/`: **學習紀錄文件**
  - `影片筆記/`: 教學影片觀看筆記。
  - `AI互動紀錄/`: 與 AI 互動之說明與截圖。
  - `導師會議紀錄/`: 與 weaver（導師）諮詢紀錄。
  - `reflection.md`: 學習心得（需親自撰寫，不可由 AI 代寫）。

## 繳交提醒
1. 實作資料須上傳至 GitHub 並設為公開。
2. FHIR 資料須確保可上傳至 HAPI FHIR Server。
3. 學習心得至少 500 字，且**禁止 AI 代寫**。

---

## 快速開始

```bash
cd Contest
npm install     # 只需第一次
npm start       # 啟動後開 http://localhost:3000
```

Demo 帳號：`user01` / `coach01` / `nutrition01` / `admin01`，密碼皆為 `123456`。

要讓隊友或評審連進來（區域網路、Cloudflare Tunnel、雲端部署等完整步驟），
請看 **[docs/後端與資料庫說明.md](docs/後端與資料庫說明.md)**。

> 直接用 `file://` 開 `index.html` 仍可運作，但會退回單機的 localStorage 模式，
> 角色之間的資料不互通（右下角會顯示「離線模式」）。

## 程式碼目錄結構

```
Contest/
├── index.html                 登入 / 入口頁
├── pwa.html                   PWA 安裝導引頁
├── app-user.html              使用者端
├── app-coach.html             教練端
├── app-nutrition.html         營養師端
├── app-admin.html             管理員端
├── fhir-explorer.html         FHIR Resource 瀏覽器
├── health-insights.html       健康洞察報告
├── sync-history.html          裝置同步紀錄
├── watch.html                 手錶模式（完整版）
├── watch-lite.html            手錶模式（輕量版）
├── watch-lite-sync-history.html
│
├── server/                    後端（Express + JSON 檔案資料庫）
│   ├── server.js              API 與靜態檔托管
│   ├── db.js                  JSON 資料庫引擎（原子寫入、寫入佇列、自動備份）
│   ├── schema.js              資料綱要（哪些欄位進資料庫的單一事實來源）
│   ├── seed.js                初始 Demo 資料
│   ├── seed-collaboration.js  協作示範資料
│   ├── reset.js               命令列重置工具
│   └── data/db.json           資料庫本體（首次啟動自動產生）
│
├── css/                       所有樣式表
├── js/                        所有應用程式邏輯
│   └── api-client.js          前端同步層（localStorage ↔ 後端資料庫）
├── assets/                    App icon 與圖片（assets/img/）
├── vendor/                    第三方套件（Bootstrap Icons）
├── docs/                      規劃文件與各角色 Prompt、CLAUDE.md
├── _archive/                  已停用／舊版檔案（見下方說明）
│
├── manifest.json              PWA manifest
├── service-worker.js          Service Worker
├── package.json               僅供 dev 期 lint 使用
└── eslint.config.js
```

### 注意事項

- **資料儲存**：所有共用資料存在後端 `server/data/db.json`，前端 `localStorage` 只作為
  快取與離線退路。登入身分（`currentAccount`／`role`）刻意不同步，否則不同裝置會互相踢掉登入狀態。
- **HTML 一律放在根目錄**：`js/` 內的程式碼有頁面跳轉字串（例如 `location.href = 'app-user.html'`），
  這類相對路徑是以「HTML 文件所在位置」解析的。若把 HTML 移進子資料夾，這些跳轉會全部失效。
- **`manifest.json` 與 `service-worker.js` 必須留在根目錄**：Service Worker 的控制範圍（scope）
  取決於檔案所在層級，移入子資料夾會導致無法接管整站。
- **`_archive/` 內容**：
  - `script.js` — 已被 `js/shared.js` 取代，目前沒有任何頁面載入。
  - `sw.js` — 舊版 Service Worker，實際使用的是根目錄的 `service-worker.js`。
  - `health-record-work/` — 健康紀錄功能的獨立開發副本，缺少 `shared.js`／`vendor/` 無法單獨執行。
  - `誤上傳的git內部檔/` — 上傳時誤將 `.git` 資料夾內容當成一般檔案傳上 GitHub
    （`HEAD`、`config`、`objects/`、`refs/` 等），與專案無關，確認後可直接刪除。
- **目前未被任何頁面引用**：`js/device-ui.js`、`css/device.css`（`device-services.js` 有被 `watch.html` 使用）。
