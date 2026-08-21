/* Role authorization and professional advice workflow.
 * This file intentionally extends the existing state store without replacing
 * the health, FHIR, AI, dashboard or authentication implementations.
 */
(function () {
    "use strict";

    const COACH_TYPES = ["運動", "步數", "心率", "睡眠", "體重"];
    const NUTRITION_TYPES = ["體重", "BMI", "飲水", "飲食", "血糖"];
    const ALL_TYPES = [...new Set([...COACH_TYPES, ...NUTRITION_TYPES])];
    const AUTH_STATUS = { pending: "待確認", active: "已生效", expired: "已過期", revoked: "已撤銷" };
    const ADVICE_STATUS = ["草稿", "已發布", "使用者已閱讀", "進行中", "已完成", "已退回", "已關閉"];
    const isoDate = () => new Date().toISOString().slice(0, 10);
    const stamp = () => typeof nowText === "function" ? nowText() : new Date().toISOString().slice(0, 16).replace("T", " ");
    const uid = (prefix) => `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const account = () => typeof currentAccount === "function" ? currentAccount() : null;
    const html = (value) => typeof escapeHTML === "function" ? escapeHTML(String(value ?? "")) : String(value ?? "").replace(/[&<>"']/g, "");
    const notifyToast = (message) => typeof showToast === "function" ? showToast(message) : alert(message);

    function persist() {
        if (typeof saveState === "function") saveState();
        else localStorage.setItem("ai_health_platform_login_state_v2", JSON.stringify(state));
    }

    function accountById(id) {
        return (state.accounts || []).find((item) => item.id === id);
    }

    function roleDataTypes(role) {
        return role === "coach" ? COACH_TYPES : role === "nutritionist" ? NUTRITION_TYPES : [];
    }

    function normalizedAuthorization(raw) {
        const statusMap = { "有效": "active", "已生效": "active", "待確認": "pending", "已過期": "expired", "已撤銷": "revoked" };
        const startDate = raw.startDate || String(raw.createdAt || isoDate()).slice(0, 10);
        const endDate = raw.endDate || (raw.expiredAt && !String(raw.expiredAt).includes("永久") ? String(raw.expiredAt).slice(0, 10) : "2099-12-31");
        const professional = accountById(raw.professionalId) ||
            (state.accounts || []).find((item) => item.role === raw.targetRole && (!raw.targetName || item.name === raw.targetName));
        return {
            ...raw,
            id: raw.id || uid("AUTH"),
            userId: raw.userId || raw.patientId,
            patientId: raw.patientId || raw.userId,
            professionalId: raw.professionalId || professional?.id || "",
            professionalRole: raw.professionalRole || raw.targetRole,
            targetRole: raw.targetRole || raw.professionalRole,
            dataTypes: Array.isArray(raw.dataTypes) ? raw.dataTypes : (raw.dataScopes || []),
            dataScopes: Array.isArray(raw.dataScopes) ? raw.dataScopes : (raw.dataTypes || []),
            startDate,
            endDate,
            status: statusMap[raw.status] || raw.status || "pending",
            purpose: raw.purpose || "健康管理與專業建議",
            createdAt: raw.createdAt || stamp(),
            updatedAt: raw.updatedAt || raw.createdAt || stamp(),
            revokedAt: raw.revokedAt || null,
            patientName: raw.patientName || accountById(raw.userId || raw.patientId)?.name || "",
            targetName: raw.targetName || professional?.name || ""
        };
    }

    const RolePermissionService = {
        isLoggedIn() {
            return Boolean(account() && state.role && state.role !== "guest");
        },
        isAuthorizationActive(raw, at = isoDate()) {
            const auth = normalizedAuthorization(raw);
            if (auth.status === "revoked" || auth.status === "pending" || auth.revokedAt) return false;
            if (auth.endDate < at) {
                if (raw.status !== "expired") raw.status = "expired";
                return false;
            }
            return auth.status === "active" && auth.startDate <= at;
        },
        authorizationFor(userId, professionalId, dataType) {
            return (state.authorizations || []).map(normalizedAuthorization).find((auth) =>
                auth.userId === userId &&
                auth.professionalId === professionalId &&
                this.isAuthorizationActive(auth) &&
                (!dataType || auth.dataTypes.includes(dataType))
            ) || null;
        },
        canViewDataType(actor, userId, dataType) {
            if (!actor) return false;
            if (actor.role === "user") return actor.id === userId;
            if (!["coach", "nutritionist"].includes(actor.role)) return false;
            if (!roleDataTypes(actor.role).includes(dataType)) return false;
            return Boolean(this.authorizationFor(userId, actor.id, dataType));
        },
        canAccessHealthRecord(actor, userId, requestedTypes = []) {
            if (!actor) return false;
            if (actor.role === "user") return actor.id === userId;
            return requestedTypes.length > 0 && requestedTypes.every((type) => this.canViewDataType(actor, userId, type));
        },
        getAuthorizedRecords(actor, userId, dataTypes) {
            const permitted = dataTypes.filter((type) => this.canViewDataType(actor, userId, type));
            if (!permitted.length) return [];
            return (state.healthRecords || []).filter((record) => record.accountId === userId).map((record) => {
                const result = { id: record.id, accountId: record.accountId, date: record.date };
                const fields = {
                    "運動": ["exercise", "exerciseType", "calories"],
                    "步數": ["steps"], "心率": ["heartRate"], "睡眠": ["sleep"],
                    "體重": ["weight"], "BMI": ["bmi"], "飲水": ["water"],
                    "飲食": ["diet"], "血糖": ["bloodGlucose"]
                };
                permitted.forEach((type) => (fields[type] || []).forEach((key) => { if (key in record) result[key] = record[key]; }));
                return result;
            });
        },
        canCreateProfessionalAdvice(actor, userId, kind) {
            if (!actor || !["coach", "nutritionist"].includes(actor.role) || actor.role !== kind) return false;
            return Boolean(this.authorizationFor(userId, actor.id));
        },
        canAdminister(actor) { return actor?.role === "admin"; }
    };

    const NotificationService = {
        create(recipientId, type, title, message, relatedId, relatedSection = "professional-advice-section") {
            state.notifications ||= [];
            const item = {
                id: uid("NOTI"), accountId: recipientId, recipientId, type, title, message,
                createdAt: stamp(), read: false, isRead: false, relatedId, sourceId: relatedId,
                relatedSection, level: type.includes("expired") || type.includes("revoked") ? "warning" : "info"
            };
            state.notifications.unshift(item);
            return item;
        },
        unreadCount(recipientId) {
            return (state.notifications || []).filter((item) =>
                (item.recipientId === recipientId || item.accountId === recipientId || item.accountId === "all") &&
                !(item.read ?? item.isRead)
            ).length;
        },
        markRead(id, recipientId) {
            const item = (state.notifications || []).find((n) => n.id === id);
            if (!item || ![item.recipientId, item.accountId, "all"].includes(recipientId)) return false;
            item.read = true; item.isRead = true; persist(); return true;
        }
    };

    const AuthorizationService = {
        listForUser(userId) {
            this.refreshStatuses();
            return (state.authorizations || []).map(normalizedAuthorization).filter((auth) => auth.userId === userId);
        },
        listForProfessional(professionalId) {
            this.refreshStatuses();
            return (state.authorizations || []).map(normalizedAuthorization).filter((auth) => auth.professionalId === professionalId);
        },
        create(input, actor = account()) {
            if (!actor || actor.role !== "user" || actor.id !== input.userId) throw new Error("只能為自己的資料建立授權");
            if (!["coach", "nutritionist"].includes(input.professionalRole)) throw new Error("授權角色不正確");
            const professional = accountById(input.professionalId);
            if (!professional || professional.role !== input.professionalRole) throw new Error("請選擇正確的專業人員");
            if (!input.startDate || !input.endDate || input.endDate < input.startDate) throw new Error("授權結束日期不可早於開始日期");
            const allowed = roleDataTypes(input.professionalRole);
            const dataTypes = [...new Set(input.dataTypes || [])].filter((type) => allowed.includes(type));
            if (!dataTypes.length) throw new Error("請至少選擇一項該角色可查看的資料");
            const duplicate = (state.authorizations || []).map(normalizedAuthorization).some((auth) =>
                auth.userId === input.userId && auth.professionalId === input.professionalId &&
                RolePermissionService.isAuthorizationActive(auth) &&
                [...auth.dataTypes].sort().join("|") === [...dataTypes].sort().join("|")
            );
            if (duplicate) throw new Error("不可建立完全重複的有效授權");
            const item = normalizedAuthorization({
                id: uid("AUTH"), userId: input.userId, professionalId: input.professionalId,
                professionalRole: input.professionalRole, dataTypes, startDate: input.startDate,
                endDate: input.endDate, status: input.startDate > isoDate() ? "pending" : "active",
                purpose: input.purpose || "", createdAt: stamp(), updatedAt: stamp(),
                patientName: actor.name, targetName: professional.name
            });
            state.authorizations.push(item);
            NotificationService.create(professional.id, "authorization-request", "新授權申請", `${actor.name} 授權您查看：${dataTypes.join("、")}`, item.id, "professional-workspace-section");
            NotificationService.create(actor.id, "authorization-active", item.status === "active" ? "授權已生效" : "授權待確認", `已建立給 ${professional.name} 的授權`, item.id, "authorization-management-section");
            persist(); return item;
        },
        update(id, patch, actor = account()) {
            const raw = (state.authorizations || []).find((item) => item.id === id);
            if (!raw) throw new Error("找不到授權");
            const auth = normalizedAuthorization(raw);
            if (actor?.role !== "user" || actor.id !== auth.userId) throw new Error("無權修改此授權");
            if (auth.status === "revoked") throw new Error("被撤銷的授權不可恢復，請重新建立");
            const endDate = patch.endDate || auth.endDate;
            const startDate = patch.startDate || auth.startDate;
            if (endDate < startDate) throw new Error("授權結束日期不可早於開始日期");
            const allowed = roleDataTypes(auth.professionalRole);
            const dataTypes = (patch.dataTypes || auth.dataTypes).filter((type) => allowed.includes(type));
            if (!dataTypes.length) throw new Error("授權範圍不可為空");
            Object.assign(raw, { dataTypes, dataScopes: dataTypes, startDate, endDate, expiredAt: endDate, purpose: patch.purpose ?? auth.purpose, updatedAt: stamp(), status: startDate > isoDate() ? "pending" : "active" });
            NotificationService.create(auth.professionalId, "authorization-updated", "授權範圍已更新", `${auth.patientName} 更新了授權範圍或期限`, auth.id, "professional-workspace-section");
            persist(); return normalizedAuthorization(raw);
        },
        revoke(id, actor = account()) {
            const raw = (state.authorizations || []).find((item) => item.id === id);
            const auth = raw && normalizedAuthorization(raw);
            if (!auth || actor?.role !== "user" || actor.id !== auth.userId) throw new Error("無權撤銷此授權");
            if (auth.status === "revoked") throw new Error("此授權已撤銷");
            Object.assign(raw, { status: "revoked", revokedAt: stamp(), updatedAt: stamp() });
            NotificationService.create(auth.professionalId, "authorization-revoked", "授權被撤銷", `${auth.patientName} 已撤銷資料授權`, auth.id, "professional-workspace-section");
            persist(); return true;
        },
        refreshStatuses() {
            let changed = false;
            (state.authorizations || []).forEach((raw) => {
                const auth = normalizedAuthorization(raw);
                if (auth.status !== "revoked" && auth.status !== "expired" && auth.endDate < isoDate()) {
                    raw.status = "expired"; changed = true;
                    if (!raw.expiryNotified) {
                        NotificationService.create(auth.userId, "authorization-expired", "授權已過期", `給 ${auth.targetName} 的授權已到期`, auth.id, "authorization-management-section");
                        NotificationService.create(auth.professionalId, "authorization-expired", "授權已過期", `${auth.patientName} 的資料授權已到期`, auth.id, "professional-workspace-section");
                        raw.expiryNotified = true;
                    }
                } else if (auth.status === "pending" && auth.startDate <= isoDate() && auth.endDate >= isoDate()) {
                    raw.status = "active"; changed = true;
                }
                const days = Math.ceil((new Date(auth.endDate) - new Date(isoDate())) / 86400000);
                if (auth.status === "active" && days >= 0 && days <= 7 && !raw.expiringNotified) {
                    NotificationService.create(auth.userId, "authorization-expiring", "授權即將到期", `給 ${auth.targetName} 的授權將於 ${auth.endDate} 到期`, auth.id, "authorization-management-section");
                    raw.expiringNotified = true; changed = true;
                }
            });
            if (changed) persist();
        }
    };

    const ProfessionalAdviceService = {
        list(filters = {}) {
            return (state.professionalAdvices || []).filter((item) =>
                (!filters.userId || item.userId === filters.userId) &&
                (!filters.professionalId || item.professionalId === filters.professionalId) &&
                (!filters.professionalRole || item.professionalRole === filters.professionalRole) &&
                (!filters.status || item.status === filters.status)
            ).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        },
        create(input, actor = account()) {
            if (!RolePermissionService.canCreateProfessionalAdvice(actor, input.userId, actor?.role)) throw new Error("只能對目前已授權給您的使用者發布建議");
            const item = {
                id: uid(actor.role === "coach" ? "CA" : "NA"), professionalId: actor.id,
                professionalRole: actor.role, userId: input.userId, title: input.title,
                content: input.content, planPeriod: input.planPeriod || "每週", goal: input.goal || "",
                exerciseType: input.exerciseType || "", frequency: input.frequency || "",
                duration: input.duration || "", intensity: input.intensity || "",
                mealType: input.mealType || "", calories: input.calories || "",
                waterGoal: input.waterGoal || "", precautions: input.precautions || "",
                status: input.status || "已發布", createdAt: stamp(), updatedAt: stamp(),
                interactions: []
            };
            if (!item.title?.trim() || !item.content?.trim()) throw new Error("請填寫建議標題與內容");
            state.professionalAdvices.push(item);
            if (item.status !== "草稿") {
                NotificationService.create(item.userId, actor.role === "coach" ? "coach-advice" : "nutrition-advice",
                    actor.role === "coach" ? "教練發布新建議" : "營養師發布新建議",
                    `${actor.name}：${item.title}`, item.id, "professional-advice-section");
            }
            persist(); return item;
        },
        userAction(id, action, payload, actor = account()) {
            const item = (state.professionalAdvices || []).find((advice) => advice.id === id);
            if (!item || actor?.role !== "user" || item.userId !== actor.id) throw new Error("只能回覆寄給自己的建議");
            const statusMap = { read: "使用者已閱讀", accept: "進行中", return: "已退回", complete: "已完成", reply: item.status };
            item.status = statusMap[action] || item.status;
            item.updatedAt = stamp();
            item.interactions ||= [];
            item.interactions.push({ id: uid("INT"), actorId: actor.id, actorRole: "user", action, content: payload.content || "", completion: payload.completion || "", executionDate: payload.executionDate || "", metrics: payload.metrics || "", createdAt: stamp() });
            NotificationService.create(item.professionalId, action === "complete" ? "advice-completed" : "advice-reply",
                action === "complete" ? "使用者完成建議" : "使用者回覆建議", `${actor.name} 回覆「${item.title}」`, item.id, "professional-workspace-section");
            persist(); return item;
        },
        professionalUpdate(id, payload, actor = account()) {
            const item = (state.professionalAdvices || []).find((advice) => advice.id === id);
            if (!item || item.professionalId !== actor?.id || !["coach", "nutritionist"].includes(actor.role)) throw new Error("無權更新此建議");
            item.interactions ||= [];
            item.interactions.push({ id: uid("INT"), actorId: actor.id, actorRole: actor.role, action: payload.close ? "close" : "supplement", content: payload.content || "", createdAt: stamp() });
            if (payload.close) item.status = "已關閉";
            if (payload.content) item.content = `${item.content}\n\n補充（${stamp()}）：${payload.content}`;
            item.updatedAt = stamp();
            NotificationService.create(item.userId, "advice-updated", "專業人員更新建議", `${actor.name} 更新了「${item.title}」`, item.id, "professional-advice-section");
            persist(); return item;
        }
    };

    const UserDirectoryService = {
        professionals(role) { return (state.accounts || []).filter((a) => a.role === role && a.status !== "disabled"); },
        authorizedUsers(professionalId) {
            const ids = AuthorizationService.listForProfessional(professionalId)
                .filter((auth) => RolePermissionService.isAuthorizationActive(auth)).map((auth) => auth.userId);
            return (state.accounts || []).filter((a) => a.role === "user" && ids.includes(a.id));
        }
    };

    function seedCollaborationData() {
        state.professionalAdvices ||= [];
        state.adviceReplies ||= [];
        const demoAccounts = [
            ["ACC-USER-002", "林怡君", "user02", "user"], ["ACC-USER-003", "陳志豪", "user03", "user"],
            ["ACC-COACH-002", "周教練", "coach02", "coach"], ["ACC-NUTRITION-002", "林營養師", "nutrition02", "nutritionist"]
        ];
        demoAccounts.forEach(([id, name, username, role]) => {
            if (!(state.accounts || []).some((a) => a.id === id || a.username === username)) {
                state.accounts.push({ id, name, username, email: `${username}@example.com`, password: "123456", role, status: "active", organization: "健康照護示範中心", createdAt: "2026-07-01 09:00" });
            }
        });
        const healthSeedUsers = (state.accounts || []).filter((a) => a.role === "user").slice(0, 3);
        healthSeedUsers.forEach((user, userIndex) => {
            if ((state.healthRecords || []).some((record) => record.accountId === user.id)) return;
            for (let day = 0; day < 7; day++) {
                const date = new Date("2026-07-15T00:00:00");
                date.setDate(date.getDate() + day);
                const weight = Number((64 + userIndex * 5 - day * 0.12).toFixed(1));
                const height = 165 + userIndex * 4;
                state.healthRecords.push({
                    id: `HR-COLLAB-${userIndex + 1}-${day + 1}`, accountId: user.id,
                    date: date.toISOString().slice(0, 10), systolic: 116 + userIndex * 4,
                    diastolic: 74 + userIndex * 2, weight, height,
                    bmi: Number((weight / ((height / 100) ** 2)).toFixed(1)),
                    heartRate: 68 + day + userIndex, steps: 6500 + day * 650 + userIndex * 400,
                    exercise: 25 + day * 4, sleep: Number((7.6 - day * 0.08).toFixed(1)),
                    water: 1600 + day * 100, diet: day % 2 ? "均衡餐盤" : "外食",
                    bloodGlucose: 88 + day + userIndex * 3, createdAt: `${date.toISOString().slice(0, 10)} 20:00`
                });
            }
        });
        if (!state.collaborationSeedVersion) {
            const users = (state.accounts || []).filter((a) => a.role === "user").slice(0, 3);
            const coaches = (state.accounts || []).filter((a) => a.role === "coach").slice(0, 2);
            const diets = (state.accounts || []).filter((a) => a.role === "nutritionist").slice(0, 2);
            const authSeeds = [
                [users[0], coaches[0], "coach", COACH_TYPES, "active", "2026-12-31"],
                [users[1], coaches[0], "coach", ["運動", "步數", "心率"], "active", "2026-11-30"],
                [users[2], coaches[1], "coach", ["睡眠", "體重"], "pending", "2026-10-31"],
                [users[0], diets[0], "nutritionist", NUTRITION_TYPES, "active", "2026-12-31"],
                [users[1], diets[1], "nutritionist", ["體重", "BMI", "飲水"], "expired", "2026-06-30"],
                [users[2], diets[0], "nutritionist", ["飲食", "血糖"], "revoked", "2026-12-31"]
            ];
            authSeeds.forEach(([user, pro, role, types, status, end], index) => {
                if (!user || !pro) return;
                state.authorizations.push(normalizedAuthorization({ id: `AUTH-DEMO-${index + 1}`, userId: user.id, professionalId: pro.id, professionalRole: role, dataTypes: types, startDate: "2026-06-01", endDate: end, status, purpose: "示範健康管理", patientName: user.name, targetName: pro.name, createdAt: `2026-06-${String(index + 1).padStart(2, "0")} 09:00`, revokedAt: status === "revoked" ? "2026-06-20 09:00" : null }));
            });
            const adviceSeeds = [];
            [coaches[0], coaches[1], diets[0], diets[1]].forEach((pro, pi) => {
                if (!pro) return;
                for (let i = 0; i < 4; i++) {
                    const user = users[i % users.length];
                    adviceSeeds.push({
                        id: `${pro.role === "coach" ? "CA" : "NA"}-DEMO-${pi}-${i}`, professionalId: pro.id,
                        professionalRole: pro.role, userId: user.id, title: pro.role === "coach" ? `第 ${i + 1} 週運動計畫` : `第 ${i + 1} 週飲食計畫`,
                        content: pro.role === "coach" ? "循序增加有氧與肌力活動，並依身體狀況調整。" : "維持均衡餐盤、足量飲水並記錄每日飲食。",
                        planPeriod: "每週", goal: pro.role === "coach" ? "每週運動 150 分鐘" : "每日飲水 2000 ml",
                        status: ["已發布", "使用者已閱讀", "進行中", "已完成"][i], createdAt: `2026-07-${String(10 + i).padStart(2, "0")} 10:00`, updatedAt: stamp(),
                        interactions: i > 1 ? [{ id: uid("INT"), actorId: user.id, actorRole: "user", action: "reply", content: "已開始執行，會持續回報。", completion: i === 3 ? "100" : "50", createdAt: stamp() }] : []
                    });
                }
            });
            state.professionalAdvices.push(...adviceSeeds);
            adviceSeeds.slice(0, 10).forEach((item) => NotificationService.create(item.userId, item.professionalRole === "coach" ? "coach-advice" : "nutrition-advice", "新的專業建議", item.title, item.id));
            state.collaborationSeedVersion = 1;
        }
        normalizeAuthorizationsInPlace();
        persist();
    }

    /**
     * 把舊格式授權（status: "有效"、只有 dataScopes）轉成協作模組使用的格式。
     * 從種子函式抽出來，是因為連線後端時種子資料由伺服器提供、不再前端產生，
     * 但這段正規化對「本次連線中新建立的授權」仍然必要。
     */
    function normalizeAuthorizationsInPlace() {
        state.authorizations = (state.authorizations || []).map(normalizedAuthorization);
    }

    function statusBadge(status) {
        const label = AUTH_STATUS[status] || status;
        return `<span class="collab-status ${html(status)}">${html(label)}</span>`;
    }

    function injectNavigation() {
        // 同 ensureSections()：導覽列容器已改名為 .nav-menu。
        const nav = document.querySelector(".nav-menu, .sidebar-nav");
        if (!nav || document.querySelector("[data-collaboration-nav]")) return;
        const role = state.role;
        const logout = nav.querySelector(".logout-button, [onclick*='logout']");
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.collaborationNav = "true";
        button.className = "nav-btn";
        if (role === "user") {
            button.dataset.section = "professional-advice-section";
            button.innerHTML = `<i class="bi bi-chat-square-heart-fill"></i> 專業建議`;
            button.onclick = () => showSection("professional-advice-section");
        } else if (["coach", "nutritionist"].includes(role)) {
            button.dataset.section = "professional-workspace-section";
            button.innerHTML = `<i class="bi bi-people-fill"></i> 專業工作區`;
            button.onclick = () => showSection("professional-workspace-section");
        } else if (role === "admin") {
            button.dataset.section = "collaboration-audit-section";
            button.innerHTML = `<i class="bi bi-shield-lock-fill"></i> 授權稽核`;
            button.onclick = () => showSection("collaboration-audit-section");
        }
        if (button.dataset.section) nav.insertBefore(button, logout || null);
    }

    function ensureSections() {
        // 版面在某次改版時從側邊欄換成上方導覽列，容器也從 .main-content
        // 改名為 .page-content —— 但這裡沒跟著改，於是整支協作模組
        // 每次都在這一行 return，四個角色頁全都渲染不出任何協作畫面。
        // 兩個名字都接受，舊版面也還能用。
        const main = document.querySelector(".page-content, .main-content");
        if (!main) return;
        const role = state.role;
        if (role === "user" && !document.getElementById("authorization-management-section")) {
            const section = document.createElement("section");
            section.id = "authorization-management-section"; section.className = "content-section";
            const share = document.getElementById("share-section");
            (share?.parentNode || main).insertBefore(section, share ? share.nextSibling : null);
        }
        const id = role === "user" ? "professional-advice-section" : ["coach", "nutritionist"].includes(role) ? "professional-workspace-section" : role === "admin" ? "collaboration-audit-section" : "";
        if (id && !document.getElementById(id)) {
            const section = document.createElement("section"); section.id = id; section.className = "content-section"; main.appendChild(section);
        }
        if (role === "user") {
            const share = document.getElementById("share-section");
            if (share && !share.querySelector(".collab-manager-link")) {
                share.insertAdjacentHTML("afterbegin", `<div class="collab-manager-link card"><strong>完整資料授權管理</strong><p>指定專業人員、日期、用途與資料範圍，並可撤銷或延長。</p><button class="primary-button" onclick="showSection('authorization-management-section')">開啟授權管理</button></div>`);
            }
        }
    }

    function renderAuthorizationManager() {
        const section = document.getElementById("authorization-management-section");
        const actor = account();
        if (!section || actor?.role !== "user") return;
        const records = AuthorizationService.listForUser(actor.id);
        section.innerHTML = `
            <div class="section-heading"><h2>資料授權管理</h2><p>授權會同時限制畫面與實際資料查詢；到期或撤銷後立即停止存取。</p></div>
            <div class="collab-two-column">
                <form class="card collab-form" onsubmit="return CollaborationUI.submitAuthorization(event)">
                    <h3>建立授權</h3>
                    <label>授權角色<select id="collab-auth-role" onchange="CollaborationUI.updateProfessionalOptions()"><option value="coach">教練</option><option value="nutritionist">營養師</option></select></label>
                    <label>專業人員<select id="collab-auth-professional"></select></label>
                    <fieldset><legend>可查看資料類型</legend><div id="collab-auth-types" class="scope-checkboxes"></div></fieldset>
                    <div class="collab-form-row"><label>開始日期<input id="collab-auth-start" type="date" value="${isoDate()}" required></label><label>結束日期<input id="collab-auth-end" type="date" value="${new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)}" required></label></div>
                    <label>授權用途或備註<textarea id="collab-auth-purpose" rows="3" placeholder="例如：每週運動計畫追蹤"></textarea></label>
                    <button class="primary-button" type="submit">建立授權</button>
                </form>
                <div><div class="collab-filter-row"><button class="secondary-button" onclick="CollaborationUI.setAuthFilter('current')">目前授權</button><button class="secondary-button" onclick="CollaborationUI.setAuthFilter('expired')">過期／撤銷</button><button class="secondary-button" onclick="CollaborationUI.setAuthFilter('all')">全部</button></div>
                <div class="collab-card-list">${records.filter((auth) => {
                    const f = state.collabAuthFilter || "current";
                    return f === "all" || (f === "current" ? ["active", "pending"].includes(auth.status) : ["expired", "revoked"].includes(auth.status));
                }).map((auth) => `<article class="card collab-auth-card">
                    <div class="collab-card-head"><div><h3>${html(auth.targetName)}</h3><small>${auth.professionalRole === "coach" ? "教練" : "營養師"} · ${html(auth.id)}</small></div>${statusBadge(auth.status)}</div>
                    <p>${auth.dataTypes.map((t) => `<span class="scope-badge">${html(t)}</span>`).join(" ")}</p>
                    <p>${html(auth.startDate)} ～ ${html(auth.endDate)}<br><small>${html(auth.purpose || "未填寫用途")}</small></p>
                    ${auth.status !== "revoked" ? `<div class="collab-actions"><button class="mini-button" onclick="CollaborationUI.editAuthorization('${html(auth.id)}')">修改／延長</button><button class="mini-button danger-mini" onclick="CollaborationUI.revokeAuthorization('${html(auth.id)}')">撤銷</button></div>` : ""}
                </article>`).join("") || `<div class="card empty">目前沒有符合條件的授權。</div>`}</div></div>
            </div>`;
        CollaborationUI.updateProfessionalOptions();
    }

    function adviceCard(item, userView) {
        const pro = accountById(item.professionalId);
        const user = accountById(item.userId);
        const interactions = item.interactions || [];
        return `<article class="card collab-advice-card">
            <div class="collab-card-head"><div><small>${item.professionalRole === "coach" ? "教練建議" : "營養建議"} · ${html(item.createdAt)}</small><h3>${html(item.title)}</h3></div><span class="collab-status active">${html(item.status)}</span></div>
            <p>${html(item.content).replace(/\n/g, "<br>")}</p>
            <div class="advice-meta"><span>對象：${html(user?.name || "")}</span><span>專業人員：${html(pro?.name || "")}</span><span>目標：${html(item.goal || "—")}</span></div>
            ${interactions.length ? `<details><summary>互動紀錄（${interactions.length}）</summary>${interactions.map((log) => `<div class="collab-interaction"><strong>${log.actorRole === "user" ? "使用者" : "專業人員"} · ${html(log.action)}</strong><p>${html(log.content || "—")}</p><small>${html(log.createdAt)} ${log.completion ? `· 完成度 ${html(log.completion)}%` : ""}</small></div>`).join("")}</details>` : ""}
            ${userView && !["已關閉"].includes(item.status) ? `<div class="collab-actions">
                <button class="mini-button" onclick="CollaborationUI.userAdviceAction('${html(item.id)}','read')">標記已閱讀</button>
                <button class="mini-button" onclick="CollaborationUI.userAdviceAction('${html(item.id)}','accept')">接受</button>
                <button class="mini-button" onclick="CollaborationUI.replyAdvice('${html(item.id)}')">回覆／回報</button>
                <button class="mini-button" onclick="CollaborationUI.userAdviceAction('${html(item.id)}','complete')">完成</button>
                <button class="mini-button danger-mini" onclick="CollaborationUI.userAdviceAction('${html(item.id)}','return')">退回</button>
            </div>` : ""}
            ${!userView ? `<div class="collab-actions"><button class="mini-button" onclick="CollaborationUI.supplementAdvice('${html(item.id)}')">補充說明</button><button class="mini-button" onclick="CollaborationUI.closeAdvice('${html(item.id)}')">關閉建議</button><button class="mini-button" onclick="CollaborationUI.followupAdvice('${html(item.id)}')">後續建議</button></div>` : ""}
        </article>`;
    }

    function renderUserAdvice() {
        const section = document.getElementById("professional-advice-section");
        const actor = account(); if (!section || actor?.role !== "user") return;
        const filter = state.collabAdviceFilter || {};
        const items = ProfessionalAdviceService.list({ userId: actor.id }).filter((item) =>
            (!filter.role || item.professionalRole === filter.role) && (!filter.status || item.status === filter.status) &&
            (!filter.date || String(item.createdAt).slice(0, 10) >= filter.date)
        );
        section.innerHTML = `<div class="section-heading"><h2>專業建議中心</h2><p>接收教練與營養師建議、回覆、回報完成度並保留完整歷程。</p></div>
            <div class="card collab-filter-bar">
                <select id="advice-filter-role"><option value="">全部專業角色</option><option value="coach">教練</option><option value="nutritionist">營養師</option></select>
                <select id="advice-filter-status"><option value="">全部狀態</option>${ADVICE_STATUS.map((s) => `<option>${s}</option>`).join("")}</select>
                <input id="advice-filter-date" type="date"><button class="secondary-button" onclick="CollaborationUI.applyAdviceFilter()">套用篩選</button>
            </div><div class="collab-card-list">${items.map((item) => adviceCard(item, true)).join("") || `<div class="card empty">目前沒有專業建議。</div>`}</div>`;
    }

    function renderProfessionalWorkspace() {
        const section = document.getElementById("professional-workspace-section");
        const actor = account(); if (!section || !["coach", "nutritionist"].includes(actor?.role)) return;
        const users = UserDirectoryService.authorizedUsers(actor.id);
        const selectedId = state.collabSelectedUserId && users.some((u) => u.id === state.collabSelectedUserId) ? state.collabSelectedUserId : users[0]?.id;
        state.collabSelectedUserId = selectedId;
        const selected = accountById(selectedId);
        const allowedTypes = roleDataTypes(actor.role).filter((type) => RolePermissionService.canViewDataType(actor, selectedId, type));
        const records = selectedId ? RolePermissionService.getAuthorizedRecords(actor, selectedId, allowedTypes) : [];
        const latest = records[records.length - 1] || {};
        const advice = ProfessionalAdviceService.list({ professionalId: actor.id }).filter((item) => !selectedId || item.userId === selectedId);
        section.innerHTML = `<div class="section-heading"><h2>${actor.role === "coach" ? "教練" : "營養師"}工作區</h2><p>所有會員資料均於查詢時再次檢查有效授權與資料類型。</p></div>
            <div class="card collab-filter-bar"><input id="collab-user-search" placeholder="搜尋會員姓名" oninput="CollaborationUI.searchMembers(this.value)"><select onchange="CollaborationUI.selectMember(this.value)">${users.map((u) => `<option value="${html(u.id)}" ${u.id === selectedId ? "selected" : ""}>${html(u.name)}</option>`).join("")}</select></div>
            <div class="collab-member-grid" id="collab-member-list">${users.map((u) => `<button class="card collab-member ${u.id === selectedId ? "selected" : ""}" data-name="${html(u.name)}" onclick="CollaborationUI.selectMember('${html(u.id)}')"><strong>${html(u.name)}</strong><small>${AuthorizationService.listForProfessional(actor.id).filter((a) => a.userId === u.id && RolePermissionService.isAuthorizationActive(a)).map((a) => a.dataTypes.join("、")).join("、")}</small></button>`).join("") || `<div class="card empty">目前沒有有效授權會員。</div>`}</div>
            ${selected ? `<div class="collab-two-column">
                <div><article class="card"><h3>${html(selected.name)}健康摘要</h3><div class="collab-metrics">${allowedTypes.map((type) => {
                    const map = { "運動": ["exercise", "分鐘"], "步數": ["steps", "步"], "心率": ["heartRate", "bpm"], "睡眠": ["sleep", "小時"], "體重": ["weight", "kg"], "BMI": ["bmi", ""], "飲水": ["water", "ml"], "飲食": ["diet", ""], "血糖": ["bloodGlucose", "mg/dL"] };
                    const [key, unit] = map[type]; return `<div><small>${type}</small><strong>${html(latest[key] ?? "—")} ${unit}</strong></div>`;
                }).join("")}</div><p class="muted">可查看範圍：${allowedTypes.join("、") || "無"} · 共 ${records.length} 筆授權紀錄</p>
                <details><summary>最近七筆趨勢</summary><div class="health-record-table-wrapper"><table><thead><tr><th>日期</th>${allowedTypes.map((t) => `<th>${html(t)}</th>`).join("")}</tr></thead><tbody>${records.slice(-7).reverse().map((record) => `<tr><td>${html(record.date)}</td>${allowedTypes.map((type) => {
                    const keyMap = { "運動": "exercise", "步數": "steps", "心率": "heartRate", "睡眠": "sleep", "體重": "weight", "BMI": "bmi", "飲水": "water", "飲食": "diet", "血糖": "bloodGlucose" };
                    return `<td>${html(record[keyMap[type]] ?? "—")}</td>`;
                }).join("")}</tr>`).join("")}</tbody></table></div></details></article>
                <form class="card collab-form" onsubmit="return CollaborationUI.submitAdvice(event)">
                    <h3>建立${actor.role === "coach" ? "運動" : "飲食"}建議</h3><input type="hidden" id="collab-advice-user" value="${html(selected.id)}">
                    <label>建議標題<input id="collab-advice-title" required></label><label>建議內容<textarea id="collab-advice-content" rows="4" required></textarea></label>
                    <div class="collab-form-row"><label>${actor.role === "coach" ? "運動類型" : "餐別"}<input id="collab-advice-category"></label><label>${actor.role === "coach" ? "頻率／時間／強度" : "熱量／飲水目標"}<input id="collab-advice-goal"></label></div>
                    <label>注意事項<textarea id="collab-advice-precautions" rows="2"></textarea></label><label>狀態<select id="collab-advice-status"><option>已發布</option><option>草稿</option></select></label>
                    <button class="primary-button">儲存建議</button>
                </form></div><div><h3>建議與回覆追蹤</h3>${advice.map((item) => adviceCard(item, false)).join("") || `<div class="card empty">尚無建議。</div>`}</div></div>` : ""}`;
    }

    function renderAdminAudit() {
        const section = document.getElementById("collaboration-audit-section");
        const actor = account(); if (!section || actor?.role !== "admin") return;
        AuthorizationService.refreshStatuses();
        section.innerHTML = `<div class="section-heading"><h2>角色、授權與系統稽核</h2><p>管理員可管理帳號、角色、授權狀態與紀錄，但不可修改健康數值或專業建議內容。</p></div>
            <div class="kpi-grid"><div class="card"><small>帳號</small><strong>${state.accounts.length}</strong></div><div class="card"><small>授權</small><strong>${state.authorizations.length}</strong></div><div class="card"><small>專業建議</small><strong>${state.professionalAdvices.length}</strong></div><div class="card"><small>通知</small><strong>${state.notifications.length}</strong></div></div>
            <div class="card health-record-table-wrapper"><table><thead><tr><th>授權 ID</th><th>使用者</th><th>專業人員</th><th>範圍</th><th>期限</th><th>狀態</th></tr></thead><tbody>${state.authorizations.map(normalizedAuthorization).map((a) => `<tr><td>${html(a.id)}</td><td>${html(a.patientName)}</td><td>${html(a.targetName)}</td><td>${html(a.dataTypes.join("、"))}</td><td>${html(a.startDate)}～${html(a.endDate)}</td><td>${statusBadge(a.status)}</td></tr>`).join("")}</tbody></table></div>`;
    }

    function updateDashboardAdvice() {
        if (state.role !== "user") return;
        const host = document.getElementById("user-dashboard-section");
        if (!host || host.querySelector(".collab-dashboard-advice")) return;
        const items = ProfessionalAdviceService.list({ userId: account()?.id }).filter((i) => !["草稿", "已關閉"].includes(i.status)).slice(0, 3);
        const panel = document.createElement("article"); panel.className = "card collab-dashboard-advice";
        panel.innerHTML = `<div class="collab-card-head"><div><h3>新的專業建議</h3><small>${items.filter((i) => i.status === "已發布").length} 筆待閱讀</small></div><button class="secondary-button" onclick="showSection('professional-advice-section')">查看全部</button></div>${items.map((i) => `<p><strong>${html(i.title)}</strong><br><small>${i.professionalRole === "coach" ? "教練" : "營養師"} · ${html(i.status)}</small></p>`).join("") || "<p>目前沒有新建議。</p>"}`;
        host.appendChild(panel);
    }

    function renderCollaboration() {
        if (!RolePermissionService.isLoggedIn()) return;
        AuthorizationService.refreshStatuses();
        injectNavigation(); ensureSections();
        renderAuthorizationManager(); renderUserAdvice(); renderProfessionalWorkspace(); renderAdminAudit(); updateDashboardAdvice();
        if (typeof updateNotificationBadge === "function") updateNotificationBadge();
    }

    const CollaborationUI = {
        updateProfessionalOptions() {
            const role = document.getElementById("collab-auth-role")?.value || "coach";
            const select = document.getElementById("collab-auth-professional");
            const types = document.getElementById("collab-auth-types");
            if (select) select.innerHTML = UserDirectoryService.professionals(role).map((p) => `<option value="${html(p.id)}">${html(p.name)} · ${html(p.organization || "")}</option>`).join("");
            if (types) types.innerHTML = roleDataTypes(role).map((t) => `<label><input type="checkbox" name="collab-type" value="${html(t)}"> ${html(t)}</label>`).join("");
        },
        submitAuthorization(event) {
            event.preventDefault();
            try {
                AuthorizationService.create({ userId: account().id, professionalRole: document.getElementById("collab-auth-role").value, professionalId: document.getElementById("collab-auth-professional").value, dataTypes: [...document.querySelectorAll('[name="collab-type"]:checked')].map((el) => el.value), startDate: document.getElementById("collab-auth-start").value, endDate: document.getElementById("collab-auth-end").value, purpose: document.getElementById("collab-auth-purpose").value });
                notifyToast("授權建立成功"); renderCollaboration();
            } catch (error) { notifyToast(error.message); }
            return false;
        },
        setAuthFilter(filter) { state.collabAuthFilter = filter; persist(); renderAuthorizationManager(); },
        revokeAuthorization(id) {
            if (!confirm("撤銷後不可恢復，確定撤銷此授權？")) return;
            try { AuthorizationService.revoke(id); notifyToast("授權已撤銷"); renderCollaboration(); } catch (e) { notifyToast(e.message); }
        },
        editAuthorization(id) {
            const auth = AuthorizationService.listForUser(account().id).find((a) => a.id === id); if (!auth) return;
            const endDate = prompt("新的結束日期（YYYY-MM-DD）", auth.endDate); if (!endDate) return;
            const scopeText = prompt(`授權範圍（以逗號分隔，可用：${roleDataTypes(auth.professionalRole).join("、")}）`, auth.dataTypes.join(","));
            if (scopeText === null) return;
            const dataTypes = scopeText.split(/[,，、]/).map((item) => item.trim()).filter(Boolean);
            const purpose = prompt("授權用途或備註", auth.purpose) ?? auth.purpose;
            try { AuthorizationService.update(id, { endDate, purpose, dataTypes }); notifyToast("授權已更新"); renderCollaboration(); } catch (e) { notifyToast(e.message); }
        },
        applyAdviceFilter() { state.collabAdviceFilter = { role: document.getElementById("advice-filter-role").value, status: document.getElementById("advice-filter-status").value, date: document.getElementById("advice-filter-date").value }; persist(); renderUserAdvice(); },
        selectMember(id) { state.collabSelectedUserId = id; persist(); renderProfessionalWorkspace(); },
        searchMembers(value) { document.querySelectorAll(".collab-member").forEach((el) => { el.hidden = !el.dataset.name.toLowerCase().includes(value.toLowerCase()); }); },
        submitAdvice(event) {
            event.preventDefault();
            try {
                const role = account().role;
                ProfessionalAdviceService.create({ userId: document.getElementById("collab-advice-user").value, title: document.getElementById("collab-advice-title").value, content: document.getElementById("collab-advice-content").value, exerciseType: role === "coach" ? document.getElementById("collab-advice-category").value : "", mealType: role === "nutritionist" ? document.getElementById("collab-advice-category").value : "", goal: document.getElementById("collab-advice-goal").value, precautions: document.getElementById("collab-advice-precautions").value, status: document.getElementById("collab-advice-status").value });
                notifyToast("建議已儲存並同步通知"); renderCollaboration();
            } catch (e) { notifyToast(e.message); }
            return false;
        },
        userAdviceAction(id, action) {
            try { ProfessionalAdviceService.userAction(id, action, {}); notifyToast("建議狀態已更新"); renderCollaboration(); } catch (e) { notifyToast(e.message); }
        },
        replyAdvice(id) {
            const content = prompt("回覆、執行心得或困難"); if (content === null) return;
            const completion = prompt("完成度（0-100）", "50") || "";
            const executionDate = prompt("執行日期（YYYY-MM-DD）", isoDate()) || "";
            const metrics = prompt("前後數值或紀錄（可留空）", "") || "";
            try { ProfessionalAdviceService.userAction(id, "reply", { content, completion, executionDate, metrics }); notifyToast("回覆已送出"); renderCollaboration(); } catch (e) { notifyToast(e.message); }
        },
        supplementAdvice(id) {
            const content = prompt("補充說明"); if (!content) return;
            try { ProfessionalAdviceService.professionalUpdate(id, { content }); notifyToast("建議已更新"); renderCollaboration(); } catch (e) { notifyToast(e.message); }
        },
        closeAdvice(id) { try { ProfessionalAdviceService.professionalUpdate(id, { close: true }); notifyToast("建議已關閉"); renderCollaboration(); } catch (e) { notifyToast(e.message); } },
        followupAdvice(id) {
            const old = (state.professionalAdvices || []).find((a) => a.id === id); if (!old) return;
            state.collabSelectedUserId = old.userId; renderProfessionalWorkspace();
            const title = document.getElementById("collab-advice-title"); if (title) title.value = `後續：${old.title}`;
            document.getElementById("collab-advice-title")?.focus();
        }
    };

    window.AuthorizationService = AuthorizationService;
    window.RolePermissionService = RolePermissionService;
    window.ProfessionalAdviceService = ProfessionalAdviceService;
    window.NotificationService = NotificationService;
    window.UserDirectoryService = UserDirectoryService;
    window.CollaborationUI = CollaborationUI;
    window.canAccessHealthRecord = (...args) => RolePermissionService.canAccessHealthRecord(...args);
    window.canViewDataType = (...args) => RolePermissionService.canViewDataType(...args);
    window.isAuthorizationActive = (...args) => RolePermissionService.isAuthorizationActive(...args);
    window.getAuthorizedRecords = (...args) => RolePermissionService.getAuthorizedRecords(...args);
    window.canCreateProfessionalAdvice = (...args) => RolePermissionService.canCreateProfessionalAdvice(...args);

    /**
     * 種子資料的歸屬：
     *   連線後端時 —— 由 server/seed-collaboration.js 統一產生，前端絕對不能再灌一次。
     *     原本這裡是在腳本解析當下就同步執行 seedCollaborationData()，會搶在
     *     伺服器資料回來之前，把明碼密碼帳號與亂數 id 的通知推上共用資料庫，
     *     每多一台裝置連線就多灌一批重複通知。
     *   離線時 —— 維持原本行為，在本機產生示範資料。
     */
    function bootstrapCollaboration(online) {
        if (online) {
            normalizeAuthorizationsInPlace();
            persist();
        } else {
            seedCollaborationData();
        }
        renderCollaboration();
    }

    if (window.HealthDB && window.HealthDB.ready) {
        // shared.js 比本檔先載入，它的 ready 處理器會先把伺服器資料寫回 state，
        // 因此這裡拿到的已經是最新資料。
        window.HealthDB.ready.then(bootstrapCollaboration);
    } else {
        bootstrapCollaboration(false);
    }

    const previousRenderAll = window.renderAll || renderAll;
    window.renderAll = renderAll = function collaborationRenderAll() {
        previousRenderAll();
        renderCollaboration();
    };
    window.addEventListener("DOMContentLoaded", renderCollaboration);
})();
