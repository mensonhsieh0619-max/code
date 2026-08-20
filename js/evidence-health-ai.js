/* Evidence-based health scoring.
 * Source of truth remains state.healthRecords/state.patient. FHIR resources are
 * generated as an in-memory analysis view, never persisted as duplicate records.
 */
(function () {
    "use strict";

    const METRICS = {
        bmi: { label: "BMI", max: 20, range: "18.5–24", unit: "", field: "bmi" },
        bloodPressure: { label: "血壓", max: 15, range: "< 130/80 mmHg", unit: "mmHg" },
        heartRate: { label: "心率", max: 15, range: "60–100 bpm", unit: "bpm", field: "heartRate" },
        temperature: { label: "體溫", max: 10, range: "36.0–37.5 °C", unit: "°C", field: "temperature" },
        sleep: { label: "睡眠", max: 15, range: "7–9 小時", unit: "小時", field: "sleep" },
        steps: { label: "步數", max: 10, range: "每日 8,000 步以上", unit: "步", field: "steps" },
        water: { label: "飲水量", max: 10, range: "每日 2,000 ml 以上", unit: "ml", field: "water" },
        exercise: { label: "運動時間", max: 5, range: "每日 30 分鐘以上", unit: "分鐘", field: "exercise" }
    };
    const LOINC = {
        bmi: "39156-5", weight: "29463-7", heartRate: "8867-4", temperature: "8310-5",
        steps: "41950-7", sleep: "93832-4", exercise: "55411-3", water: "8999-ai-water",
        systolic: "8480-6", diastolic: "8462-4"
    };
    const esc = (v) => typeof escapeHTML === "function" ? escapeHTML(String(v ?? "")) : String(v ?? "");
    const today = () => new Date().toISOString().slice(0, 10);
    const round = (n, d = 1) => Number(Number(n || 0).toFixed(d));
    const mean = (values) => values.length ? values.reduce((sum, n) => sum + Number(n || 0), 0) / values.length : 0;

    function analysisAccountId() {
        return typeof activeUserId === "function" ? activeUserId() : currentAccount()?.id;
    }

    function recordTemperature(record) {
        return Number(record.temperature ?? record.bodyTemperature ?? 36.5);
    }

    const EvidenceFHIRAdapter = {
        questionnaireResponse(accountId) {
            const patient = state.patient || {};
            const latest = (state.healthRecords || []).filter((r) => r.accountId === accountId).slice(-1)[0] || {};
            return {
                resourceType: "QuestionnaireResponse", id: `daily-lifestyle-${accountId}`,
                status: "completed", subject: { reference: `Patient/${accountId}` },
                authored: latest.date || today(),
                item: [
                    { linkId: "daily-step-goal", text: "每日步數目標", answer: [{ valueInteger: Number(patient.dailyStepGoal || 8000) }] },
                    { linkId: "weekly-exercise-goal", text: "每週運動目標", answer: [{ valueInteger: Number(patient.weeklyExerciseGoal || 150) }] },
                    { linkId: "stress", text: "壓力程度", answer: [{ valueInteger: Number(latest.stress || 3) }] },
                    { linkId: "diet", text: "飲食狀態", answer: [{ valueString: latest.diet || "未填寫" }] }
                ]
            };
        },
        observation(code, display, value, unit, date, accountId, recordId) {
            return {
                resourceType: "Observation", id: `${recordId}-${code}`, status: "final",
                code: { coding: [{ system: "http://loinc.org", code, display }] },
                subject: { reference: `Patient/${accountId}` }, effectiveDateTime: date,
                valueQuantity: { value: Number(value), unit }
            };
        },
        recordObservations(record) {
            const common = [record.date, record.accountId, record.id];
            const observations = [
                this.observation(LOINC.bmi, "Body mass index", record.bmi, "kg/m2", ...common),
                this.observation(LOINC.weight, "Body weight", record.weight, "kg", ...common),
                this.observation(LOINC.heartRate, "Heart rate", record.heartRate, "beats/min", ...common),
                this.observation(LOINC.temperature, "Body temperature", recordTemperature(record), "Cel", ...common),
                this.observation(LOINC.steps, "Number of steps", record.steps, "steps/day", ...common),
                this.observation(LOINC.sleep, "Sleep duration", record.sleep, "h", ...common),
                this.observation(LOINC.exercise, "Exercise duration", record.exercise, "min", ...common),
                this.observation(LOINC.water, "Daily water intake", record.water, "mL", ...common)
            ];
            observations.push({
                resourceType: "Observation", id: `${record.id}-bp`, status: "final",
                code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }] },
                subject: { reference: `Patient/${record.accountId}` }, effectiveDateTime: record.date,
                component: [
                    { code: { coding: [{ code: LOINC.systolic }] }, valueQuantity: { value: Number(record.systolic), unit: "mmHg" } },
                    { code: { coding: [{ code: LOINC.diastolic }] }, valueQuantity: { value: Number(record.diastolic), unit: "mmHg" } }
                ]
            });
            return observations;
        },
        context(accountId) {
            const baseBundle = previousGenerateFHIRBundle(accountId);
            const patient = (baseBundle.entry || []).map((e) => e.resource).find((r) => r?.resourceType === "Patient") ||
                { resourceType: "Patient", id: accountId };
            const records = (state.healthRecords || []).filter((r) => r.accountId === accountId)
                .sort((a, b) => String(a.date).localeCompare(String(b.date)));
            return {
                patient,
                questionnaireResponse: this.questionnaireResponse(accountId),
                observations: records.flatMap((record) => this.recordObservations(record)),
                records
            };
        }
    };

    function metricValueFromObservation(observations, recordId, metric) {
        if (metric === "bloodPressure") {
            const bp = observations.find((o) => o.id === `${recordId}-bp`);
            return {
                systolic: Number(bp?.component?.find((c) => c.code?.coding?.[0]?.code === LOINC.systolic)?.valueQuantity?.value),
                diastolic: Number(bp?.component?.find((c) => c.code?.coding?.[0]?.code === LOINC.diastolic)?.valueQuantity?.value)
            };
        }
        const code = LOINC[metric];
        return Number(observations.find((o) => o.id === `${recordId}-${code}`)?.valueQuantity?.value);
    }

    function scoreMetric(metric, value) {
        const max = METRICS[metric].max;
        if (metric === "bmi") {
            if (value >= 18.5 && value < 24) return [max, "BMI 位於健康範圍", "維持均衡飲食與規律活動。"];
            if ((value >= 17 && value < 18.5) || (value >= 24 && value < 27)) return [15, "BMI 略偏離健康範圍", "調整每日熱量與活動量，持續追蹤體重。"];
            return [8, value < 18.5 ? "BMI 過低" : "BMI 過高", "建議與醫療或營養專業人員討論體重管理。"];
        }
        if (metric === "bloodPressure") {
            const { systolic: s, diastolic: d } = value;
            if (s < 130 && d < 80) return [max, "血壓位於正常範圍", "維持低鹽飲食與規律量測。"];
            if (s < 140 && d < 90) return [10, "血壓偏高", "減少鈉攝取並於固定時段再次量測。"];
            return [4, "血壓達異常範圍", "若持續偏高或伴隨不適，請儘快諮詢醫療人員。"];
        }
        if (metric === "heartRate") {
            if (value >= 60 && value <= 100) return [max, "靜息心率位於正常範圍", "維持規律有氧活動。"];
            if (value >= 50 && value <= 110) return [10, "心率略偏離一般範圍", "休息後重新量測並觀察變化。"];
            return [5, "心率明顯異常", "若持續異常或有不適，請諮詢醫療人員。"];
        }
        if (metric === "temperature") {
            if (value >= 36 && value <= 37.5) return [max, "體溫位於正常範圍", "維持正常作息與補充水分。"];
            if (value >= 35.5 && value < 38) return [6, "體溫稍微異常", "休息後重新測量體溫。"];
            return [2, "體溫明顯異常", "持續發燒、低溫或不適時請儘快就醫。"];
        }
        if (metric === "sleep") {
            if (value >= 7 && value <= 9) return [max, "睡眠時數充足", "維持固定睡眠時間。"];
            if (value >= 6 && value <= 10) return [10, "睡眠時數稍偏離建議", "逐步調整就寢時間，睡前減少螢幕刺激。"];
            return [5, "睡眠明顯不足或過長", "優先建立固定作息；持續異常可尋求專業評估。"];
        }
        if (metric === "steps") {
            if (value >= 8000) return [max, "今日步數達標", "維持日常活動量。"];
            if (value >= 5000) return [7, "步數尚未達 8,000 步", `今日可再增加 ${Math.max(0, 8000 - value).toLocaleString()} 步。`];
            return [3, "步數明顯不足", "每坐一小時起身活動，分段增加步行。"];
        }
        if (metric === "water") {
            if (value >= 2000) return [max, "飲水量達建議值", "維持分次補充水分。"];
            if (value >= 1500) return [7, "飲水量稍低", `今日可再補充 ${2000 - value} ml。`];
            return [3, "飲水量不足", "設定定時飲水提醒並分次補水。"];
        }
        if (metric === "exercise") {
            if (value >= 30) return [max, "今日運動時間達標", "維持有氧與肌力活動。"];
            if (value >= 15) return [3, "運動時間略少", `今日可再活動 ${30 - value} 分鐘。`];
            return [1, "運動時間不足", "從 10 分鐘快走開始，逐步增加活動量。"];
        }
        return [0, "資料不足", "請補充健康資料。"];
    }

    function statusFor(metric, value) {
        const [score] = scoreMetric(metric, value);
        const ratio = score / METRICS[metric].max;
        return ratio >= .8 ? "正常" : ratio >= .5 ? "注意" : "異常";
    }

    function periodRecords(records, days) {
        if (!records.length || days === Infinity) return records.slice();
        const end = new Date(records[records.length - 1].date);
        const start = new Date(end); start.setDate(start.getDate() - days + 1);
        return records.filter((record) => new Date(record.date) >= start && new Date(record.date) <= end);
    }

    function getNumeric(record, metric) {
        if (metric === "bloodPressure") return Number(record.systolic);
        if (metric === "temperature") return recordTemperature(record);
        return Number(record[METRICS[metric]?.field] || 0);
    }

    function trendFor(records, metric) {
        const values = records.map((r) => getNumeric(r, metric)).filter(Number.isFinite);
        if (!values.length) return { average: 0, min: 0, max: 0, change: 0, direction: "穩定", outcome: "資料不足" };
        const split = Math.max(1, Math.floor(values.length / 2));
        const early = mean(values.slice(0, split)), late = mean(values.slice(split));
        const change = late - early;
        const threshold = metric === "steps" ? 300 : metric === "water" ? 100 : metric === "exercise" ? 3 : .2;
        const direction = Math.abs(change) < threshold ? "穩定" : change > 0 ? "上升" : "下降";
        const desirableUp = ["steps", "water", "exercise", "sleep"].includes(metric);
        let outcome = "無明顯變化";
        if (direction !== "穩定") {
            if (metric === "bmi" || metric === "bloodPressure" || metric === "heartRate" || metric === "temperature") {
                const latestStatus = statusFor(metric, metric === "bloodPressure" ? { systolic: records.at(-1).systolic, diastolic: records.at(-1).diastolic } : getNumeric(records.at(-1), metric));
                outcome = latestStatus === "正常" ? "改善" : "需持續觀察";
            } else outcome = (direction === "上升") === desirableUp ? "改善" : "惡化";
        }
        return { average: round(mean(values)), min: round(Math.min(...values)), max: round(Math.max(...values)), change: round(change), direction, outcome };
    }

    function buildAnomalies(records, details) {
        const anomalies = [];
        records.slice(-30).forEach((record) => {
            details.forEach((detail) => {
                const value = detail.key === "bloodPressure" ? { systolic: record.systolic, diastolic: record.diastolic } : getNumeric(record, detail.key);
                const status = statusFor(detail.key, value);
                if (status === "正常") return;
                const [, reason, advice] = scoreMetric(detail.key, value);
                anomalies.push({ metric: detail.label, reason, severity: status, date: record.date, advice });
            });
        });
        return anomalies.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 12);
    }

    const HealthScoreService = {
        analyze(accountId = analysisAccountId()) {
            const context = EvidenceFHIRAdapter.context(accountId);
            const records = context.records;
            const latest = records.at(-1);
            if (!latest) return { score: "--", riskLevel: "尚無資料", details: [], anomalies: [], periods: {}, records, context };
            const details = Object.entries(METRICS).map(([key, config]) => {
                const current = metricValueFromObservation(context.observations, latest.id, key);
                const [score, reason, advice] = scoreMetric(key, current);
                const display = key === "bloodPressure" ? `${current.systolic}/${current.diastolic} mmHg` : `${round(current)} ${config.unit}`.trim();
                return { key, ...config, score, reason, advice, current, display, status: statusFor(key, current) };
            });
            const score = details.reduce((sum, item) => sum + item.score, 0);
            const periods = {};
            [[7, "days7"], [30, "days30"], [90, "days90"], [Infinity, "all"]].forEach(([days, key]) => {
                const subset = periodRecords(records, days);
                periods[key] = { count: subset.length, metrics: Object.keys(METRICS).reduce((obj, metric) => ({ ...obj, [metric]: trendFor(subset, metric) }), {}) };
            });
            return {
                score, riskLevel: score >= 85 ? "低風險" : score >= 65 ? "中風險" : "高風險",
                details, anomalies: buildAnomalies(records, details), periods, records, latest, context,
                questionnaire: context.questionnaireResponse
            };
        }
    };

    function dynamicAdvice(result) {
        if (!result.latest) return { diet: "請先新增健康資料。", exercise: "請先新增健康資料。", sleep: "請先新增健康資料。", water: "請先新增健康資料。", weight: "請先新增健康資料。" };
        const l = result.latest, week = result.periods.days7.metrics;
        const bmi = Number(l.bmi), weeklyExercise = periodRecords(result.records, 7).reduce((s, r) => s + Number(r.exercise || 0), 0);
        const answers = Object.fromEntries((result.questionnaire?.item || []).map((item) => [item.linkId, item.answer?.[0]?.valueInteger ?? item.answer?.[0]?.valueString]));
        const exerciseGoal = Number(answers["weekly-exercise-goal"] || 150);
        return {
            diet: bmi >= 24 || Number(l.systolic) >= 130 ? `目前 BMI ${round(bmi)}、血壓 ${l.systolic}/${l.diastolic}，建議每餐增加蔬菜比例並減少高鈉與精緻食品。` : `目前 BMI ${round(bmi)} 位於合理範圍，維持均衡餐盤與足量蛋白質。`,
            exercise: weeklyExercise < exerciseGoal ? `近 7 天運動 ${weeklyExercise} 分鐘，距 QuestionnaireResponse 設定的每週 ${exerciseGoal} 分鐘目標尚差 ${exerciseGoal - weeklyExercise} 分鐘；可分 ${Math.ceil((exerciseGoal - weeklyExercise) / 30)} 次完成。` : `近 7 天運動 ${weeklyExercise} 分鐘已達個人目標，加入每週 2 次肌力活動以維持進步。`,
            sleep: l.sleep < 7 ? `昨晚睡眠 ${l.sleep} 小時，近 7 天平均 ${week.sleep.average} 小時；建議將上床時間提前 30 分鐘。` : `近 7 天平均睡眠 ${week.sleep.average} 小時，維持固定起床與就寢時間。`,
            water: l.water < 2000 ? `今日飲水 ${l.water} ml，仍需約 ${2000 - l.water} ml，建議分 ${Math.ceil((2000 - l.water) / 250)} 次補充。` : `今日飲水 ${l.water} ml 已達目標，活動或炎熱環境可依需求額外補充。`,
            weight: bmi >= 24 ? `目前體重 ${l.weight} kg、BMI ${round(bmi)}；以每週緩慢下降 0.25–0.5 kg 為較穩健目標。` : bmi < 18.5 ? `目前 BMI ${round(bmi)} 偏低，建議增加營養密度並與營養專業人員討論。` : `目前體重 ${l.weight} kg、BMI ${round(bmi)}，近 30 天趨勢為${result.periods.days30.metrics.bmi.direction}，建議維持。`
        };
    }

    function compatibilityAnalysis(accountId) {
        const result = HealthScoreService.analyze(accountId);
        if (!result.latest) return { score: "--", riskLevel: "尚無資料", riskTags: [], summary: "請先新增健康資料。", dietAdvice: "請先新增健康資料。", exerciseAdvice: "請先新增健康資料。", sleepAdvice: "請先新增健康資料。", waterAdvice: "請先新增健康資料。", medicalAdvice: "請先新增健康資料。", lifestyleAdvice: "請先新增健康資料。", weeklyExercise: 0, trendStats: {}, kpis: [], radar: [], timeline: [] };
        const advice = dynamicAdvice(result);
        const weekRecords = periodRecords(result.records, 7);
        const weeklyExercise = weekRecords.reduce((s, r) => s + Number(r.exercise || 0), 0);
        const p7 = result.periods.days7.metrics, p30 = result.periods.days30.metrics;
        return {
            ...result, score: result.score, riskLevel: result.riskLevel,
            riskTags: [...new Set(result.anomalies.map((a) => a.reason))],
            summary: `近 7 天平均心率 ${p7.heartRate.average} bpm（${p7.heartRate.direction}，${p7.heartRate.outcome}）；近 30 天睡眠平均 ${p30.sleep.average} 小時（${p30.sleep.direction}，${p30.sleep.outcome}）；血壓近 7 天為${p7.bloodPressure.direction}。`,
            dietAdvice: advice.diet, exerciseAdvice: advice.exercise, sleepAdvice: advice.sleep,
            waterAdvice: advice.water, medicalAdvice: result.anomalies.some((a) => a.severity === "異常") ? "目前有異常指標；若數值持續或伴隨不適，請諮詢醫療專業人員。" : "目前沒有需要立即處理的重大異常，請持續量測。",
            lifestyleAdvice: advice.weight, weightAdvice: advice.weight, weeklyExercise,
            trendStats: { averageBMI: p7.bmi.average, averageBloodPressure: `${p7.bloodPressure.average}/${round(mean(weekRecords.map(r => r.diastolic)))} mmHg`, averageHeartRate: p7.heartRate.average, averageSteps: Math.round(p7.steps.average).toLocaleString(), averageSleep: p7.sleep.average, totalExerciseMinutes: weeklyExercise, abnormalCount: result.anomalies.length },
            kpis: result.details.slice(0, 6).map((d) => ({ icon: d.label, label: d.label, value: d.display, status: { label: d.status, className: d.status === "正常" ? "good" : d.status === "注意" ? "warning" : "danger" } })),
            radar: result.details.slice(0, 6).map((d) => Math.round(d.score / d.max * 100)),
            timeline: result.details.filter((d) => d.status !== "正常").slice(0, 4).map((d) => ({ time: "今日", text: d.advice }))
        };
    }

    function periodTable(result) {
        const periods = [["近 7 天", result.periods.days7], ["近 30 天", result.periods.days30], ["近 90 天", result.periods.days90], ["全部資料", result.periods.all]];
        return `<div class="health-record-table-wrapper"><table class="evidence-trend-table"><thead><tr><th>期間</th><th>指標</th><th>平均</th><th>最小 / 最大</th><th>趨勢</th><th>判斷</th></tr></thead><tbody>${periods.flatMap(([label, period]) =>
            Object.entries(period.metrics).map(([key, trend]) => `<tr><td>${label}</td><td>${METRICS[key].label}</td><td>${trend.average}</td><td>${trend.min} / ${trend.max}</td><td><span class="trend-direction">${trend.direction}</span> ${trend.change > 0 ? "+" : ""}${trend.change}</td><td>${trend.outcome}</td></tr>`)
        ).join("")}</tbody></table></div>`;
    }

    function renderEvidencePanel() {
        if (state.role !== "user") return;
        const host = document.getElementById("ai-health-panel");
        if (!host) return;
        let panel = document.getElementById("evidence-health-analysis");
        if (!panel) {
            panel = document.createElement("div"); panel.id = "evidence-health-analysis"; panel.className = "evidence-health-analysis"; host.appendChild(panel);
        }
        const result = HealthScoreService.analyze();
        if (!result.latest) { panel.innerHTML = ""; return; }
        const advice = dynamicAdvice(result);
        panel.innerHTML = `
            <article class="card"><div class="section-heading"><h3>Health Score 評分依據</h3><p>資料來源：FHIR Patient、${result.context.observations.length} 筆 Observation 與 QuestionnaireResponse。</p></div>
            <div class="score-detail-grid">${result.details.map((d) => `<div class="score-detail-card ${d.status}"><div><strong>${d.label}</strong><b>${d.score}/${d.max}</b></div><p>目前：${esc(d.display)}</p><p>正常範圍：${esc(d.range)}</p><p>${esc(d.reason)}</p><small>${esc(d.advice)}</small></div>`).join("")}</div></article>
            <article class="card"><h3>多期間健康趨勢</h3>${periodTable(result)}</article>
            <article class="card"><h3>異常偵測</h3><div class="anomaly-list">${result.anomalies.map((a) => `<div class="anomaly-item ${a.severity}"><span>${a.severity}</span><div><strong>${esc(a.metric)}：${esc(a.reason)}</strong><p>${esc(a.advice)}</p><small>發生日期：${esc(a.date)}</small></div></div>`).join("") || `<div class="anomaly-item 正常"><span>正常</span><div><strong>目前沒有異常指標</strong><p>請持續維持並定期記錄。</p></div></div>`}</div></article>
            <article class="card"><h3>依資料產生的個人建議</h3><div class="dynamic-advice-grid"><div><strong>運動</strong><p>${esc(advice.exercise)}</p></div><div><strong>飲食</strong><p>${esc(advice.diet)}</p></div><div><strong>睡眠</strong><p>${esc(advice.sleep)}</p></div><div><strong>飲水</strong><p>${esc(advice.water)}</p></div><div><strong>體重</strong><p>${esc(advice.weight)}</p></div></div></article>`;
    }

    function renderEvidenceDashboard() {
        if (state.role !== "user") return;
        const host = document.getElementById("user-dashboard-section");
        if (!host) return;
        let panel = document.getElementById("evidence-dashboard-summary");
        if (!panel) { panel = document.createElement("div"); panel.id = "evidence-dashboard-summary"; panel.className = "evidence-dashboard-summary"; host.querySelector(".role-hero")?.after(panel); }
        const result = HealthScoreService.analyze();
        if (!result.latest) { panel.innerHTML = ""; return; }
        const advice = dynamicAdvice(result);
        const month = result.periods.days30.metrics;
        panel.innerHTML = `<div class="kpi-grid evidence-dashboard-cards">
            <article class="card"><small>今日健康分數</small><strong>${result.score}<span>/100</span></strong></article>
            <article class="card"><small>風險等級</small><strong>${esc(result.riskLevel)}</strong></article>
            <article class="card"><small>今日建議</small><p>${esc(result.details.find((d) => d.status !== "正常")?.advice || "維持目前健康習慣。")}</p></article>
            <article class="card"><small>本週改善</small><p>${esc(result.periods.days7.metrics.sleep.outcome)} · 睡眠${esc(result.periods.days7.metrics.sleep.direction)}</p></article>
            <article class="card"><small>本月改善</small><p>體重/BMI ${esc(month.bmi.direction)} · ${esc(month.bmi.outcome)}</p></article>
        </div><article class="card daily-health-summary"><h3>每日健康摘要</h3><strong class="daily-score">${result.score}</strong>${result.details.map((d) => `<p>${d.status === "正常" ? "✓" : "⚠"} ${esc(d.label)}：${esc(d.reason)}</p>`).join("")}</article>`;
    }

    function evaluateEvidenceNotifications(result) {
        if (state.role !== "user" || !result.latest || typeof addNotification !== "function") return;
        const accountId = analysisAccountId(), source = result.latest.id || result.latest.date;
        const scoredRecords = result.records.slice(-2).map((record) => {
            const partial = { ...state, healthRecords: [record] };
            return record;
        });
        const previous = scoredRecords.length > 1 ? scoreFromRecord(scoredRecords[0]) : null;
        if (previous !== null && result.score !== previous) {
            addNotification(result.score > previous ? "健康分數提升" : "健康分數下降", `健康分數由 ${previous} 變為 ${result.score}。`, "health", result.score > previous ? "success" : "warning", "ai-health-section", `${source}:evidence-score`);
        }
        result.anomalies.filter((a) => a.date === result.latest.date).slice(0, 4).forEach((a) => {
            addNotification(`${a.metric}${a.reason.includes("不足") ? "不足" : "異常提醒"}`, `${a.reason}：${a.advice}`, "health", a.severity === "異常" ? "warning" : "info", "ai-health-section", `${source}:evidence:${a.metric}`);
        });
        const signature = result.details.map((d) => `${d.key}:${d.status}`).join("|");
        if (state.lastEvidenceAdviceSignature && state.lastEvidenceAdviceSignature !== signature) addNotification("健康建議更新", "已依最新 Observation 更新個人健康建議。", "ai", "info", "ai-health-section", `${source}:advice-updated`);
        state.lastEvidenceAdviceSignature = signature;
        if (typeof saveState === "function") saveState();
    }

    function scoreFromRecord(record) {
        return Object.keys(METRICS).reduce((sum, key) => {
            const value = key === "bloodPressure" ? { systolic: Number(record.systolic), diastolic: Number(record.diastolic) } : key === "temperature" ? recordTemperature(record) : Number(record[METRICS[key].field] || 0);
            return sum + scoreMetric(key, value)[0];
        }, 0);
    }

    function ensureTemperatureInput() {
        const heart = document.getElementById("health-heart-rate");
        if (!heart || document.getElementById("health-temperature")) return;
        const group = document.createElement("div"); group.className = "form-group";
        group.innerHTML = `<label for="health-temperature">體溫 °C</label><input id="health-temperature" type="number" min="34" max="43" step="0.1" value="36.5" required>`;
        heart.closest(".health-form-grid")?.appendChild(group);
    }

    const previousGenerateFHIRBundle = window.generateFHIRBundle || generateFHIRBundle;
    window.generateFHIRBundle = generateFHIRBundle = function evidenceFHIRBundle(accountId = analysisAccountId()) {
        const bundle = previousGenerateFHIRBundle(accountId);
        const records = (state.healthRecords || []).filter((r) => r.accountId === accountId);
        const latest = records.at(-1);
        if (latest && !(bundle.entry || []).some((e) => e.resource?.code?.coding?.some((c) => c.code === LOINC.temperature))) {
            bundle.entry.push({ resource: EvidenceFHIRAdapter.recordObservations(latest).find((o) => o.code?.coding?.[0]?.code === LOINC.temperature) });
        }
        if (!(bundle.entry || []).some((e) => e.resource?.resourceType === "QuestionnaireResponse")) bundle.entry.push({ resource: EvidenceFHIRAdapter.questionnaireResponse(accountId) });
        return bundle;
    };

    window.HealthScoreService = HealthScoreService;
    window.EvidenceFHIRAdapter = EvidenceFHIRAdapter;
    window.runAIAnalysis = runAIAnalysis = compatibilityAnalysis;

    const previousRenderAIAnalysis = window.renderAIAnalysis || renderAIAnalysis;
    window.renderAIAnalysis = renderAIAnalysis = function evidenceRenderAIAnalysis() {
        previousRenderAIAnalysis();
        renderEvidencePanel();
    };

    const previousSubmitHealthData = window.submitHealthData || submitHealthData;
    window.submitHealthData = submitHealthData = function evidenceSubmitHealthData(event) {
        const temperature = Number(document.getElementById("health-temperature")?.value || 36.5);
        const before = (state.healthRecords || []).length;
        previousSubmitHealthData(event);
        if ((state.healthRecords || []).length > before) {
            const latest = state.healthRecords.at(-1); latest.temperature = temperature; latest.bodyTemperature = temperature;
            if (typeof saveState === "function") saveState();
            if (typeof renderAll === "function") renderAll();
        }
    };

    const previousRenderAll = window.renderAll || renderAll;
    window.renderAll = renderAll = function evidenceRenderAll() {
        previousRenderAll();
        ensureTemperatureInput();
        renderEvidencePanel();
        renderEvidenceDashboard();
        evaluateEvidenceNotifications(HealthScoreService.analyze());
    };
    window.addEventListener("DOMContentLoaded", () => {
        ensureTemperatureInput(); renderEvidencePanel(); renderEvidenceDashboard();
    });
})();
