(function () {
    "use strict";

    const STORAGE_KEY = "ai_health_device_records_v1";   // 離線退路用的 localStorage 鍵
    const STORAGE_COLLECTION = "deviceRecords";           // 後端資料庫的集合名稱
    const MAX_RECORDS_PER_USER = 500;

    function clone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    // 裝置健康資料改存後端的 deviceRecords 集合，讓使用者在手錶／手機同步的量測值
    // 能被教練端與營養師端看到。連不到後端時退回原本的 localStorage 行為。

    function loadRecords() {
        if (window.HealthDB) return window.HealthDB.get(STORAGE_COLLECTION);
        try {
            const records = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
            return Array.isArray(records) ? records : [];
        } catch (error) {
            return [];
        }
    }

    function saveRecords(records) {
        if (window.HealthDB) {
            window.HealthDB.replace(STORAGE_COLLECTION, records);
            return;
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    }

    function createRecordId() {
        if (window.crypto?.randomUUID) return `DHR-${window.crypto.randomUUID()}`;
        return `DHR-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }

    function normalizeRecord(record) {
        if (!record || typeof record !== "object") throw new TypeError("健康資料格式錯誤");
        if (!record.eventId || !record.userId || !record.deviceId || !record.dataType) {
            throw new TypeError("健康資料缺少必要欄位");
        }
        const timestamp = new Date().toISOString();
        return {
            recordId: record.recordId || createRecordId(),
            eventId: String(record.eventId),
            userId: String(record.userId),
            deviceId: String(record.deviceId),
            deviceName: String(record.deviceName || ""),
            dataType: String(record.dataType),
            value: record.value,
            unit: String(record.unit || ""),
            measuredAt: record.measuredAt || timestamp,
            syncedAt: record.syncedAt || timestamp,
            syncStatus: record.syncStatus || "同步成功",
            quality: record.quality || "正常",
            createdAt: record.createdAt || timestamp
        };
    }

    function enforceUserLimit(records, userId) {
        const userRecords = records
            .filter((record) => record.userId === userId)
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        if (userRecords.length <= MAX_RECORDS_PER_USER) return records;
        const keepIds = new Set(userRecords.slice(0, MAX_RECORDS_PER_USER).map((record) => record.recordId));
        return records.filter((record) => record.userId !== userId || keepIds.has(record.recordId));
    }

    const DeviceHealthService = {
        getAllRecords() {
            return clone(loadRecords());
        },

        getRecordsByUser(userId) {
            return clone(loadRecords().filter((record) => record.userId === String(userId)));
        },

        getLatestRecord(userId, dataType, deviceId) {
            const latest = loadRecords()
                .filter((record) => (!userId || record.userId === String(userId))
                    && (!dataType || record.dataType === dataType)
                    && (!deviceId || record.deviceId === String(deviceId)))
                .sort((a, b) => String(b.measuredAt || b.createdAt).localeCompare(String(a.measuredAt || a.createdAt)))[0];
            return latest ? clone(latest) : null;
        },

        addRecord(record) {
            return this.addRecords([record])[0] || null;
        },

        addRecords(inputRecords) {
            if (!Array.isArray(inputRecords)) throw new TypeError("健康資料必須為陣列");
            let records = loadRecords();
            const eventIds = new Set(records.map((record) => record.eventId));
            const added = [];
            const affectedUsers = new Set();

            inputRecords.forEach((input) => {
                const record = normalizeRecord(input);
                if (eventIds.has(record.eventId)) return;
                eventIds.add(record.eventId);
                records.push(record);
                added.push(record);
                affectedUsers.add(record.userId);
            });

            affectedUsers.forEach((userId) => {
                records = enforceUserLimit(records, userId);
            });
            if (added.length) saveRecords(records);
            return clone(added);
        },

        removeRecord(recordId) {
            const records = loadRecords();
            const filtered = records.filter((record) => record.recordId !== String(recordId));
            if (filtered.length === records.length) return false;
            saveRecords(filtered);
            return true;
        },

        clearRecordsByUser(userId) {
            const records = loadRecords();
            const filtered = records.filter((record) => record.userId !== String(userId));
            const removedCount = records.length - filtered.length;
            if (removedCount) saveRecords(filtered);
            return removedCount;
        },

        getSyncSummary(userId, deviceId) {
            const records = loadRecords().filter((record) =>
                (!userId || record.userId === String(userId))
                && (!deviceId || record.deviceId === String(deviceId)));
            const today = new Date().toISOString().slice(0, 10);
            const todayRecords = records.filter((record) => String(record.syncedAt || "").slice(0, 10) === today);
            const eventGroups = new Map();
            todayRecords.forEach((record) => {
                const syncEventId = record.eventId.split(":")[0];
                if (!eventGroups.has(syncEventId)) eventGroups.set(syncEventId, record.syncStatus);
            });
            const statuses = [...eventGroups.values()];
            const latest = records.sort((a, b) => String(b.syncedAt).localeCompare(String(a.syncedAt)))[0];
            return {
                todaySyncCount: eventGroups.size,
                successCount: statuses.filter((status) => status === "同步成功").length,
                failedCount: statuses.filter((status) => status !== "同步成功").length,
                totalRecordCount: records.length,
                latestSyncAt: latest?.syncedAt || null
            };
        }
    };

    window.DeviceHealthService = DeviceHealthService;
})();
