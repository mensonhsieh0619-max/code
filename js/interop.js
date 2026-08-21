/**
 * 跨系統互通中心 —— 前端。
 *
 * 三個角色各取所需，共用同一份 state：
 *   管理員   interop-section        外部系統註冊、匯入外部 Bundle、互通稽核、對外端點測試台
 *   使用者   interop-user-section   待採納的外部資料、外部處方與執行回報、外部健康警示
 *   教練／營養師                    在既有的學員／個案卡片內加一塊外部資料（不新增導覽項目）
 *
 * ── 兩條不能違反的線 ──────────────────────────────────────────────
 * 1. 所有寫入一律走 saveState()，同步層會自動算差異送出。
 *    這裡沒有、也不該有第二套上傳邏輯。
 * 2. 外部進來的資料給教練／營養師看之前，一樣要過 isAuthorizationValid()
 *    與 authAllows()。資料來自外部不是繞過授權的理由 —— 那會直接
 *    打掉平台的核心賣點。
 */

(function () {
    "use strict";

    // 與使用者端「授權分享」的 checkbox value 完全一致。三處必須同一套字串。
    const SCOPES = ["血壓", "體重", "BMI", "心率", "步數", "運動紀錄"];

    /** 外部系統類型。一律以「類型」描述，不指名任何真實團隊或作品。 */
    const SYSTEM_KINDS = {
        "motion-assessment": "運動評估系統",
        "rehabilitation": "復健資訊系統",
        "medication-safety": "用藥安全系統"
    };

    /** 驗證狀態詞彙沿用 js/fhir-explorer.js 的 STATUS_LABELS，不另外發明一套。 */
    const STATUS_LABELS = { valid: "Valid", warning: "Warning", error: "Error", unvalidated: "尚未驗證" };

    const SAMPLE_BUNDLES = [
        { file: "sample-motion-assessment.json", label: "運動評估系統 → Observation × 3", systemKind: "motion-assessment" },
        { file: "sample-rehab-prescription.json", label: "復健資訊系統 → ServiceRequest × 1", systemKind: "rehabilitation" },
        { file: "sample-medication-alert.json", label: "用藥安全系統 → DetectedIssue × 1", systemKind: "medication-safety" }
    ];

    /** 健康紀錄欄位 → 授權範圍。決定一筆外部量測要不要對教練／營養師顯示。 */
    const FIELD_SCOPE = {
        systolic: "血壓", diastolic: "血壓", weight: "體重", bmi: "BMI",
        heartRate: "心率", steps: "步數", exercise: "運動紀錄"
    };

    const SEVERITY_TEXT = { high: "高", moderate: "中", low: "低" };

    // ── 小工具 ──────────────────────────────────────────────────────

    const html = (value) => (typeof escapeHTML === "function" ? escapeHTML(String(value ?? "")) : String(value ?? ""));
    const toast = (message) => (typeof showToast === "function" ? showToast(message) : console.log(message));
    const stamp = () => (typeof nowText === "function" ? nowText() : new Date().toISOString().slice(0, 16).replace("T", " "));
    const newId = (prefix) => (typeof uid === "function" ? uid(prefix) : `${prefix}-${Date.now()}`);

    /** state 上的集合。伺服器沒回或還沒同步時一律當空陣列，不要讓畫面炸掉。 */
    const list = (name) => (Array.isArray(state[name]) ? state[name] : []);

    function ensureCollections() {
        ["externalSystems", "interopInbox", "serviceRequests", "procedures", "detectedIssues", "interopLogs"]
            .forEach((name) => { if (!Array.isArray(state[name])) state[name] = []; });
    }

    const systemById = (id) => list("externalSystems").find((item) => item.id === id);
    const systemName = (id) => systemById(id)?.name || id || "未知系統";

    function statusBadge(status) {
        const key = STATUS_LABELS[status] ? status : "unvalidated";
        const cls = key === "valid" ? "valid" : key === "error" ? "error" : "warning";
        return `<span class="fhir-status-badge ${cls}">${html(STATUS_LABELS[key])}</span>`;
    }

    async function api(path, options) {
        const response = await fetch(`${window.location.origin}${path}`, options);
        const body = await response.json().catch(() => ({}));
        return { ok: response.ok, status: response.status, body };
    }

    // ══════════════════════════════════════════════════════════════
    //  管理員端
    // ══════════════════════════════════════════════════════════════

    function renderAdminInterop() {
        const section = document.getElementById("interop-section");
        if (!section || getCurrentRole() !== "admin") return;
        ensureCollections();

        section.innerHTML = `
            <h2 class="section-title">跨系統互通中心</h2>
            ${topologyCard()}
            ${systemRegistryCard()}
            ${importCard()}
            ${auditCard()}
        `;
        refreshSystemSelects();
    }

    /** 卡片 1：互通拓樸圖。沿用 FHIR 驗證中心既有的 .fhir-flow-* 樣式。 */
    function topologyCard() {
        const flow = (nodes) => `<div class="fhir-flow">${nodes.map((node, index) =>
            (index ? `<span class="fhir-flow-arrow">→</span>` : "") + `<span class="fhir-flow-node">${html(node)}</span>`
        ).join("")}</div>`;

        return `
        <div class="card">
            <h3>互通拓樸</h3>
            <p class="muted">平台對外提供標準 FHIR 端點與 CapabilityStatement。任何符合這些型別的外部系統都能對接，不需要為單一系統客製。</p>
            <p><strong>① Inbound —— 接收外部量測</strong></p>
            ${flow(["外部系統 Bundle", "驗證", "正規化", "使用者採納", "健康時間軸"])}
            <p style="margin-top:14px"><strong>② Closed Loop —— 處方閉環</strong></p>
            ${flow(["ServiceRequest", "使用者執行", "Procedure（basedOn）", "回報 Bundle"])}
            <p style="margin-top:14px"><strong>③ Outbound —— 依同意對外提供</strong></p>
            ${flow(["外部系統請求", "Consent 同意閘", "逐欄位過濾", "AuditEvent 稽核"])}
        </div>`;
    }

    /** 卡片 2：外部系統註冊。 */
    function systemRegistryCard() {
        const systems = list("externalSystems");
        return `
        <div class="card" style="margin-top:16px">
            <h3>外部系統註冊</h3>
            <p class="muted">已註冊的系統才能匯入資料或讀取本平台資源。「允許讀取的資料範圍」是機構層級的上限，使用者本人的同意仍然是必要條件。</p>
            <form onsubmit="return InteropUI.registerSystem(event)">
                <div class="form-row-2">
                    <div class="form-group">
                        <label for="interop-system-name">系統名稱</label>
                        <input id="interop-system-name" type="text" placeholder="例如 Partner System D" required />
                    </div>
                    <div class="form-group">
                        <label for="interop-system-kind">系統類型</label>
                        <select id="interop-system-kind" required>
                            ${Object.entries(SYSTEM_KINDS).map(([value, label]) =>
                                `<option value="${html(value)}">${html(label)}</option>`).join("")}
                        </select>
                    </div>
                </div>
                <div class="form-row-2">
                    <div class="form-group">
                        <label for="interop-system-org">機構名稱</label>
                        <input id="interop-system-org" type="text" placeholder="對應 FHIR Organization.name" required />
                    </div>
                    <div class="form-group">
                        <label for="interop-system-url">Base URL</label>
                        <input id="interop-system-url" type="text" placeholder="https://partner.example.org/fhir" required />
                    </div>
                </div>
                <div class="form-group">
                    <label>允許讀取的資料範圍</label>
                    <div class="checkbox-group">
                        ${SCOPES.map((scope) =>
                            `<label><input type="checkbox" name="interop-scope" value="${html(scope)}" /> ${html(scope)}</label>`).join("")}
                    </div>
                </div>
                <button type="submit" class="primary-button">註冊系統</button>
            </form>

            <div class="health-record-table-wrapper" style="margin-top:16px">
                <table>
                    <thead><tr><th>系統</th><th>類型</th><th>機構</th><th>允許範圍</th><th>狀態</th><th>操作</th></tr></thead>
                    <tbody>
                        ${systems.map((item) => `
                            <tr>
                                <td>${html(item.name)}<br><small class="muted">${html(item.id)}</small></td>
                                <td>${html(SYSTEM_KINDS[item.kind] || item.kind)}</td>
                                <td>${html(item.organizationName)}<br><small class="muted">${html(item.baseUrl)}</small></td>
                                <td>${(item.allowedScopes || []).map((scope) => `<span class="scope-badge">${html(scope)}</span>`).join(" ") || "<span class='muted'>未設定</span>"}</td>
                                <td>${item.status === "active" ? '<span class="status active">啟用</span>' : '<span class="status disabled">停用</span>'}</td>
                                <td><button class="mini-button" onclick="InteropUI.toggleSystem('${html(item.id)}')">${item.status === "active" ? "停用" : "啟用"}</button></td>
                            </tr>`).join("") || `<tr><td colspan="6" class="empty">尚未註冊任何外部系統</td></tr>`}
                    </tbody>
                </table>
            </div>
        </div>`;
    }

    /** 卡片 3：匯入外部 Bundle。 */
    function importCard() {
        const active = list("externalSystems").filter((item) => item.status === "active");
        return `
        <div class="card" style="margin-top:16px">
            <h3>匯入外部 Bundle</h3>
            <p class="muted">這一步只做「收下並驗證」，不會直接寫進健康紀錄。要不要採納由使用者本人決定。</p>
            <div class="form-row-2">
                <div class="form-group">
                    <label for="interop-import-system">來源系統</label>
                    <select id="interop-import-system" required>
                        ${active.map((item) => `<option value="${html(item.id)}">${html(item.name)}（${html(SYSTEM_KINDS[item.kind] || item.kind)}）</option>`).join("")
                          || `<option value="">目前沒有啟用中的系統</option>`}
                    </select>
                </div>
                <div class="form-group">
                    <label for="interop-sample-select">載入示範資料</label>
                    <select id="interop-sample-select" onchange="InteropUI.loadSample(this.value)">
                        <option value="">選擇一份示範 Bundle…</option>
                        ${SAMPLE_BUNDLES.map((item) => `<option value="${html(item.file)}">${html(item.label)}</option>`).join("")}
                    </select>
                </div>
            </div>
            <div class="form-group">
                <label for="interop-bundle-input">FHIR Bundle JSON</label>
                <textarea id="interop-bundle-input" rows="8" placeholder="貼上外部系統輸出的 FHIR Bundle，或從右上角載入示範資料">${html(InteropUI._bundleDraft)}</textarea>
            </div>
            <button type="button" class="primary-button" onclick="InteropUI.importBundle()">驗證並匯入</button>
            <div id="interop-import-result" style="margin-top:16px">${InteropUI._importResult}</div>
        </div>`;
    }

    /**
     * 匯入結果的表格。
     *
     * 存成字串由模板渲染，而不是匯入完直接塞進 DOM —— 因為 4 秒一次的輪詢
     * 會觸發 renderAll()、整個 section 重畫，直接塞進去的內容幾秒後就會消失。
     */
    function importResultHtml(body) {
        return `
            <p><strong>匯入結果</strong>　收下 ${body.accepted} 筆、退回 ${body.rejected} 筆</p>
            <div class="health-record-table-wrapper">
                <table>
                    <thead><tr><th>資源型別</th><th>對象</th><th>驗證狀態</th><th>訊息</th></tr></thead>
                    <tbody>${body.items.map((item) => `
                        <tr>
                            <td>${html(item.resourceType)}</td>
                            <td>${html(accountName(item.patientId))}</td>
                            <td>${statusBadge(item.validation?.status)}</td>
                            <td>${html((item.validation?.messages || []).join("；") || "—")}</td>
                        </tr>`).join("")}
                    </tbody>
                </table>
            </div>`;
    }

    /** 卡片 4：互通稽核紀錄 + 對外端點測試台。 */
    function auditCard() {
        const logs = [...list("interopLogs")].sort((a, b) => String(b.recorded).localeCompare(String(a.recorded)));
        const users = list("accounts").filter((item) => item.role === "user");
        const systems = list("externalSystems");

        return `
        <div class="card" style="margin-top:16px">
            <h3>互通稽核紀錄</h3>
            <p class="muted">每一次跨系統存取都會留下紀錄 —— 包含被拒絕的那些。只記成功的不叫稽核。</p>
            <div class="health-record-table-wrapper">
                <table>
                    <thead><tr><th>時間</th><th>方向</th><th>動作</th><th>外部系統</th><th>對象</th><th>資源</th><th>依據 Consent</th><th>結果</th><th></th></tr></thead>
                    <tbody>
                        ${logs.slice(0, 40).map((log) => `
                            <tr>
                                <td>${html(log.recorded)}</td>
                                <td><span class="interop-direction ${log.direction === "inbound" ? "inbound" : "outbound"}">${log.direction === "inbound" ? "Inbound" : "Outbound"}</span></td>
                                <td>${html(log.action)}</td>
                                <td>${html(log.actorName || log.actorSystemId)}</td>
                                <td>${html(accountName(log.patientId))}</td>
                                <td>${html(log.resourceType)}</td>
                                <td>${html(log.consentId || "—")}</td>
                                <td>${log.outcome === "0" ? '<span class="fhir-status-badge valid">Success</span>' : `<span class="fhir-status-badge error">Denied</span>`}<br><small class="muted">${html(log.outcomeDesc || "")}</small></td>
                                <td><button class="mini-button" onclick="InteropUI.toggleAudit('${html(log.id)}')">AuditEvent</button></td>
                            </tr>
                            <tr id="audit-row-${html(log.id)}" hidden><td colspan="9"><pre class="code-block" id="audit-json-${html(log.id)}"></pre></td></tr>
                        `).join("") || `<tr><td colspan="9" class="empty">尚無互通紀錄</td></tr>`}
                    </tbody>
                </table>
            </div>

            <h3 style="margin-top:24px">對外端點測試台</h3>
            <p class="muted">直接呼叫平台對外的唯讀 FHIR 端點，驗證同意閘是真的在運作。</p>
            <div class="form-row-2">
                <div class="form-group">
                    <label for="interop-test-patient">對象</label>
                    <select id="interop-test-patient">
                        ${users.map((item) => `<option value="${html(item.id)}">${html(item.name)}</option>`).join("")}
                    </select>
                </div>
                <div class="form-group">
                    <label for="interop-test-actor">外部系統（actor）</label>
                    <select id="interop-test-actor">
                        ${systems.map((item) => `<option value="${html(item.id)}">${html(item.name)}</option>`).join("")}
                    </select>
                </div>
            </div>
            <div class="collab-actions">
                <button class="secondary-button" onclick="InteropUI.testEndpoint('metadata')">CapabilityStatement</button>
                <button class="secondary-button" onclick="InteropUI.testEndpoint('consent')">Consent</button>
                <button class="secondary-button" onclick="InteropUI.testEndpoint('observation')">Observation（依同意過濾）</button>
                <button class="danger-button" onclick="InteropUI.testEndpoint('denied')">模擬未授權存取</button>
            </div>
            <pre class="code-block" id="interop-test-output" style="margin-top:12px">${html(InteropUI._testOutput)}</pre>
        </div>`;
    }

    const accountName = (id) => list("accounts").find((item) => item.id === id)?.name || (id ? id : "—");

    function refreshSystemSelects() {
        // 表單重畫後，把使用者剛才選的來源系統維持住，避免每次輪詢都跳回第一項。
        const select = document.getElementById("interop-import-system");
        if (select && InteropUI._lastSystem) {
            if ([...select.options].some((option) => option.value === InteropUI._lastSystem)) {
                select.value = InteropUI._lastSystem;
            }
        }
    }

    // ══════════════════════════════════════════════════════════════
    //  使用者端
    // ══════════════════════════════════════════════════════════════

    function renderUserInterop() {
        const section = document.getElementById("interop-user-section");
        if (!section || getCurrentRole() !== "user") return;
        ensureCollections();

        const me = activeUserId();
        section.innerHTML = `
            <h2 class="section-title">互通資料</h2>
            ${inboxBlock(me)}
            ${prescriptionBlock(me)}
            ${issueBlock(me)}
        `;
    }

    /** 區塊 A：外部資料待採納。 */
    function inboxBlock(me) {
        const pending = list("interopInbox").filter((item) => item.patientId === me && item.status === "pending");
        return `
        <div class="card">
            <h3>外部資料待採納</h3>
            <p class="muted">外部系統送來的量測資料，要不要納入你的健康時間軸由你決定。採納後會標示來源，與自己填寫的資料區分開來。</p>
            <div class="record-list">
                ${pending.map((item) => {
                    const normalized = item.normalized;
                    return `
                    <div class="record-card">
                        <strong>${html(systemName(item.sourceSystemId))}：${html(normalized?.label || item.resourceType)}</strong>
                        <p>${html(normalized ? `${normalized.display}　（量測日期 ${normalized.date}）` : "此資源無法對應到平台的健康欄位，採納後僅保留原始資料。")}</p>
                        <p>${statusBadge(item.validation?.status)} <small class="muted">${html((item.validation?.messages || []).join("；"))}</small></p>
                        <div class="collab-actions">
                            <button class="mini-button" onclick="InteropUI.acceptInbox('${html(item.id)}')">採納</button>
                            <button class="mini-button danger-mini" onclick="InteropUI.rejectInbox('${html(item.id)}')">拒絕</button>
                        </div>
                        <small class="muted">收到時間：${html(item.receivedAt)}</small>
                    </div>`;
                }).join("") || `<div class="card empty">目前沒有待採納的外部資料。</div>`}
            </div>
        </div>`;
    }

    /** 區塊 B：外部處方與執行回報。 */
    function prescriptionBlock(me) {
        const requests = list("serviceRequests").filter((item) => item.patientId === me);
        const procedures = list("procedures").filter((item) => item.patientId === me);

        return `
        <div class="card" style="margin-top:16px">
            <h3>外部處方與執行回報</h3>
            <p class="muted">外部系統開立的處方。標記完成後，平台會產生 FHIR Procedure 並以 basedOn 指回原處方，形成可回報的閉環。</p>
            <div class="record-list">
                ${requests.map((item) => `
                    <div class="record-card">
                        <strong>${html(item.display)}</strong>
                        <p>${html(item.occurrenceText || "未指定頻率")}</p>
                        ${item.note ? `<p>${html(item.note)}</p>` : ""}
                        <p><small class="muted">來源：${html(systemName(item.sourceSystemId))}　開立時間：${html(item.authoredOn)}　狀態：${html(item.status === "completed" ? "已完成" : "執行中")}</small></p>
                        ${item.status === "completed" ? "" : `<div class="collab-actions"><button class="mini-button" onclick="InteropUI.completeRequest('${html(item.id)}')">標記完成</button></div>`}
                    </div>`).join("") || `<div class="card empty">目前沒有外部處方。</div>`}
            </div>

            ${procedures.length ? `
                <h4 style="margin-top:18px">已完成的執行紀錄</h4>
                <div class="record-list">
                    ${procedures.map((item) => `
                        <div class="record-card">
                            <strong>${html(item.display)}</strong>
                            <p>${html(item.outcome || "已完成")}</p>
                            <small class="muted">執行日期：${html(item.performedDateTime)}　basedOn：${html(item.basedOn)}</small>
                        </div>`).join("")}
                </div>
                <button type="button" class="secondary-button" style="margin-top:12px" onclick="InteropUI.exportReport()">產生回報 Bundle</button>
            ` : ""}
        </div>`;
    }

    /** 區塊 C：外部健康警示。 */
    function issueBlock(me) {
        const issues = list("detectedIssues").filter((item) => item.patientId === me);
        return `
        <div class="card" style="margin-top:16px">
            <h3>外部健康警示</h3>
            <div class="record-list">
                ${issues.map((item) => `
                    <div class="record-card interop-issue ${html(item.severity)}">
                        <strong>［${html(SEVERITY_TEXT[item.severity] || item.severity)}］${html(item.display)}</strong>
                        <p>${html(item.detail)}</p>
                        ${item.mitigation ? `<p><strong>建議處置：</strong>${html(item.mitigation)}</p>` : ""}
                        <small class="muted">來源：${html(systemName(item.sourceSystemId))}　時間：${html(item.identifiedDateTime)}</small>
                    </div>`).join("") || `<div class="card empty">目前沒有外部警示。</div>`}
            </div>
            <p class="muted" style="margin-top:12px">此警示由外部系統提供，非本平台判定。</p>
        </div>`;
    }

    // ══════════════════════════════════════════════════════════════
    //  教練端／營養師端
    // ══════════════════════════════════════════════════════════════

    /**
     * 學員／個案卡片內的外部資料區。
     *
     * 這裡是整個功能最需要小心的地方：外部來的資料一樣要過授權檢查。
     * 未被授權的欄位是「完全不出現」，不是顯示 "--" 或遮罩 ——
     * 顯示佔位符等於洩漏「這個人有這筆資料」。
     */
    function renderProfessionalInterop() {
        const panel = document.getElementById("interop-professional-panel");
        if (!panel) return;
        ensureCollections();

        const role = getCurrentRole();
        if (!["coach", "nutritionist"].includes(role)) { panel.innerHTML = ""; return; }

        const auths = getAuthorizationsByRole(role).filter(isAuthorizationValid);
        if (!auths.length) {
            panel.innerHTML = `<div class="card empty" style="margin-top:16px">尚未取得授權，無法顯示外部系統資料。</div>`;
            return;
        }

        // 以「人」為單位聚合，不是以「授權」為單位 ——
        // 同一位學員可能有多筆授權，逐筆渲染會讓同一個人出現好幾張卡片。
        // 可查看的範圍取這位專業人員對該學員所有有效授權的聯集。
        const byPatient = new Map();
        auths.forEach((auth) => {
            const patientId = authPatientId(auth);
            if (!patientId) return;
            const entry = byPatient.get(patientId) || { patientId, name: auth.patientName || patientId, auths: [] };
            entry.auths.push(auth);
            byPatient.set(patientId, entry);
        });

        const cards = [...byPatient.values()].map(({ patientId, name, auths: patientAuths }) => {
            const allows = (scope) => patientAuths.some((auth) => authAllows(auth, scope));

            const external = list("healthRecords")
                .filter((record) => record.accountId === patientId && record.source === "external")
                .sort((a, b) => String(b.date).localeCompare(String(a.date)))
                .slice(0, 5)
                .map((record) => {
                    // 只看外部系統真的送來的欄位。normalizeHealthRecord() 補出來的
                    // 預設值不是量測結果，不能拿給專業人員做判斷。
                    const provided = Array.isArray(record.sourceFields) ? record.sourceFields : Object.keys(FIELD_SCOPE);
                    const visible = provided
                        .filter((field) => FIELD_SCOPE[field] && record[field] != null && allows(FIELD_SCOPE[field]))
                        .map((field) => `${fieldLabel(field)} ${record[field]}`);
                    return visible.length ? { date: record.date, source: record.sourceSystemId, text: visible.join("、") } : null;
                })
                .filter(Boolean);

            const requests = list("serviceRequests").filter((item) => item.patientId === patientId);
            const done = requests.filter((item) => item.status === "completed").length;
            if (!external.length && !requests.length) return "";

            return `
            <article class="card auth-data-card">
                <h3>${html(name)}　外部系統資料</h3>
                <p class="muted">可查看範圍：${html(SCOPES.filter(allows).join("、") || "無")}</p>
                ${external.length ? `
                    <p><strong>已採納的外部量測</strong></p>
                    <div class="health-record-table-wrapper">
                        <table>
                            <thead><tr><th>日期</th><th>來源系統</th><th>可查看的數值</th></tr></thead>
                            <tbody>${external.map((item) => `<tr><td>${html(item.date)}</td><td>${html(systemName(item.source))}</td><td>${html(item.text)}</td></tr>`).join("")}</tbody>
                        </table>
                    </div>
                ` : `<p class="muted">沒有這位對象在你授權範圍內的外部量測資料。</p>`}
                ${requests.length ? `
                    <p style="margin-top:12px"><strong>外部處方</strong>　${done} / ${requests.length} 已完成（完成率 ${Math.round((done / requests.length) * 100)}%）</p>
                    <ul class="muted">${requests.map((item) => `<li>${html(item.display)}　·　${html(systemName(item.sourceSystemId))}　·　${html(item.status === "completed" ? "已完成" : "執行中")}</li>`).join("")}</ul>
                ` : ""}
            </article>`;
        }).filter(Boolean).join("");

        panel.innerHTML = cards
            ? `<div style="margin-top:16px">${cards}</div>`
            : `<div class="card empty" style="margin-top:16px">目前沒有外部系統資料。</div>`;
    }

    const FIELD_LABELS = {
        systolic: "收縮壓", diastolic: "舒張壓", weight: "體重", bmi: "BMI",
        heartRate: "心率", steps: "步數", exercise: "運動時間"
    };
    const fieldLabel = (field) => FIELD_LABELS[field] || field;

    // ══════════════════════════════════════════════════════════════
    //  UI 動作
    // ══════════════════════════════════════════════════════════════

    const InteropUI = {
        _lastSystem: "",
        // 這三個狀態必須存在物件上、由模板渲染。若匯入完直接塞進 DOM，
        // 4 秒一次的輪詢會觸發 renderAll() 把整個 section 重畫，內容就消失了。
        _importResult: "",
        _testOutput: "按上方任一按鈕執行測試。",
        _bundleDraft: "",

        registerSystem(event) {
            event.preventDefault();
            const value = (id) => document.getElementById(id)?.value.trim() || "";
            const scopes = [...document.querySelectorAll('[name="interop-scope"]:checked')].map((el) => el.value);
            if (!scopes.length) { toast("請至少勾選一項允許讀取的資料範圍"); return false; }

            ensureCollections();
            state.externalSystems.push({
                id: newId("EXT"),
                name: value("interop-system-name"),
                kind: value("interop-system-kind"),
                organizationName: value("interop-system-org"),
                baseUrl: value("interop-system-url"),
                status: "active",
                allowedScopes: scopes,
                registeredAt: stamp()
            });
            saveState();
            event.target.reset();
            toast("外部系統已註冊");
            renderAdminInterop();
            return false;
        },

        toggleSystem(id) {
            const system = systemById(id);
            if (!system) return;
            system.status = system.status === "active" ? "revoked" : "active";
            saveState();
            toast(`已${system.status === "active" ? "啟用" : "停用"}${system.name}`);
            renderAdminInterop();
        },

        async loadSample(file) {
            if (!file) return;
            const sample = SAMPLE_BUNDLES.find((item) => item.file === file);
            try {
                const response = await fetch(`assets/interop/${file}`);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const bundle = await response.json();
                this._bundleDraft = JSON.stringify(bundle, null, 2);
                const input = document.getElementById("interop-bundle-input");
                if (input) input.value = this._bundleDraft;

                // 順手把來源系統切到對應類型，少一個手動步驟就少一個 Demo 出錯的機會。
                const match = list("externalSystems").find((item) => item.kind === sample?.systemKind && item.status === "active");
                const select = document.getElementById("interop-import-system");
                if (match && select && [...select.options].some((option) => option.value === match.id)) {
                    select.value = match.id;
                    this._lastSystem = match.id;
                }
                toast("示範資料已載入");
            } catch (error) {
                toast(`載入示範資料失敗：${error.message}`);
            }
        },

        async importBundle() {
            const systemId = document.getElementById("interop-import-system")?.value || "";
            const raw = document.getElementById("interop-bundle-input")?.value.trim() || "";
            if (!systemId) { toast("請選擇來源系統"); return; }
            if (!raw) { toast("請貼上 Bundle JSON 或載入示範資料"); return; }

            this._lastSystem = systemId;
            this._bundleDraft = raw;

            let bundle;
            try {
                bundle = JSON.parse(raw);
            } catch (error) {
                this._importResult = `<div class="card empty">JSON 格式錯誤：${html(error.message)}</div>`;
                renderAdminInterop();
                return;
            }

            const result = await api("/api/interop/import", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ systemId, bundle })
            });

            if (!result.ok) {
                this._importResult = `<div class="card empty">匯入失敗：${html(result.body.error || result.status)}</div>`;
                renderAdminInterop();
                return;
            }

            this._importResult = importResultHtml(result.body);
            toast(`匯入完成：${result.body.accepted} 筆待採納`);
            // 伺服器已經寫進資料庫，拉一次讓畫面立刻同步，不用等 4 秒輪詢。
            if (window.HealthDB) await window.HealthDB.sync(null);
            renderAdminInterop();
        },

        toggleAudit(logId) {
            const row = document.getElementById(`audit-row-${logId}`);
            const pre = document.getElementById(`audit-json-${logId}`);
            if (!row || !pre) return;
            if (row.hidden) {
                const log = list("interopLogs").find((item) => item.id === logId);
                pre.textContent = JSON.stringify(toAuditEvent(log), null, 2);
            }
            row.hidden = !row.hidden;
        },

        async testEndpoint(kind) {
            const output = document.getElementById("interop-test-output");
            const patient = document.getElementById("interop-test-patient")?.value || "";
            const actor = document.getElementById("interop-test-actor")?.value || "";
            if (!output) return;

            const paths = {
                metadata: "/api/fhir/metadata",
                consent: `/api/fhir/Consent?patient=${encodeURIComponent(patient)}`,
                observation: `/api/fhir/Observation?patient=${encodeURIComponent(patient)}&actor=${encodeURIComponent(actor)}`,
                // 刻意用一個沒註冊的 actor：這是最有說服力的一個示範動作，
                // 它證明同意閘是真的在擋，不是簡報上的一句話。
                denied: `/api/fhir/Observation?patient=${encodeURIComponent(patient)}&actor=EXT-NOT-REGISTERED`
            };

            output.textContent = "請求中…";
            const result = await api(paths[kind], { headers: { Accept: "application/fhir+json" } });
            output.textContent = `GET ${paths[kind]}\nHTTP ${result.status}\n\n${JSON.stringify(result.body, null, 2)}`;

            this._testOutput = output.textContent;

            if (kind === "denied") {
                toast(`已擋下未授權存取（HTTP ${result.status}），稽核紀錄已寫入`);
                if (window.HealthDB) await window.HealthDB.sync(null);
                renderAdminInterop();
            }
        },

        acceptInbox(id) {
            const item = list("interopInbox").find((entry) => entry.id === id);
            if (!item) return;
            const me = activeUserId();
            if (item.patientId !== me) { toast("只能採納屬於自己的資料"); return; }

            if (item.normalized) {
                mergeExternalRecord(item);
            }
            item.status = "accepted";
            item.acceptedAt = stamp();

            addBlockchainLog(accountName(me), `採納 ${systemName(item.sourceSystemId)} 的外部資料`, item.id);
            addNotification("外部資料已採納",
                `${systemName(item.sourceSystemId)} 的${item.normalized?.label || item.resourceType}已納入你的健康紀錄。`,
                "interop", "info", "interop-user-section", item.id);
            saveState();
            toast("已採納並併入健康紀錄");
            if (typeof renderAll === "function") renderAll();
        },

        rejectInbox(id) {
            const item = list("interopInbox").find((entry) => entry.id === id);
            if (!item || item.patientId !== activeUserId()) return;
            item.status = "rejected";
            item.rejectedAt = stamp();
            saveState();
            toast("已拒絕這筆外部資料");
            renderUserInterop();
        },

        completeRequest(id) {
            const request = list("serviceRequests").find((item) => item.id === id);
            if (!request || request.patientId !== activeUserId()) return;

            ensureCollections();
            state.procedures.push({
                id: newId("PROC"),
                // basedOn 指回原處方 —— 這一行就是「閉環」在 FHIR 裡的具體證據。
                basedOn: request.id,
                patientId: request.patientId,
                code: request.code || "",
                display: request.display,
                performedDateTime: stamp().slice(0, 10),
                outcome: "已依處方完成",
                note: "",
                reportedAt: stamp()
            });
            request.status = "completed";

            addBlockchainLog(accountName(request.patientId), `完成 ${systemName(request.sourceSystemId)} 的處方`, request.id);
            addNotification("處方已標記完成",
                `${request.display} 已完成，可產生回報 Bundle 送回開立系統。`,
                "interop", "info", "interop-user-section", request.id);
            saveState();
            toast("已標記完成，並產生 Procedure 回報紀錄");
            if (typeof renderAll === "function") renderAll();
        },

        async exportReport() {
            const patientId = activeUserId();
            const result = await api("/api/interop/export", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ patientId, procedureIds: [] })
            });
            if (!result.ok) { toast(result.body.error || "產生回報 Bundle 失敗"); return; }

            const blob = new Blob([JSON.stringify(result.body, null, 2)], { type: "application/fhir+json" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `interop-report-${patientId}.json`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
            toast("回報 Bundle 已下載");
        }
    };

    /**
     * 把採納的外部量測併入健康時間軸。
     *
     * 同一天已有紀錄就補欄位進去，沒有就新增一筆 —— 外部資料不該把
     * 使用者自己填的那天整筆覆蓋掉。
     */
    function mergeExternalRecord(item) {
        const { date, fields } = item.normalized;
        const me = item.patientId;
        if (!Array.isArray(state.healthRecords)) state.healthRecords = [];

        let record = state.healthRecords.find((entry) => entry.accountId === me && entry.date === date);
        if (!record) {
            record = { id: newId("HR-EXT"), accountId: me, date, createdAt: stamp() };
            state.healthRecords.push(record);
        }
        Object.assign(record, fields);
        // 標記來源，讓健康紀錄列表能與自填資料區分。
        record.source = "external";
        record.sourceSystemId = item.sourceSystemId;
        record.sourceInboxId = item.id;
        // 記下外部系統實際提供了哪些欄位。
        //
        // 這一步不能省：shared.js 的 normalizeHealthRecord() 會把缺值補成預設
        // （weight 補 0、sleep 補 7、water 補 2000），只要這筆紀錄被渲染過一次，
        // 就再也分不出「外部量到 0」與「外部根本沒量」。專業端若拿補出來的 0
        // 當成量測值顯示，等於憑空捏造臨床數據。
        record.sourceFields = [...new Set([...(record.sourceFields || []), ...Object.keys(fields)])];

        // state.history 是 state.healthRecords 的別名。替換或新增後必須同步，
        // 否則 ensureHealthStore() 會把舊陣列合併回來，剛採納的資料會消失。
        state.history = state.healthRecords;
    }

    /** 與 server/interop.js 的 toAuditEvent() 對應，供展開檢視用。 */
    function toAuditEvent(log) {
        if (!log) return {};
        const subtype = log.action === "C" ? "create" : log.action === "U" ? "update" : log.action === "D" ? "delete" : "read";
        return {
            resourceType: "AuditEvent",
            id: log.id,
            type: { system: "http://terminology.hl7.org/CodeSystem/audit-event-type", code: "rest", display: "RESTful Operation" },
            subtype: [{ system: "http://hl7.org/fhir/restful-interaction", code: subtype, display: subtype }],
            action: log.action || "R",
            recorded: log.recorded,
            outcome: log.outcome || "0",
            outcomeDesc: log.outcomeDesc || undefined,
            agent: [{
                who: { identifier: { system: "urn:ai-health-platform:external-system", value: log.actorSystemId }, display: log.actorName },
                requestor: true
            }],
            source: { observer: { display: "AI Health Platform Interoperability Gateway" } },
            entity: [
                log.patientId ? { what: { reference: `Patient/${log.patientId}` } } : null,
                log.consentId ? { what: { reference: `Consent/${log.consentId}` }, description: "Consent relied upon for this access" } : null
            ].filter(Boolean)
        };
    }

    // ══════════════════════════════════════════════════════════════
    //  掛載
    // ══════════════════════════════════════════════════════════════

    function renderInterop() {
        if (typeof state !== "object" || !state) return;
        try {
            renderAdminInterop();
            renderUserInterop();
            renderProfessionalInterop();
        } catch (error) {
            console.error("[interop] 渲染失敗", error);
        }
    }

    window.InteropUI = InteropUI;
    window.renderInterop = renderInterop;

    // 沿用專案既有的裝飾器模式：包在 renderAll 之後，不動前面任何一層。
    const previousRenderAll = window.renderAll;
    if (typeof previousRenderAll === "function") {
        window.renderAll = function interopRenderAll() {
            previousRenderAll();
            renderInterop();
        };
        if (typeof renderAll !== "undefined") renderAll = window.renderAll;
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", renderInterop);
    } else {
        renderInterop();
    }
})();
