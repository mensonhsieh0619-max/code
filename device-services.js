/* Smart device foundation. All device persistence is isolated in this module.
 * TODO: Replace localStorage with backend API.
 */
(function () {
    "use strict";

    const DATA_TYPES = {
        heartRate: { label: "心率", unit: "beats/min", field: "heartRate", loinc: "8867-4", display: "Heart rate" },
        restingHeartRate: { label: "靜息心率", unit: "beats/min", field: "restingHeartRate", loinc: "40443-4", display: "Resting heart rate" },
        oxygenSaturation: { label: "血氧", unit: "%", field: "oxygenSaturation", loinc: "59408-5", display: "Oxygen saturation" },
        steps: { label: "步數", unit: "steps", field: "steps", loinc: "41950-7", display: "Number of steps" },
        sleep: { label: "睡眠", unit: "h", field: "sleep", loinc: "93832-4", display: "Sleep duration" },
        exercise: { label: "運動時間", unit: "min", field: "exercise", loinc: "55411-3", display: "Exercise duration" },
        calories: { label: "卡路里", unit: "kcal", field: "calories", loinc: "41981-2", display: "Calories burned" },
        distance: { label: "距離", unit: "km", field: "distance", loinc: "41953-1", display: "Distance walked" },
        temperature: { label: "體溫", unit: "Cel", field: "temperature", loinc: "8310-5", display: "Body temperature" },
        weight: { label: "體重", unit: "kg", field: "weight", loinc: "29463-7", display: "Body weight" },
        bloodPressure: { label: "血壓", unit: "mmHg", field: "bloodPressure", loinc: "85354-9", display: "Blood pressure panel" }
    };
    const DEVICE_CATALOG = {
        apple_watch: ["Apple Watch", "Apple", "Watch Series 9", "HealthKit"],
        wear_os: ["Wear OS Watch", "Google", "Pixel Watch 2", "Wear OS"],
        garmin: ["Garmin", "Garmin", "Venu 3", "Garmin"],
        fitbit: ["Fitbit", "Fitbit", "Charge 6", "Fitbit"],
        xiaomi: ["小米手環", "Xiaomi", "Smart Band 8", "Mi Fitness"],
        samsung: ["Samsung Galaxy Watch", "Samsung", "Galaxy Watch 6", "Wear OS"],
        band: ["一般智慧手環", "Generic", "Health Band", "Mock"],
        scale: ["智慧體重計", "Generic", "Smart Scale", "Mock"],
        bp: ["智慧血壓計", "Generic", "BP Monitor", "Mock"]
    };
    const now = () => new Date().toISOString();
    const id = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const userId = () => window.currentAccount?.()?.id || window.state?.currentAccount?.id || null;
    const ownUser = (requested) => requested === userId();
    const persist = () => { if (typeof window.saveState === "function") window.saveState(); };
    const store = () => {
        window.state.devices = Array.isArray(window.state.devices) ? window.state.devices : [];
        window.state.deviceData = Array.isArray(window.state.deviceData) ? window.state.deviceData : [];
        window.state.deviceSyncLogs = Array.isArray(window.state.deviceSyncLogs) ? window.state.deviceSyncLogs : [];
        window.state.fhirDevices = Array.isArray(window.state.fhirDevices) ? window.state.fhirDevices : [];
        window.state.fhirDeviceObservations = Array.isArray(window.state.fhirDeviceObservations) ? window.state.fhirDeviceObservations : [];
        return window.state;
    };
    const notify = (title, message, level, relatedSection, sourceId) => {
        if (typeof window.addNotification === "function") {
            window.addNotification(title, message, "device", level || "info", relatedSection || "device-section", sourceId || id("device-note"));
        }
    };

    const DevicePermissionService = {
        hasDevicePermission(device, dataType) { return Boolean(device?.permissions?.[dataType]); },
        canSyncDataType(deviceId, dataType, requestedUserId = userId()) {
            const device = DeviceService.getById(deviceId);
            return Boolean(device && device.userId === requestedUserId && device.syncEnabled && this.hasDevicePermission(device, dataType));
        },
        updateDevicePermissions(deviceId, permissions) {
            const device = DeviceService.getById(deviceId);
            if (!device || !ownUser(device.userId)) throw new Error("無權修改此裝置");
            device.permissions = Object.fromEntries(Object.keys(DATA_TYPES).map((key) => [key, Boolean(permissions[key])]));
            device.updatedAt = now(); persist(); return device;
        },
        getGrantedPermissions(deviceId) {
            const device = DeviceService.getById(deviceId);
            return Object.keys(device?.permissions || {}).filter((key) => device.permissions[key]);
        }
    };

    const FHIRDeviceService = {
        createDeviceResource(device) {
            const resource = {
                resourceType: "Device", id: device.deviceId, status: device.connectionStatus === "已停用" ? "inactive" : "active",
                manufacturer: device.brand,
                deviceName: [{ name: device.deviceName, type: "user-friendly-name" }],
                serialNumber: device.serialNumber,
                version: [{ value: device.firmwareVersion }],
                patient: { reference: `Patient/${device.userId}` },
                type: { coding: [{ system: "http://snomed.info/sct", code: "706689003", display: device.deviceType }] }
            };
            const list = store().fhirDevices;
            const index = list.findIndex((item) => item.id === resource.id);
            if (index >= 0) list[index] = resource; else list.push(resource);
            return resource;
        },
        removeDeviceResource(deviceId) {
            window.state.fhirDevices = store().fhirDevices.filter((item) => item.id !== deviceId);
        }
    };

    const DeviceService = {
        registerDevice(input) {
            const accountId = userId();
            if (!accountId || window.state.role !== "user") throw new Error("只有已登入的一般使用者可新增裝置");
            const catalog = DEVICE_CATALOG[input.deviceType] || DEVICE_CATALOG.band;
            const timestamp = now();
            const device = {
                deviceId: id("DEV"), userId: accountId, deviceName: input.deviceName || catalog[0], deviceType: catalog[0],
                brand: catalog[1], model: input.model || catalog[2], platform: catalog[3],
                serialNumber: input.serialNumber || `MOCK-${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
                connectionStatus: "已連接", syncEnabled: true, isPrimary: !this.getUserDevices(accountId).length,
                permissions: Object.fromEntries(Object.keys(DATA_TYPES).map((key) => [key, !["temperature", "weight", "bloodPressure"].includes(key)])),
                batteryLevel: Number(input.batteryLevel ?? 86), firmwareVersion: input.firmwareVersion || "1.0.0",
                lastSyncAt: null, createdAt: timestamp, updatedAt: timestamp
            };
            store().devices.push(device); FHIRDeviceService.createDeviceResource(device); persist();
            notify("新裝置已連接", `${device.deviceName} 已連接。`, "success", "device-section", device.deviceId);
            return device;
        },
        updateDevice(deviceId, changes) {
            const device = this.getById(deviceId);
            if (!device || !ownUser(device.userId)) throw new Error("無權修改此裝置");
            const allowed = ["deviceName", "syncEnabled", "connectionStatus", "batteryLevel", "firmwareVersion"];
            allowed.forEach((key) => { if (Object.prototype.hasOwnProperty.call(changes, key)) device[key] = changes[key]; });
            device.updatedAt = now(); FHIRDeviceService.createDeviceResource(device); persist(); return device;
        },
        removeDevice(deviceId) {
            const device = this.getById(deviceId);
            if (!device || !ownUser(device.userId) || window.state.role !== "user") throw new Error("無權解除此裝置");
            window.state.devices = store().devices.filter((item) => item.deviceId !== deviceId);
            FHIRDeviceService.removeDeviceResource(deviceId); persist();
            notify("裝置已解除", `${device.deviceName} 已解除連接。`, "warning", "device-section", deviceId);
        },
        getUserDevices(requestedUserId = userId()) {
            if (window.state.role !== "admin" && requestedUserId !== userId()) return [];
            return store().devices.filter((item) => item.userId === requestedUserId);
        },
        getById(deviceId) { return store().devices.find((item) => item.deviceId === deviceId); },
        setPrimaryDevice(deviceId) {
            const device = this.getById(deviceId);
            if (!device || !ownUser(device.userId)) throw new Error("無權修改此裝置");
            this.getUserDevices(device.userId).forEach((item) => { item.isPrimary = item.deviceId === deviceId; item.updatedAt = now(); });
            persist(); return device;
        }
    };

    const DeviceDataMapper = {
        validateDeviceData(item) {
            const meta = DATA_TYPES[item.dataType];
            if (!meta || !item.dataId || !item.deviceId || !item.userId || !Number.isFinite(Number(item.value)) || !item.measuredAt) {
                return { valid: false, reason: "資料格式不完整或數值無效" };
            }
            const limits = { heartRate: [25, 240], restingHeartRate: [25, 200], oxygenSaturation: [50, 100], steps: [0, 150000], sleep: [0, 24], exercise: [0, 1440], calories: [0, 15000], distance: [0, 300], temperature: [30, 45], weight: [2, 500] };
            const range = limits[item.dataType];
            if (range && (Number(item.value) < range[0] || Number(item.value) > range[1])) return { valid: false, reason: "數值超出合理範圍" };
            return { valid: true };
        },
        mapDeviceDataToHealthRecord(item) {
            const meta = DATA_TYPES[item.dataType], date = item.measuredAt.slice(0, 10);
            return {
                id: `DHR-${item.dataId}`, accountId: item.userId, userId: item.userId, date, measuredAt: item.measuredAt,
                [meta.field]: Number(item.value), source: "wearable-device", sourceDeviceId: item.deviceId,
                sourceDataId: item.dataId, dataType: item.dataType, quality: item.quality, createdAt: now()
            };
        },
        mapDeviceDataToFHIR(item) {
            const meta = DATA_TYPES[item.dataType];
            return {
                resourceType: "Observation", id: `OBS-${item.dataId}`, status: "final",
                category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "activity", display: "Activity" }] }],
                code: { coding: [{ system: "http://loinc.org", code: meta.loinc, display: meta.display }], text: meta.label },
                subject: { reference: `Patient/${item.userId}` }, effectiveDateTime: item.measuredAt, issued: now(),
                valueQuantity: { value: Number(item.value), unit: item.unit, system: "http://unitsofmeasure.org", code: item.unit },
                device: { reference: `Device/${item.deviceId}` },
                interpretation: [{ text: item.quality }],
                note: [{ text: `資料來源：穿戴裝置（${item.source}），品質：${item.quality}` }]
            };
        }
    };

    const SyncLogService = {
        createSyncLog(log) { store().deviceSyncLogs.unshift(log); persist(); return log; },
        getSyncHistory(deviceId, requestedUserId = userId()) {
            return store().deviceSyncLogs.filter((item) => item.userId === requestedUserId && (!deviceId || item.deviceId === deviceId));
        }
    };

    function duplicate(item) {
        const inHealthRecords = (window.state.healthRecords || []).some((record) =>
            record.accountId === item.userId && record.sourceDeviceId === item.deviceId && record.dataType === item.dataType &&
            record.measuredAt === item.measuredAt && Number(record[DATA_TYPES[item.dataType].field]) === Number(item.value) &&
            (record.source === "wearable-device" || record.source === item.source));
        const meta = DATA_TYPES[item.dataType];
        const inFHIR = store().fhirDeviceObservations.some((observation) =>
            observation.subject?.reference === `Patient/${item.userId}` &&
            observation.device?.reference === `Device/${item.deviceId}` &&
            observation.code?.coding?.some((coding) => coding.code === meta.loinc) &&
            observation.effectiveDateTime === item.measuredAt &&
            Number(observation.valueQuantity?.value) === Number(item.value));
        return inHealthRecords || inFHIR;
    }
    function mergeHealthRecord(mapped) {
        const existing = (window.state.healthRecords || []).find((record) => record.accountId === mapped.accountId && record.date === mapped.date && record.source === "wearable-device");
        if (existing) Object.assign(existing, mapped, { id: existing.id, sourceDataIds: [...new Set([...(existing.sourceDataIds || []), mapped.sourceDataId])] });
        else window.state.healthRecords.push(mapped);
    }

    const MockDeviceProvider = {
        async connect() { return true; },
        async disconnect() { return true; },
        async fetchData(device, days) { return DeviceSyncService.generateMockData(device.deviceId, days); }
    };
    class ProviderStub {
        async connect() { throw new Error("此 provider 尚未啟用，請使用模擬裝置"); }
        async fetchData() { return []; }
    }
    // TODO: Replace mock provider with HealthKit bridge.
    class AppleHealthProvider extends ProviderStub {}
    // TODO: Replace mock provider with Wear OS API / Android Health Connect.
    class WearOSProvider extends ProviderStub {}
    // TODO: Replace mock provider with Garmin API.
    class GarminProvider extends ProviderStub {}
    // TODO: Replace mock provider with Fitbit Web API.
    class FitbitProvider extends ProviderStub {}

    const DeviceSyncService = {
        providers: { mock: MockDeviceProvider },
        startDeviceSync(deviceId) {
            const device = DeviceService.getById(deviceId);
            if (!device || !ownUser(device.userId)) throw new Error("找不到裝置或無權同步");
            if (device.connectionStatus === "未連接" || device.connectionStatus === "已停用") throw new Error("裝置未連接");
            if (!device.syncEnabled) throw new Error("同步功能未啟用");
            device.connectionStatus = "同步中"; device.updatedAt = now(); persist(); return device;
        },
        stopDeviceSync(deviceId) { return DeviceService.updateDevice(deviceId, { connectionStatus: "已連接" }); },
        generateMockData(deviceId, days = 1) {
            const device = DeviceService.getById(deviceId);
            if (!device || !ownUser(device.userId)) throw new Error("找不到裝置");
            const result = [], types = Object.keys(DATA_TYPES).filter((key) => DevicePermissionService.hasDevicePermission(device, key));
            for (let offset = days - 1; offset >= 0; offset--) {
                const date = new Date(); date.setDate(date.getDate() - offset);
                types.forEach((dataType, typeIndex) => {
                    const meta = DATA_TYPES[dataType], seed = date.getDate() + typeIndex * 7;
                    const values = { heartRate: 68 + seed % 20, restingHeartRate: 58 + seed % 12, oxygenSaturation: 95 + seed % 5, steps: 5200 + seed * 173, sleep: +(6.2 + (seed % 18) / 10).toFixed(1), exercise: 15 + seed % 55, calories: 320 + seed * 11, distance: +(3 + seed % 9 + 0.4).toFixed(1), temperature: +(36.2 + (seed % 8) / 10).toFixed(1), weight: +(68 + (seed % 10) / 10).toFixed(1) };
                    const measured = new Date(date); measured.setHours(dataType === "sleep" ? 7 : 8 + typeIndex, typeIndex * 3, 0, 0);
                    result.push({
                        dataId: id("DATA"), deviceId, userId: device.userId, dataType, value: values[dataType], unit: meta.unit,
                        measuredAt: measured.toISOString(), source: `${device.brand} ${device.model}`, quality: seed % 11 === 0 ? "可能不準確" : seed % 5 === 0 ? "普通" : "良好",
                        syncStatus: "待同步", failureReason: null, createdAt: now()
                    });
                });
            }
            store().deviceData.push(...result); persist(); return result;
        },
        async syncDeviceData(deviceId, options = {}) {
            const device = this.startDeviceSync(deviceId), startedAt = now();
            const candidates = store().deviceData.filter((item) => item.deviceId === deviceId && (options.failedOnly ? item.syncStatus === "同步失敗" : ["待同步", "同步失敗"].includes(item.syncStatus)));
            const log = { syncId: id("SYNC"), deviceId, userId: device.userId, startedAt, completedAt: null, totalCount: candidates.length, successCount: 0, failedCount: 0, skippedCount: 0, syncStatus: "同步中", errorMessages: [] };
            for (const item of candidates) {
                item.syncStatus = "同步中"; item.failureReason = null;
                try {
                    if (!DevicePermissionService.canSyncDataType(deviceId, item.dataType, item.userId)) throw new Error(`${DATA_TYPES[item.dataType]?.label || item.dataType}未授權`);
                    const validation = DeviceDataMapper.validateDeviceData(item);
                    if (!validation.valid) throw new Error(validation.reason);
                    if (duplicate(item)) { item.syncStatus = "重複資料"; log.skippedCount++; continue; }
                    const healthRecord = DeviceDataMapper.mapDeviceDataToHealthRecord(item);
                    const observation = DeviceDataMapper.mapDeviceDataToFHIR(item);
                    mergeHealthRecord(healthRecord);
                    store().fhirDeviceObservations.push(observation);
                    item.syncStatus = "已同步"; item.syncedAt = now(); log.successCount++;
                } catch (error) {
                    item.syncStatus = "同步失敗"; item.failureReason = error.message; log.failedCount++; log.errorMessages.push(`${item.dataId}: ${error.message}`);
                }
            }
            log.completedAt = now();
            log.syncStatus = log.failedCount === 0 ? "同步成功" : log.successCount || log.skippedCount ? "部分失敗" : "同步失敗";
            device.connectionStatus = log.syncStatus; device.lastSyncAt = log.completedAt; device.updatedAt = log.completedAt;
            SyncLogService.createSyncLog(log); FHIRDeviceService.createDeviceResource(device); persist();
            const level = log.syncStatus === "同步成功" ? "success" : log.syncStatus === "部分失敗" ? "warning" : "danger";
            notify(log.syncStatus === "同步成功" ? "同步成功" : log.syncStatus === "部分失敗" ? "同步部分失敗" : "同步完全失敗",
                `成功 ${log.successCount}、失敗 ${log.failedCount}、略過 ${log.skippedCount} 筆。`, level, "device-section", log.syncId);
            if (device.batteryLevel <= 20) notify("裝置電量過低", `${device.deviceName} 僅剩 ${device.batteryLevel}%。`, "warning", "device-section", `${deviceId}:battery`);
            if (typeof window.renderAll === "function") window.renderAll();
            window.dispatchEvent(new CustomEvent("device-sync-complete", { detail: log }));
            return log;
        },
        checkStaleDevices(requestedUserId = userId()) {
            const cutoff = Date.now() - 24 * 60 * 60 * 1000;
            return DeviceService.getUserDevices(requestedUserId).filter((device) => !device.lastSyncAt || new Date(device.lastSyncAt).getTime() < cutoff).map((device) => {
                notify("超過 24 小時未同步", `${device.deviceName} 已超過 24 小時未同步。`, "warning", "device-section", `${device.deviceId}:stale:${new Date().toISOString().slice(0, 10)}`);
                return device;
            });
        },
        validateDeviceData: DeviceDataMapper.validateDeviceData,
        mapDeviceDataToHealthRecord: DeviceDataMapper.mapDeviceDataToHealthRecord,
        mapDeviceDataToFHIR: DeviceDataMapper.mapDeviceDataToFHIR
    };

    const WatchModeService = {
        getSummary(requestedUserId = userId()) {
            if (!requestedUserId) return null;
            const records = (window.state.healthRecords || []).filter((record) => record.accountId === requestedUserId).sort((a, b) => String(a.measuredAt || a.date).localeCompare(String(b.measuredAt || b.date)));
            const latest = records.at(-1) || {}, devices = DeviceService.getUserDevices(requestedUserId), primary = devices.find((item) => item.isPrimary) || devices[0];
            const today = new Date().toISOString().slice(0, 10);
            const todayRecords = records.filter((record) => record.date === today);
            const pick = (field, fallback = 0) => [...todayRecords, ...records].reverse().find((record) => Number.isFinite(Number(record[field])))?.[field] ?? fallback;
            const score = Math.max(0, Math.min(100, Math.round(55 + Math.min(20, pick("steps") / 500) + Math.min(15, pick("exercise") / 3) + Math.min(10, pick("sleep") || 0))));
            return { latest, primary, score, heartRate: pick("heartRate", "--"), steps: pick("steps"), sleep: pick("sleep"), water: pick("water", 0), exercise: pick("exercise"), lastSyncAt: primary?.lastSyncAt, syncStatus: primary?.connectionStatus || "未連接" };
        }
    };

    function seedDemoData() {
        const accountId = userId();
        if (!accountId || window.state.role !== "user") return;
        const existing = DeviceService.getUserDevices(accountId);
        if (!existing.length) {
            DeviceService.registerDevice({ deviceType: "apple_watch", deviceName: "我的 Apple Watch", batteryLevel: 76 });
            DeviceService.registerDevice({ deviceType: "wear_os", deviceName: "Pixel Watch", batteryLevel: 54 });
            DeviceService.registerDevice({ deviceType: "xiaomi", deviceName: "運動手環", batteryLevel: 18 });
        }
        const devices = DeviceService.getUserDevices(accountId);
        if (!store().deviceData.some((item) => item.userId === accountId)) DeviceSyncService.generateMockData(devices[0].deviceId, 30);
        if (!store().deviceSyncLogs.some((item) => item.userId === accountId && item.isSeed)) {
            const statuses = ["同步成功", "同步成功", "同步成功", "同步成功", "同步成功", "部分失敗", "部分失敗", "同步失敗"];
            statuses.forEach((status, index) => {
                const completed = new Date(); completed.setDate(completed.getDate() - index - 1);
                store().deviceSyncLogs.push({ syncId: `SYNC-DEMO-${index + 1}`, deviceId: devices[index % devices.length].deviceId, userId: accountId, startedAt: new Date(completed.getTime() - 5000).toISOString(), completedAt: completed.toISOString(), totalCount: 8, successCount: status === "同步成功" ? 8 : status === "部分失敗" ? 6 : 0, failedCount: status === "同步成功" ? 0 : status === "部分失敗" ? 2 : 8, skippedCount: 0, syncStatus: status, errorMessages: status === "同步成功" ? [] : ["模擬連線逾時"], isSeed: true });
            });
            ["裝置權限已設定", "最近同步完成"].forEach((title, index) => notify(title, "這是裝置功能的示範通知。", index ? "success" : "info", "device-section", `seed-note-${index}`));
        }
        DeviceSyncService.checkStaleDevices(accountId);
        persist();
    }

    window.DeviceAPIConfig = Object.freeze({ mode: "mock", baseUrl: "", providers: { healthKit: false, wearOS: false, healthConnect: false, garmin: false, fitbit: false, samsungHealth: false } });
    Object.assign(window, { DATA_TYPES, DEVICE_CATALOG, DeviceService, DeviceSyncService, DevicePermissionService, DeviceDataMapper, FHIRDeviceService, SyncLogService, WatchModeService, MockDeviceProvider, AppleHealthProvider, WearOSProvider, GarminProvider, FitbitProvider, seedDeviceDemoData: seedDemoData });
})();
