(function () {
    "use strict";

    const STORAGE_KEY = "ai_health_platform_login_state_v2";
    const RESOURCE_TYPES = ["Patient", "Device", "Observation", "Questionnaire", "QuestionnaireResponse", "Practitioner", "Organization", "Bundle",
        // 跨系統互通帶進來的資源型別，讓互通產生的資料也能在瀏覽器裡被檢視。
        "Consent", "Provenance", "AuditEvent", "ServiceRequest", "Procedure", "DetectedIssue", "CapabilityStatement", "OperationOutcome"];
    const STATUS_LABELS = { valid: "Valid", warning: "Warning", error: "Error", unvalidated: "尚未驗證" };
    const METRICS = [
        { fields: ["height"], code: "8302-2", display: "身高", unit: "cm" },
        { fields: ["weight"], code: "29463-7", display: "體重", unit: "kg" },
        { fields: ["bmi"], code: "39156-5", display: "BMI", unit: "kg/m2" },
        { fields: ["heartRate", "hr", "restingHeartRate"], code: "8867-4", display: "心率", unit: "beats/min" },
        { fields: ["steps"], code: "41950-7", display: "步數", unit: "steps" },
        { fields: ["sleep", "sleepDuration"], code: "93832-4", display: "睡眠", unit: "h" },
        { fields: ["calories", "caloriesBurned"], code: "41981-2", display: "消耗熱量", unit: "kcal" },
        { fields: ["exercise", "exerciseDuration"], code: "55411-3", display: "運動時間", unit: "min" },
        { fields: ["temperature", "bodyTemperature"], code: "8310-5", display: "體溫", unit: "Cel" },
        { fields: ["water", "waterIntake"], code: "8999-5", display: "飲水量", unit: "mL" },
        { fields: ["oxygenSaturation", "spo2", "bloodOxygen"], code: "59408-5", display: "血氧", unit: "%" }
    ];
    const elements = {
        message: document.getElementById("fhir-explorer-message"), stats: document.getElementById("fhir-explorer-stats"),
        typeSummary: document.getElementById("fhir-explorer-type-summary"), search: document.getElementById("fhir-explorer-search"),
        typeFilter: document.getElementById("fhir-explorer-type-filter"), statusFilter: document.getElementById("fhir-explorer-status-filter"),
        patientFilter: document.getElementById("fhir-explorer-patient-filter"), deviceFilter: document.getElementById("fhir-explorer-device-filter"),
        reset: document.getElementById("fhir-explorer-reset"), list: document.getElementById("fhir-explorer-list"),
        count: document.getElementById("fhir-explorer-result-count"), graph: document.getElementById("fhir-explorer-graph"),
        bundleDownload: document.getElementById("fhir-explorer-download-bundle"), drawer: document.getElementById("fhir-explorer-drawer"),
        backdrop: document.getElementById("fhir-explorer-drawer-backdrop"), close: document.getElementById("fhir-explorer-close"),
        detailType: document.getElementById("fhir-explorer-detail-type"), detailFields: document.getElementById("fhir-explorer-detail-fields"),
        json: document.getElementById("fhir-explorer-json"), jsonMeta: document.getElementById("fhir-explorer-json-meta"),
        copy: document.getElementById("fhir-explorer-copy"), download: document.getElementById("fhir-explorer-download")
    };
    const view = { state: null, resources: [], filtered: [], selected: null, sourceError: false };

    function isObject(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
    function hasValue(value) { return value !== null && value !== undefined && String(value).trim() !== ""; }
    function finiteValue(value) { const number = Number(value); return Number.isFinite(number) ? number : null; }
    function firstValue(source, fields) { for (const field of fields) if (hasValue(source && source[field])) return source[field]; return null; }
    function resourceId(resource) { return hasValue(resource && resource.id) ? String(resource.id) : ""; }
    function resourceType(resource) { return hasValue(resource && resource.resourceType) ? String(resource.resourceType) : ""; }
    function referenceId(reference, expectedType) {
        if (!hasValue(reference)) return "";
        const text = String(reference);
        const parts = text.split("/");
        if (parts.length < 2 || (expectedType && parts[parts.length - 2] !== expectedType)) return "";
        return parts[parts.length - 1];
    }
    function formatDate(value) {
        if (!hasValue(value)) return "無資料";
        const date = new Date(value);
        return Number.isFinite(date.getTime()) ? date.toLocaleString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "日期格式錯誤";
    }
    function appendIf(target, key, value) { if (hasValue(value)) target[key] = value; }

    function readState() {
        // 這頁不載入 shared.js，資料來源是 localStorage 快取。
        // 有後端時再用資料庫的內容覆蓋共用欄位，讓 FHIR Explorer 顯示的是
        // 全體最新資料，而不是這台瀏覽器上次留下的舊快照。
        const online = Boolean(window.HealthDB && window.HealthDB.online);
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw && !online) throw new Error("missing");

        const parsed = raw ? JSON.parse(raw) : {};
        if (!isObject(parsed)) throw new Error("invalid");
        if (online) window.HealthDB.applyToState(parsed);

        const recognizable = ["currentAccount", "accounts", "patient", "healthRecords", "fhirDevices", "fhirDeviceObservations", "fhirResources", "questionnaireResponses", "fhirQuestionnaireResponses"].some((key) => Object.prototype.hasOwnProperty.call(parsed, key));
        if (!recognizable) throw new Error("unrecognized");
        return parsed;
    }

    function currentAccount(state) {
        const current = isObject(state.currentAccount) ? state.currentAccount : hasValue(state.currentAccount) ? { id: String(state.currentAccount) } : null;
        if (!current) return null;
        const accounts = Array.isArray(state.accounts) ? state.accounts.filter(isObject) : [];
        return accounts.find((account) => (current.id && account.id === current.id) || (current.username && account.username === current.username)) || current;
    }

    function patientPreview(account, patient) {
        if (!isObject(account) || !hasValue(account.id)) return null;
        const resource = { resourceType: "Patient", id: String(account.id) };
        if (hasValue(account.name)) resource.name = [{ text: String(account.name) }];
        const telecom = [];
        if (hasValue(account.email)) telecom.push({ system: "email", value: String(account.email) });
        if (hasValue(account.phone)) telecom.push({ system: "phone", value: String(account.phone) });
        if (telecom.length) resource.telecom = telecom;
        if (hasValue(account.organization)) resource.managingOrganization = { display: String(account.organization) };
        if (isObject(patient)) {
            appendIf(resource, "gender", patient.gender);
            appendIf(resource, "birthDate", patient.birthday);
        }
        return resource;
    }

    function observationBase(record, accountId, code, display, date) {
        const resource = { resourceType: "Observation", status: "final", code: { coding: [{ system: "http://loinc.org", code, display }] } };
        const explicitId = firstValue(record, ["fhirId", "observationId"]);
        if (hasValue(explicitId)) resource.id = String(explicitId);
        if (hasValue(accountId)) resource.subject = { reference: `Patient/${accountId}` };
        if (hasValue(date)) resource.effectiveDateTime = date;
        return resource;
    }

    function bloodPressurePreview(record, accountId, date) {
        if (!isObject(record)) return null;
        const resource = observationBase(record, accountId, "85354-9", "血壓", date);
        if (Array.isArray(record.component) && record.component.length) {
            resource.component = record.component;
            return resource;
        }
        const systolic = finiteValue(firstValue(record, ["systolic", "systolicBloodPressure"]));
        const diastolic = finiteValue(firstValue(record, ["diastolic", "diastolicBloodPressure"]));
        if (systolic !== null || diastolic !== null) {
            resource.component = [];
            if (systolic !== null) resource.component.push({ code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "收縮壓" }] }, valueQuantity: { value: systolic, unit: "mmHg" } });
            if (diastolic !== null) resource.component.push({ code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "舒張壓" }] }, valueQuantity: { value: diastolic, unit: "mmHg" } });
            return resource;
        }
        const combined = firstValue(record, ["bloodPressure", "bp"]);
        if (hasValue(combined)) {
            resource.valueQuantity = { value: String(combined), unit: "mmHg" };
            return resource;
        }
        return null;
    }

    function healthRecordPreviews(record, fallbackAccountId) {
        if (!isObject(record)) return [];
        const accountId = firstValue(record, ["accountId", "userId", "patientId"]) || fallbackAccountId;
        const date = firstValue(record, ["effectiveDateTime", "measuredAt", "date", "createdAt"]);
        const output = [];
        METRICS.forEach((metric) => {
            const raw = firstValue(record, metric.fields);
            if (!hasValue(raw)) return;
            const value = finiteValue(raw);
            if (value === null) return;
            const observation = observationBase(record, accountId, metric.code, metric.display, date);
            observation.valueQuantity = { value, unit: metric.unit };
            output.push(observation);
        });
        const bloodPressure = bloodPressurePreview(record, accountId, date);
        if (bloodPressure) output.push(bloodPressure);
        return output;
    }

    function actualFhirResources(state) {
        const resources = [];
        ["fhirResources", "questionnaires", "fhirQuestionnaires", "questionnaireResponses", "fhirQuestionnaireResponses", "practitioners", "fhirPractitioners", "organizations", "fhirOrganizations"].forEach((key) => {
            const value = state[key];
            if (Array.isArray(value)) value.filter(isObject).forEach((resource) => resources.push(resource));
            else if (isObject(value) && hasValue(value.resourceType)) resources.push(value);
        });
        return resources;
    }

    function collectResources(state) {
        const account = currentAccount(state);
        const accountId = hasValue(account && account.id) ? String(account.id) : "";
        const resources = [];
        if (!accountId) return resources;
        const patient = patientPreview(account, state.patient);
        if (patient) resources.push(patient);
        const devices = Array.isArray(state.fhirDevices) ? state.fhirDevices.filter(isObject) : [];
        const deviceObservations = Array.isArray(state.fhirDeviceObservations) ? state.fhirDeviceObservations.filter(isObject) : [];
        devices.filter((resource) => !accountId || referenceId(resource.patient && resource.patient.reference, "Patient") === accountId).forEach((resource) => resources.push(resource));
        deviceObservations.filter((resource) => !accountId || referenceId(resource.subject && resource.subject.reference, "Patient") === accountId).forEach((resource) => resources.push(resource));
        const records = Array.isArray(state.healthRecords) ? state.healthRecords.filter(isObject) : [];
        records.filter((record) => !accountId || String(firstValue(record, ["accountId", "userId", "patientId"]) || "") === accountId)
            .forEach((record) => healthRecordPreviews(record, accountId).forEach((resource) => resources.push(resource)));
        actualFhirResources(state).filter((resource) => {
            const patientReference = resource.subject && resource.subject.reference;
            return !accountId || !patientReference || referenceId(patientReference, "Patient") === accountId;
        }).forEach((resource) => resources.push(resource));
        const seenObjects = new Set();
        return resources.filter((resource) => {
            if (seenObjects.has(resource)) return false;
            seenObjects.add(resource);
            return true;
        });
    }

    function validateResourceStructure(resource) {
        if (!isObject(resource)) return { key: "error", label: STATUS_LABELS.error, passed: [], warnings: [], errors: ["Resource 結構無法辨識"] };
        const type = resourceType(resource);
        const result = { key: "valid", label: STATUS_LABELS.valid, passed: [], warnings: [], errors: [] };
        if (!type) result.errors.push("缺少 resourceType"); else result.passed.push("resourceType");
        if (!resourceId(resource)) result.warnings.push("缺少 id"); else result.passed.push("id");
        if (!type) { result.key = "error"; result.label = STATUS_LABELS.error; return result; }
        if (!["Patient", "Observation", "Device", "Bundle"].includes(type)) return { ...result, key: "unvalidated", label: STATUS_LABELS.unvalidated, passed: [], warnings: [], errors: [] };
        if (type === "Patient") {
            if (!Array.isArray(resource.name) || !resource.name.length) result.errors.push("缺少 name"); else result.passed.push("name");
        }
        if (type === "Observation") {
            [["status", hasValue(resource.status)], ["code", isObject(resource.code)], ["subject.reference", hasValue(resource.subject && resource.subject.reference)], ["effectiveDateTime", hasValue(resource.effectiveDateTime)], ["valueQuantity 或 component", isObject(resource.valueQuantity) || (Array.isArray(resource.component) && resource.component.length > 0)]].forEach(([label, ok]) => ok ? result.passed.push(label) : result.errors.push(`缺少 ${label}`));
        }
        if (type === "Device") {
            if (!hasValue(resource.status)) result.errors.push("缺少 status"); else result.passed.push("status");
            if (!(Array.isArray(resource.deviceName) && resource.deviceName.length) && !hasValue(resource.manufacturer)) result.errors.push("缺少 deviceName 或 manufacturer"); else result.passed.push("deviceName 或 manufacturer");
        }
        if (type === "Bundle") {
            if (!hasValue(resource.type)) result.errors.push("缺少 type"); else result.passed.push("type");
            if (!Array.isArray(resource.entry)) result.errors.push("entry 不是陣列"); else result.passed.push("entry");
        }
        result.key = result.errors.length ? "error" : result.warnings.length ? "warning" : "valid";
        result.label = STATUS_LABELS[result.key];
        return result;
    }

    function observationSummary(resource) {
        const coding = resource.code && Array.isArray(resource.code.coding) && resource.code.coding[0] || {};
        const code = hasValue(coding.code) ? String(coding.code) : "無資料";
        const labels = { "8302-2":"身高", "29463-7":"體重", "39156-5":"BMI", "85354-9":"血壓", "8867-4":"心率", "41950-7":"步數", "93832-4":"睡眠", "41981-2":"消耗熱量", "55411-3":"運動時間", "8310-5":"體溫", "8999-5":"飲水量", "59408-5":"血氧" };
        const label = labels[code] || coding.display || resource.code && resource.code.text || code;
        if (code === "85354-9") {
            const components = Array.isArray(resource.component) ? resource.component : [];
            const componentValue = (target) => {
                const component = components.find((item) => item && item.code && Array.isArray(item.code.coding) && item.code.coding.some((itemCode) => itemCode && itemCode.code === target));
                return component && component.valueQuantity && component.valueQuantity.value;
            };
            const systolic = componentValue("8480-6"), diastolic = componentValue("8462-4");
            if (hasValue(systolic) || hasValue(diastolic)) return `血壓：${hasValue(systolic)?systolic:"--"}/${hasValue(diastolic)?diastolic:"--"} mmHg`;
        }
        const quantity = resource.valueQuantity;
        if (isObject(quantity) && hasValue(quantity.value)) return `${label}：${quantity.value}${hasValue(quantity.unit)?` ${quantity.unit}`:""}`;
        return `${label}：無資料`;
    }

    function displayName(resource) {
        const type = resourceType(resource);
        if (type === "Patient" || type === "Practitioner") return resource.name && resource.name[0] && (resource.name[0].text || resource.name[0].family) || "無資料";
        if (type === "Device") return resource.deviceName && resource.deviceName[0] && resource.deviceName[0].name || resource.manufacturer || "無資料";
        if (type === "Observation") return observationSummary(resource);
        if (type === "QuestionnaireResponse") return resource.questionnaire || "QuestionnaireResponse";
        return type || "無資料";
    }

    function dataSource(resource) {
        const extension = Array.isArray(resource.extension) ? resource.extension.find((item) => hasValue(item && item.valueString)) : null;
        const note = Array.isArray(resource.note) && resource.note[0] && resource.note[0].text;
        return resource.dataSource || extension && extension.valueString || note || (resourceType(resource) === "Observation" && !resourceId(resource) ? "healthRecords 預覽" : "平台 state");
    }

    function decorate(resources) {
        return resources.map((resource, index) => ({
            key: `ui-${index}`, resource, type: resourceType(resource), id: resourceId(resource), name: displayName(resource),
            patientId: referenceId(resource.subject && resource.subject.reference || resource.patient && resource.patient.reference, "Patient"),
            deviceId: referenceId(resource.device && resource.device.reference, "Device"), validation: validateResourceStructure(resource), source: dataSource(resource)
        }));
    }

    function createBundle(items) { return { resourceType: "Bundle", type: "collection", entry: items.filter((item) => item.type !== "Bundle").map((item) => ({ resource: item.resource })) }; }
    function option(select, value, label) { const node = document.createElement("option"); node.value = value; node.textContent = label; select.appendChild(node); }
    function fillSelect(select, firstLabel, values) { select.replaceChildren(); option(select, "all", firstLabel); values.forEach((value) => option(select, value, value)); }
    function unique(values) { return Array.from(new Set(values.filter(hasValue))).sort((a, b) => String(a).localeCompare(String(b), "zh-TW")); }

    function renderFilters() {
        fillSelect(elements.typeFilter, "全部類型", RESOURCE_TYPES);
        fillSelect(elements.statusFilter, "全部狀態", ["valid", "warning", "error", "unvalidated"]);
        Array.from(elements.statusFilter.options).slice(1).forEach((node) => { node.textContent = STATUS_LABELS[node.value]; });
        fillSelect(elements.patientFilter, "全部 Patient", unique(view.resources.map((item) => item.patientId).concat(view.resources.filter((item) => item.type === "Patient").map((item) => item.id))));
        fillSelect(elements.deviceFilter, "全部 Device", unique(view.resources.map((item) => item.deviceId).concat(view.resources.filter((item) => item.type === "Device").map((item) => item.id))));
    }

    function statCard(label, value) { const card = document.createElement("article"); card.className = "fhir-explorer-stat"; const name = document.createElement("span"); const count = document.createElement("strong"); name.textContent = label; count.textContent = String(value); card.append(name, count); return card; }
    function renderStats() {
        const counts = Object.fromEntries(RESOURCE_TYPES.map((type) => [type, view.resources.filter((item) => item.type === type).length]));
        const statuses = { valid: 0, warning: 0, error: 0, unvalidated: 0 };
        view.resources.forEach((item) => { statuses[item.validation.key] += 1; });
        elements.stats.replaceChildren(
            statCard("Resource 總數", view.resources.length), statCard("Patient", counts.Patient), statCard("Observation", counts.Observation),
            statCard("Device", counts.Device), statCard("QuestionnaireResponse", counts.QuestionnaireResponse), statCard("Valid", statuses.valid),
            statCard("Warning", statuses.warning), statCard("Error", statuses.error), statCard("尚未驗證", statuses.unvalidated)
        );
        elements.typeSummary.replaceChildren();
        RESOURCE_TYPES.forEach((type) => {
            const count = counts[type];
            const item = document.createElement("div"); item.className = `fhir-explorer-type-item${count ? "" : " empty"}`;
            const label = document.createElement("span"); const value = document.createElement("strong"); label.textContent = type; value.textContent = String(count); item.append(label, value);
            if (!count) { const empty = document.createElement("small"); empty.textContent = `目前尚無 ${type} Resource。`; item.appendChild(empty); }
            elements.typeSummary.appendChild(item);
        });
    }

    function statusBadge(validation) { const node = document.createElement("span"); node.className = `fhir-explorer-status ${validation.key}`; node.textContent = validation.label; return node; }
    function addCell(row, value) { const cell = document.createElement("td"); cell.textContent = hasValue(value) ? String(value) : "無資料"; row.appendChild(cell); }
    function detailButton(item) { const button = document.createElement("button"); button.type = "button"; button.textContent = "查看詳情"; button.addEventListener("click", () => openDetail(item)); return button; }

    function renderList() {
        elements.list.replaceChildren(); elements.count.textContent = `${view.filtered.length} 筆`;
        if (!view.filtered.length) {
            const empty = document.createElement("div"); empty.className = "fhir-explorer-empty";
            const text = document.createElement("p"); text.textContent = view.resources.length ? "目前篩選條件沒有符合的 Resource。" : "目前尚無 FHIR Resource。"; empty.appendChild(text);
            if (!view.resources.length) { const link = document.createElement("a"); link.href = "./app-user.html"; link.textContent = "返回健康紀錄"; empty.appendChild(link); }
            elements.list.appendChild(empty); return;
        }
        const wrapper = document.createElement("div"); wrapper.className = "fhir-explorer-table-wrap";
        const table = document.createElement("table"); table.className = "fhir-explorer-table";
        const head = document.createElement("thead"); const header = document.createElement("tr");
        ["Resource Type", "Resource ID", "顯示名稱", "最後更新", "狀態", "Patient", "資料來源", "操作"].forEach((label) => { const th = document.createElement("th"); th.textContent = label; header.appendChild(th); }); head.appendChild(header); table.appendChild(head);
        const body = document.createElement("tbody");
        view.filtered.forEach((item) => { const row = document.createElement("tr"); addCell(row, item.type); addCell(row, item.id); addCell(row, item.name); addCell(row, formatDate(item.resource.meta && item.resource.meta.lastUpdated || item.resource.issued || item.resource.effectiveDateTime)); const status = document.createElement("td"); status.appendChild(statusBadge(item.validation)); row.appendChild(status); addCell(row, item.patientId); addCell(row, item.source); const action = document.createElement("td"); action.appendChild(detailButton(item)); row.appendChild(action); body.appendChild(row); });
        table.appendChild(body); wrapper.appendChild(table);
        const cards = document.createElement("div"); cards.className = "fhir-explorer-resource-cards";
        view.filtered.forEach((item) => { const card = document.createElement("article"); card.className = "fhir-explorer-resource-card"; const title = document.createElement("strong"); title.textContent = `${item.type || "無資料"} · ${item.id || "無資料"}`; const dl = document.createElement("dl"); [["顯示名稱",item.name],["最後更新",formatDate(item.resource.meta && item.resource.meta.lastUpdated || item.resource.issued || item.resource.effectiveDateTime)],["Patient",item.patientId || "無資料"],["資料來源",item.source]].forEach(([label,value]) => { const dt=document.createElement("dt"),dd=document.createElement("dd");dt.textContent=label;dd.textContent=String(value);dl.append(dt,dd); }); card.append(title, statusBadge(item.validation), dl, detailButton(item)); cards.appendChild(card); });
        elements.list.append(wrapper, cards);
    }

    function searchableText(item) {
        const resource = item.resource; const coding = resource.code && Array.isArray(resource.code.coding) ? resource.code.coding : [];
        const names = Array.isArray(resource.name) ? resource.name.map((name) => name && (name.text || name.family || name.given && name.given.join(" "))).join(" ") : "";
        return [item.id,item.type,item.patientId,item.deviceId,item.name,names,...coding.flatMap((code) => [code && code.code,code && code.display])].filter(hasValue).join(" ").toLowerCase();
    }
    function applyFilters() {
        const query = elements.search.value.trim().toLowerCase(), type = elements.typeFilter.value, status = elements.statusFilter.value, patient = elements.patientFilter.value, device = elements.deviceFilter.value;
        view.filtered = view.resources.filter((item) => (!query || searchableText(item).includes(query)) && (type === "all" || item.type === type) && (status === "all" || item.validation.key === status) && (patient === "all" || item.patientId === patient || item.type === "Patient" && item.id === patient) && (device === "all" || item.deviceId === device || item.type === "Device" && item.id === device));
        renderList(); renderGraph();
    }

    function fieldValue(resource, field) {
        if (field === "meta") return resource.meta;
        if (field === "code") return resource.code;
        if (field === "subject.reference") return resource.subject && resource.subject.reference;
        if (field === "device.reference") return resource.device && resource.device.reference;
        return resource[field];
    }
    function readable(value) { if (!hasValue(value) && !isObject(value) && !Array.isArray(value)) return "無資料"; return isObject(value) || Array.isArray(value) ? JSON.stringify(value, null, 2) : String(value); }
    function openDetail(item) {
        view.selected = item; elements.detailType.textContent = `${item.type || "無資料"} · ${item.id || "無資料"}`; elements.detailFields.replaceChildren();
        const detailFields=["resourceType","id","meta","status","code","subject.reference","device.reference","effectiveDateTime","issued","valueQuantity","component","note"];
        if(item.type==="Observation")detailFields.unshift("易讀內容");
        detailFields.forEach((field) => { const wrapper=document.createElement("div"),label=document.createElement("span"),value=document.createElement("strong");wrapper.className="fhir-explorer-field";label.textContent=field;value.textContent=field==="易讀內容"?observationSummary(item.resource):readable(fieldValue(item.resource,field));wrapper.append(label,value);elements.detailFields.appendChild(wrapper); });
        [["基礎檢查狀態",item.validation.label],["通過項目",item.validation.passed.length?item.validation.passed.join("、"):"無資料"],["警告項目",item.validation.warnings.length?item.validation.warnings.join("、"):"無資料"],["錯誤項目",item.validation.errors.length?item.validation.errors.join("、"):"無資料"]].forEach(([field,text])=>{const wrapper=document.createElement("div"),label=document.createElement("span"),value=document.createElement("strong");wrapper.className="fhir-explorer-field";label.textContent=field;value.textContent=text;wrapper.append(label,value);elements.detailFields.appendChild(wrapper);});
        const json = JSON.stringify(item.resource, null, 2); elements.json.textContent = json; elements.jsonMeta.textContent = `${item.type || "無資料"} · ${item.id || "無資料"} · ${new Blob([json]).size.toLocaleString("zh-TW")} bytes`;
        elements.drawer.classList.add("open"); elements.drawer.setAttribute("aria-hidden","false"); elements.backdrop.hidden=false; elements.close.focus();
    }
    function closeDetail() { elements.drawer.classList.remove("open"); elements.drawer.setAttribute("aria-hidden","true"); elements.backdrop.hidden=true; view.selected=null; }

    function downloadJson(value, filename) { const json=JSON.stringify(value,null,2),blob=new Blob([json],{type:"application/fhir+json"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=filename;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),0); }
    function safeFilename(value) { return String(value || "resource").replace(/[^a-zA-Z0-9._-]+/g,"-"); }
    function showMessage(text) { elements.message.textContent=text; elements.message.hidden=false; }

    function renderGraph() {
        elements.graph.replaceChildren(); const items=view.filtered.filter((item)=>item.id && ["Patient","Device","Observation","Questionnaire","QuestionnaireResponse"].includes(item.type));
        const lookup=new Map(items.map((item)=>[`${item.type}/${item.id}`,item])), edges=[];
        items.forEach((item)=>{ const r=item.resource;if(item.type==="Observation"){const patient=r.subject&&r.subject.reference,device=r.device&&r.device.reference;if(lookup.has(patient))edges.push([lookup.get(patient),item]);if(lookup.has(device))edges.push([lookup.get(device),item]);}if(item.type==="QuestionnaireResponse"){const patient=r.subject&&r.subject.reference,questionnaire=r.questionnaire;if(lookup.has(patient))edges.push([lookup.get(patient),item]);if(lookup.has(questionnaire))edges.push([lookup.get(questionnaire),item]);} });
        if(!items.length){const empty=document.createElement("p");empty.className="fhir-explorer-empty";empty.textContent="目前沒有可顯示的 Resource 關聯。";elements.graph.appendChild(empty);return;}
        const ns="http://www.w3.org/2000/svg",width=680,nodeW=146,nodeH=54,cols=4,rows=Math.ceil(items.length/cols),height=Math.max(260,rows*105+50),svg=document.createElementNS(ns,"svg");svg.setAttribute("viewBox",`0 0 ${width} ${height}`);svg.setAttribute("role","img");svg.setAttribute("aria-label","FHIR Resource 關聯圖");
        const defs=document.createElementNS(ns,"defs"),marker=document.createElementNS(ns,"marker"),path=document.createElementNS(ns,"path");marker.id="fhir-explorer-arrow";marker.setAttribute("viewBox","0 0 10 10");marker.setAttribute("refX","9");marker.setAttribute("refY","5");marker.setAttribute("markerWidth","6");marker.setAttribute("markerHeight","6");marker.setAttribute("orient","auto-start-reverse");path.setAttribute("d","M 0 0 L 10 5 L 0 10 z");path.setAttribute("fill","#8ca6b8");marker.appendChild(path);defs.appendChild(marker);svg.appendChild(defs);
        const positions=new Map();items.forEach((item,index)=>positions.set(item.key,{x:25+(index%cols)*163,y:30+Math.floor(index/cols)*105}));
        edges.forEach(([from,to])=>{const a=positions.get(from.key),b=positions.get(to.key);if(!a||!b)return;const line=document.createElementNS(ns,"line");line.setAttribute("class","edge");line.setAttribute("x1",a.x+nodeW/2);line.setAttribute("y1",a.y+nodeH/2);line.setAttribute("x2",b.x+nodeW/2);line.setAttribute("y2",b.y+nodeH/2);svg.appendChild(line);});
        items.forEach((item)=>{const p=positions.get(item.key),group=document.createElementNS(ns,"g"),rect=document.createElementNS(ns,"rect"),type=document.createElementNS(ns,"text"),id=document.createElementNS(ns,"text");rect.setAttribute("class","node");rect.setAttribute("x",p.x);rect.setAttribute("y",p.y);rect.setAttribute("width",nodeW);rect.setAttribute("height",nodeH);rect.setAttribute("rx","10");type.setAttribute("class","node-type");type.setAttribute("x",p.x+10);type.setAttribute("y",p.y+22);type.textContent=item.type;id.setAttribute("class","node-id");id.setAttribute("x",p.x+10);id.setAttribute("y",p.y+41);id.textContent=item.id.length>19?`${item.id.slice(0,18)}…`:item.id;group.setAttribute("tabindex","0");group.setAttribute("role","button");group.setAttribute("aria-label",`查看 ${item.type} ${item.id}`);group.addEventListener("click",()=>openDetail(item));group.addEventListener("keydown",(event)=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();openDetail(item);}});group.append(rect,type,id);svg.appendChild(group);}); elements.graph.appendChild(svg);
    }

    function bindEvents() {
        [elements.search,elements.typeFilter,elements.statusFilter,elements.patientFilter,elements.deviceFilter].forEach((control)=>control.addEventListener(control===elements.search?"input":"change",applyFilters));
        elements.reset.addEventListener("click",()=>{elements.search.value="";[elements.typeFilter,elements.statusFilter,elements.patientFilter,elements.deviceFilter].forEach((select)=>select.value="all");applyFilters();});
        elements.close.addEventListener("click",closeDetail);elements.backdrop.addEventListener("click",closeDetail);document.addEventListener("keydown",(event)=>{if(event.key==="Escape"&&!elements.backdrop.hidden)closeDetail();});
        elements.copy.addEventListener("click",async()=>{if(!view.selected)return;const json=JSON.stringify(view.selected.resource,null,2);try{await navigator.clipboard.writeText(json);showMessage("JSON 已複製。");}catch(error){showMessage("瀏覽器無法使用剪貼簿，請從 JSON Viewer 手動複製。");}});
        elements.download.addEventListener("click",()=>{if(view.selected)downloadJson(view.selected.resource,`${safeFilename(view.selected.type)}-${safeFilename(view.selected.id||"no-id")}.json`);});
        elements.bundleDownload.addEventListener("click",()=>downloadJson(createBundle(view.filtered),"fhir-explorer-filtered-bundle.json"));
    }

    function initialize() {
        bindEvents();
        try { view.state=readState(); const actual=decorate(collectResources(view.state)); view.resources=actual.length && !actual.some((item)=>item.type==="Bundle") ? actual.concat(decorate([createBundle(actual)])) : actual; }
        catch(error){view.sourceError=true;showMessage("目前無法讀取 FHIR 資料。");view.resources=[];}
        view.filtered=view.resources.slice();renderFilters();renderStats();renderList();renderGraph();elements.bundleDownload.disabled=view.sourceError;
    }

    // 等後端資料回來再初始化，否則會用舊快取畫完、之後也不會自己更新。
    if (window.HealthDB && window.HealthDB.ready) {
        window.HealthDB.ready.then(initialize);
        window.HealthDB.onChange(initialize);   // 其他角色新增資料時自動重畫
    } else {
        initialize();
    }
})();
