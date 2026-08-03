(function () {
    "use strict";

    const TYPES = {
        temperature: { label: "體溫", unit: "°C", min: 30, max: 45, step: 0.1, loinc: "8310-5", display: "Body temperature", field: "temperature", category: "vital-signs" },
        heartRate: { label: "心率", unit: "bpm", min: 30, max: 250, step: 1, loinc: "8867-4", display: "Heart rate", field: "heartRate", category: "vital-signs" },
        bloodPressure: { label: "血壓", unit: "mmHg", min: 70, max: 260, step: 1, loinc: "85354-9", display: "Blood pressure panel", field: "systolic", category: "vital-signs", diastolic: { min: 40, max: 160 } },
        oxygenSaturation: { label: "血氧", unit: "%", min: 50, max: 100, step: 1, loinc: "59408-5", display: "Oxygen saturation in Arterial blood by Pulse oximetry", field: "oxygenSaturation", category: "vital-signs" },
        bloodGlucose: { label: "血糖", unit: "mg/dL", min: 20, max: 600, step: 1, loinc: "2339-0", display: "Glucose in Blood", field: "bloodGlucose", category: "laboratory" },
        weight: { label: "體重", unit: "kg", min: 2, max: 350, step: 0.1, loinc: "29463-7", display: "Body weight", field: "weight", category: "vital-signs" },
        steps: { label: "步數", unit: "steps", min: 0, max: 200000, step: 1, loinc: "41950-7", display: "Number of steps in 24 hour Measured", field: "steps", category: "activity" },
        sleep: { label: "睡眠", unit: "hours", min: 0, max: 24, step: 0.1, loinc: "93832-4", display: "Sleep duration", field: "sleep", category: "activity" },
        water: { label: "飲水量", unit: "ml", min: 0, max: 15000, step: 10, loinc: "8999-5", display: "Fluid intake oral", field: "water", category: "survey" },
        exercise: { label: "運動時間", unit: "minutes", min: 0, max: 1440, step: 1, loinc: "55423-8", display: "Physical activity duration", field: "exercise", category: "activity" }
    };

    const $ = (id) => document.getElementById(id);
    const text = (value) => String(value ?? "");
    const esc = (value) => typeof escapeHTML === "function" ? escapeHTML(text(value)) : text(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
    const currentUser = () => typeof currentAccount === "function" ? currentAccount() : null;
    const isOwner = (record) => currentUser()?.role === "user" && record.userId === currentUser()?.id;

    function ensureStore() {
        if (!Array.isArray(state.healthMeasurements)) state.healthMeasurements = [];
        state.healthMeasurements = state.healthMeasurements.map((record) => {
            if (record.fhir?.resourceType === "Observation") return record;
            const normalized = { ...record, userId: record.userId || record.accountId, measuredAt: record.measuredAt || record.date, createdAt: record.createdAt || record.measuredAt || nowText(), updatedAt: record.updatedAt || record.createdAt || nowText() };
            normalized.fhir = toFHIRObservation(normalized);
            normalized.fhirValidation = validateFHIRObservation(normalized.fhir);
            return normalized;
        });
    }

    function nextId(prefix) {
        const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
        const random = Math.random().toString(36).slice(2, 6).toUpperCase();
        return `${prefix}-${stamp}-${random}`;
    }

    function toISO(localValue) {
        const date = new Date(localValue);
        return Number.isNaN(date.getTime()) ? "" : date.toISOString();
    }

    function localInputValue(isoValue) {
        const date = isoValue ? new Date(isoValue) : new Date();
        const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
        return local.toISOString().slice(0, 16);
    }

    function toFHIRObservation(record) {
        const config = TYPES[record.type];
        const observationId = record.fhir?.id || `obs-${record.id.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
        const observation = {
            resourceType: "Observation",
            id: observationId,
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: config.category, display: config.category === "vital-signs" ? "Vital Signs" : config.category }] }],
            code: { coding: [{ system: "http://loinc.org", code: config.loinc, display: config.display }], text: config.label },
            subject: { reference: `Patient/${record.userId}` },
            effectiveDateTime: record.measuredAt,
            issued: new Date().toISOString(),
            note: record.note ? [{ text: record.note }] : []
        };
        if (record.type === "bloodPressure") {
            observation.component = [
                { code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] }, valueQuantity: { value: Number(record.value), unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" } },
                { code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] }, valueQuantity: { value: Number(record.diastolic), unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" } }
            ];
        } else {
            const ucum = { "°C": "Cel", bpm: "/min", "%": "%", "mg/dL": "mg/dL", kg: "kg", steps: "{steps}", hours: "h", ml: "mL", minutes: "min" }[config.unit];
            observation.valueQuantity = { value: Number(record.value), unit: config.unit, system: "http://unitsofmeasure.org", code: ucum };
        }
        return observation;
    }

    function validateFHIRObservation(resource) {
        const errors = [];
        ["resourceType", "id", "status", "category", "code", "subject", "effectiveDateTime", "issued"].forEach((key) => {
            if (!resource?.[key]) errors.push(`缺少 ${key}`);
        });
        if (resource?.resourceType !== "Observation") errors.push("resourceType 必須為 Observation");
        if (!resource?.subject?.reference?.startsWith("Patient/")) errors.push("Patient Reference 格式錯誤");
        if (!resource?.valueQuantity && !Array.isArray(resource?.component)) errors.push("缺少量測值");
        return { valid: errors.length === 0, status: errors.length ? "驗證失敗" : "通過", errors, checkedAt: new Date().toISOString() };
    }

    function validateForm(input) {
        const errors = {};
        const config = TYPES[input.type];
        if (!config) errors.type = "請選擇量測類型";
        if (!Number.isFinite(input.value)) errors.value = "請輸入有效數值";
        else if (config && (input.value < config.min || input.value > config.max)) errors.value = `合理範圍為 ${config.min}～${config.max} ${config.unit}`;
        if (input.type === "bloodPressure") {
            if (!Number.isFinite(input.diastolic)) errors.diastolic = "請輸入舒張壓";
            else if (input.diastolic < config.diastolic.min || input.diastolic > config.diastolic.max) errors.diastolic = `合理範圍為 ${config.diastolic.min}～${config.diastolic.max} mmHg`;
            else if (Number.isFinite(input.value) && input.diastolic >= input.value) errors.diastolic = "舒張壓必須小於收縮壓";
        }
        if (!input.measuredAt || !toISO(input.measuredAt)) errors.datetime = "請輸入有效的量測日期與時間";
        else if (new Date(input.measuredAt).getTime() > Date.now() + 5 * 60000) errors.datetime = "量測時間不可晚於現在";
        if (!input.source) errors.source = "請選擇資料來源";
        if (input.note.length > 300) errors.note = "備註不可超過 300 字";
        return errors;
    }

    function showErrors(errors) {
        document.querySelectorAll("[data-error-for]").forEach((element) => { element.textContent = ""; });
        document.querySelectorAll("#measurement-form .field-invalid").forEach((element) => element.classList.remove("field-invalid"));
        const map = { type: "measurement-type", value: "measurement-value", diastolic: "measurement-diastolic", datetime: "measurement-datetime", source: "measurement-source", note: "measurement-note" };
        Object.entries(errors).forEach(([key, message]) => {
            const id = map[key];
            $(id)?.classList.add("field-invalid");
            const hint = document.querySelector(`[data-error-for="${id}"]`);
            if (hint) hint.textContent = message;
        });
    }

    function notify(message, success = true) {
        try { showToast(message); } catch (_) { /* fallback below */ }
        if (!success) console.warn(message);
    }

    function addMutationNotification(action, record) {
        state.notifications = Array.isArray(state.notifications) ? state.notifications : [];
        state.notifications.unshift({
            id: nextId("NT"),
            accountId: record.userId,
            title: `健康紀錄${action}`,
            message: `${TYPES[record.type].label} ${formatValue(record)}，FHIR ${record.fhirValidation.status}。`,
            createdAt: nowText(),
            isRead: false,
            type: "health",
            level: record.fhirValidation.valid ? "success" : "warning"
        });
    }

    function findDailyRecord(date, userId) {
        return state.healthRecords.find((item) => item.accountId === userId && item.date === date);
    }

    function syncLegacyDate(date, userId) {
        const measurements = state.healthMeasurements.filter((item) => item.userId === userId && item.measuredAt.slice(0, 10) === date).sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));
        let daily = findDailyRecord(date, userId);
        if (!daily && !measurements.length) return;
        if (!daily) {
            daily = { id: nextId("HR"), accountId: userId, date, height: getUserHeight(), _measurementGenerated: true, _measurementBase: {} };
            state.healthRecords.push(daily);
        }
        if (!daily._measurementBase) {
            daily._measurementBase = {};
            Object.values(TYPES).forEach((config) => {
                if (Object.prototype.hasOwnProperty.call(daily, config.field)) daily._measurementBase[config.field] = daily[config.field];
            });
            if (Object.prototype.hasOwnProperty.call(daily, "diastolic")) daily._measurementBase.diastolic = daily.diastolic;
        }
        Object.values(TYPES).forEach((config) => {
            if (Object.prototype.hasOwnProperty.call(daily._measurementBase, config.field)) daily[config.field] = daily._measurementBase[config.field];
            else delete daily[config.field];
        });
        if (Object.prototype.hasOwnProperty.call(daily._measurementBase, "diastolic")) daily.diastolic = daily._measurementBase.diastolic;
        else delete daily.diastolic;
        measurements.forEach((measurement) => {
            const config = TYPES[measurement.type];
            daily[config.field] = Number(measurement.value);
            if (measurement.type === "bloodPressure") daily.diastolic = Number(measurement.diastolic);
        });
        if (daily.weight) daily.bmi = calculateBMI(daily.weight, daily.height || getUserHeight());
        else delete daily.bmi;
        if (!measurements.length && daily._measurementGenerated && Object.keys(daily._measurementBase).length === 0) {
            state.healthRecords = state.healthRecords.filter((item) => item !== daily);
        }
    }

    function syncAfterMutation(record, previousDate) {
        const date = record.measuredAt.slice(0, 10);
        if (previousDate && previousDate !== date) syncLegacyDate(previousDate, record.userId);
        syncLegacyDate(date, record.userId);
        saveState();
        if (typeof renderAll === "function") renderAll();
        render();
    }

    function recordsForUser(userId = currentUser()?.id) {
        ensureStore();
        return state.healthMeasurements.filter((item) => item.userId === userId).sort((a, b) => b.measuredAt.localeCompare(a.measuredAt));
    }

    function authorizedRecordsForRole(role = state.role) {
        if (role === "admin") return [...state.healthMeasurements];
        if (!["coach", "nutritionist"].includes(role)) return recordsForUser();
        const userIds = new Set((state.authorizations || []).filter((auth) => (auth.targetRole === role) && (!auth.status || auth.status === "有效") && (typeof isAuthorizationValid !== "function" || isAuthorizationValid(auth))).map((auth) => auth.patientId || auth.userId));
        return state.healthMeasurements.filter((item) => userIds.has(item.userId));
    }

    function formInput() {
        return {
            type: $("measurement-type").value,
            value: Number($("measurement-value").value),
            diastolic: Number($("measurement-diastolic").value),
            measuredAt: $("measurement-datetime").value,
            source: $("measurement-source").value.trim(),
            note: $("measurement-note").value.trim()
        };
    }

    function submit(event) {
        event.preventDefault();
        if (state.role !== "user" || !currentUser()) { notify("只有已登入的一般使用者可以修改健康紀錄", false); return; }
        const input = formInput();
        const errors = validateForm(input);
        showErrors(errors);
        if (Object.keys(errors).length) { notify("儲存失敗，請修正表單欄位", false); return; }
        try {
            ensureStore();
            const editId = $("measurement-record-id").value;
            const existing = state.healthMeasurements.find((item) => item.id === editId);
            if (editId && (!existing || !isOwner(existing))) throw new Error("沒有權限修改此紀錄");
            const now = new Date().toISOString();
            const previousDate = existing?.measuredAt?.slice(0, 10);
            const record = existing || { id: nextId("HM"), userId: currentUser().id, createdAt: now };
            Object.assign(record, input, { measuredAt: toISO(input.measuredAt), unit: TYPES[input.type].unit, updatedAt: now });
            if (input.type !== "bloodPressure") delete record.diastolic;
            record.fhir = toFHIRObservation(record);
            record.fhirValidation = validateFHIRObservation(record.fhir);
            if (!existing) state.healthMeasurements.push(record);
            addMutationNotification(existing ? "已更新" : "已新增", record);
            syncAfterMutation(record, previousDate);
            resetForm();
            notify(existing ? "健康紀錄更新成功" : "健康紀錄儲存成功");
        } catch (error) {
            notify(`儲存失敗：${error.message}`, false);
        }
    }

    function edit(id) {
        const record = state.healthMeasurements.find((item) => item.id === id);
        if (!record || !isOwner(record)) { notify("沒有權限修改此紀錄", false); return; }
        $("measurement-record-id").value = record.id;
        $("measurement-type").value = record.type;
        changeType();
        $("measurement-value").value = record.value;
        $("measurement-diastolic").value = record.diastolic ?? "";
        $("measurement-datetime").value = localInputValue(record.measuredAt);
        $("measurement-source").value = record.source;
        $("measurement-note").value = record.note || "";
        $("measurement-form-title").textContent = "編輯健康紀錄";
        $("measurement-submit").textContent = "更新紀錄";
        $("measurement-cancel-edit").classList.remove("hidden");
        $("measurement-form").scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function remove(id) {
        const record = state.healthMeasurements.find((item) => item.id === id);
        if (!record || !isOwner(record)) { notify("沒有權限刪除此紀錄", false); return; }
        if (!window.confirm(`確定要刪除「${TYPES[record.type].label} ${formatValue(record)}」？此動作無法復原。`)) return;
        state.healthMeasurements = state.healthMeasurements.filter((item) => item.id !== id);
        addMutationNotification("已刪除", record);
        syncLegacyDate(record.measuredAt.slice(0, 10), record.userId);
        saveState();
        if (typeof renderAll === "function") renderAll();
        render();
        if ($("measurement-record-id").value === id) resetForm();
        closeDetail();
        notify("健康紀錄已刪除");
    }

    function formatValue(record) {
        return record.type === "bloodPressure" ? `${record.value}/${record.diastolic} mmHg` : `${record.value} ${record.unit}`;
    }

    function filteredRecords() {
        const keyword = $("measurement-search")?.value.trim().toLowerCase() || "";
        const type = $("measurement-filter-type")?.value || "";
        const from = $("measurement-date-from")?.value || "";
        const to = $("measurement-date-to")?.value || "";
        return recordsForUser().filter((record) => {
            const haystack = [record.id, TYPES[record.type]?.label, record.source, record.note, record.fhir?.id].join(" ").toLowerCase();
            const date = record.measuredAt.slice(0, 10);
            return (!keyword || haystack.includes(keyword)) && (!type || record.type === type) && (!from || date >= from) && (!to || date <= to);
        });
    }

    function actionButtons(record) {
        return `<div class="measurement-actions"><button type="button" class="table-action" onclick="HealthRecordManager.detail('${esc(record.id)}')">查看</button><button type="button" class="table-action" onclick="HealthRecordManager.edit('${esc(record.id)}')">編輯</button><button type="button" class="table-action danger" onclick="HealthRecordManager.remove('${esc(record.id)}')">刪除</button></div>`;
    }

    function render() {
        if (!$("measurement-table-body")) return;
        ensureStore();
        const records = filteredRecords();
        $("measurement-result-count").textContent = `共 ${records.length} 筆，依時間新到舊排序`;
        $("measurement-empty").classList.toggle("hidden", records.length > 0);
        $("measurement-table-body").innerHTML = records.map((record) => `<tr><td>${esc(formatDate(record.measuredAt))}</td><td><span class="measurement-type-badge">${esc(TYPES[record.type].label)}</span></td><td><strong>${esc(formatValue(record))}</strong></td><td>${esc(record.source)}</td><td><span class="fhir-status ${record.fhirValidation?.valid ? "valid" : "invalid"}">${record.fhirValidation?.valid ? "✓ 通過" : "⚠ 失敗"}</span></td><td>${actionButtons(record)}</td></tr>`).join("");
        $("measurement-card-list").innerHTML = records.map((record) => `<article class="measurement-card"><div class="measurement-card-head"><span class="measurement-type-badge">${esc(TYPES[record.type].label)}</span><span class="fhir-status ${record.fhirValidation?.valid ? "valid" : "invalid"}">${record.fhirValidation?.status || "未驗證"}</span></div><strong class="measurement-card-value">${esc(formatValue(record))}</strong><time>${esc(formatDate(record.measuredAt))}</time><span>${esc(record.source)}</span>${actionButtons(record)}</article>`).join("");
    }

    function formatDate(value) {
        return new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
    }

    function detail(id) {
        const record = state.healthMeasurements.find((item) => item.id === id);
        if (!record || !isOwner(record)) { notify("找不到紀錄或沒有查看權限", false); return; }
        const fields = [
            ["紀錄 ID", record.id], ["使用者 ID", record.userId], ["量測類型", TYPES[record.type].label], ["數值", formatValue(record)],
            ["量測日期與時間", formatDate(record.measuredAt)], ["資料來源", record.source], ["備註", record.note || "—"],
            ["建立時間", formatDate(record.createdAt)], ["修改時間", formatDate(record.updatedAt)],
            ["FHIR Resource ID", record.fhir.id], ["Patient Reference", record.fhir.subject.reference], ["FHIR 驗證狀態", record.fhirValidation.status]
        ];
        $("measurement-detail-body").innerHTML = `<div class="measurement-detail-grid">${fields.map(([label, value]) => `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join("")}</div><div class="measurement-detail-actions"><button type="button" class="primary-button" onclick="HealthRecordManager.showJson('${esc(record.id)}')">查看完整 JSON</button><button type="button" class="secondary-button" onclick="HealthRecordManager.edit('${esc(record.id)}');HealthRecordManager.closeDetail()">編輯紀錄</button></div>`;
        openModal("measurement-detail-modal");
    }

    function showJson(id) {
        const record = state.healthMeasurements.find((item) => item.id === id);
        if (!record || !isOwner(record)) return;
        $("measurement-json-output").textContent = JSON.stringify(record.fhir, null, 2);
        closeDetail();
        openModal("measurement-json-modal");
    }

    function openModal(id) {
        const modal = $(id);
        if (!modal) return;
        modal.hidden = false;
        requestAnimationFrame(() => modal.classList.add("show"));
        document.body.classList.add("modal-open");
    }

    function closeModal(id) {
        const modal = $(id);
        if (!modal) return;
        modal.classList.remove("show");
        modal.hidden = true;
        if (!$("measurement-detail-modal")?.classList.contains("show") && !$("measurement-json-modal")?.classList.contains("show")) document.body.classList.remove("modal-open");
    }

    function changeType() {
        const config = TYPES[$("measurement-type")?.value] || TYPES.temperature;
        $("measurement-value-label").textContent = `${config.label}${$("measurement-type").value === "bloodPressure" ? "（收縮壓）" : ""} *`;
        $("measurement-unit").textContent = config.unit;
        Object.assign($("measurement-value"), { min: config.min, max: config.max, step: config.step });
        const isBloodPressure = $("measurement-type").value === "bloodPressure";
        $("measurement-diastolic-group").classList.toggle("hidden", !isBloodPressure);
        $("measurement-diastolic").required = isBloodPressure;
        showErrors({});
    }

    function resetForm() {
        $("measurement-form")?.reset();
        $("measurement-record-id").value = "";
        $("measurement-datetime").value = localInputValue();
        $("measurement-form-title").textContent = "新增健康紀錄";
        $("measurement-submit").textContent = "儲存紀錄";
        $("measurement-cancel-edit").classList.add("hidden");
        showErrors({});
        changeType();
    }

    function clearFilters() {
        ["measurement-search", "measurement-filter-type", "measurement-date-from", "measurement-date-to"].forEach((id) => { if ($(id)) $(id).value = ""; });
        render();
    }

    function init() {
        if (!$("health-record-manager-root")) return;
        if (state.role !== "user" || !currentUser()) { window.location.href = "index.html"; return; }
        ensureStore();
        const options = Object.entries(TYPES).map(([key, config]) => `<option value="${key}">${config.label}（${config.unit}）</option>`).join("");
        $("measurement-type").innerHTML = options;
        $("measurement-filter-type").innerHTML = `<option value="">全部類型</option>${options}`;
        resetForm();
        render();
        document.querySelectorAll(".measurement-modal").forEach((modal) => modal.addEventListener("click", (event) => { if (event.target === modal) closeModal(modal.id); }));
        document.addEventListener("keydown", (event) => { if (event.key === "Escape") { closeModal("measurement-detail-modal"); closeModal("measurement-json-modal"); } });
    }

    const originalGenerateFHIRBundle = window.generateFHIRBundle;
    if (typeof originalGenerateFHIRBundle === "function") {
        window.generateFHIRBundle = function (accountId) {
            const bundle = originalGenerateFHIRBundle(accountId);
            ensureStore();
            const observations = state.healthMeasurements.filter((item) => item.userId === accountId).map((item) => ({ fullUrl: `urn:uuid:${item.fhir.id}`, resource: item.fhir }));
            bundle.entry = [...(bundle.entry || []).filter((entry) => !observations.some((item) => item.resource.id === entry.resource?.id)), ...observations];
            bundle.total = bundle.entry.length;
            bundle.timestamp = new Date().toISOString();
            return bundle;
        };
    }

    window.HealthRecordService = { ensureStore, recordsForUser, authorizedRecordsForRole, toFHIRObservation, validateFHIRObservation };
    window.HealthRecordManager = { init, submit, edit, remove, detail, showJson, closeDetail: () => closeModal("measurement-detail-modal"), closeJson: () => closeModal("measurement-json-modal"), changeType, cancelEdit: resetForm, clearFilters, render };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
})();
