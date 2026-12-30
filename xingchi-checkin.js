/* 星驰 API daily check-in for Surge. No remote dependencies.
 * Each local account slot keeps its credentials, metadata and state independently.
 * account=1 selects the capture slot only; scheduled and status runs process all slots.
 * Source: xingchiapi.com/assets/DashboardView-BDcoH9v5.js and AppLayout.vue_vue_type_script_setup_true_lang-b-as8AzG.js
 * Never creates device fingerprints or solves access challenges. Server state is authoritative.
 * Arguments: mode=status (GET only), mode=reset (clear all local Xingchi accounts).
 */
(function () {
  "use strict";
  const TITLE = "星驰 API 每日签到";
  const PAGE = "https://xingchiapi.com/dashboard";
  const API = "https://xingchiapi.com/api/v1/user/checkin";
  const AUTH = "xingchi_checkin_auth_v1";
  const STATE = "xingchi_checkin_state_v1";
  const LOCK = "xingchi_checkin_lock_v1";
  const ACCOUNTS = "xingchi_checkin_accounts_v2";
  const pattern = /^https:\/\/xingchiapi\.com(?::443)?\/api\/v1\/user\/checkin(?:\?[^#]*)?$/i;
  const accountPattern = /^[A-Za-z0-9_\-\u3400-\u9fff]{1,32}$/;
  let completed = false;
  let lockId = "";

  function log(text) { console.log("[星驰 API] " + text); }
  function label(entry) { return "账号 " + entry.name; }
  function notify(subtitle, text) {
    $notification.post(TITLE, subtitle, text, { url: PAGE });
  }
  function read(key) {
    try { return JSON.parse($persistentStore.read(key) || "null"); }
    catch (_) { return null; }
  }
  function write(key, value) {
    if (!$persistentStore.write(value === null ? null : JSON.stringify(value), key)) {
      throw { kind: "storage" };
    }
  }
  function readData() {
    const raw = $persistentStore.read(ACCOUNTS);
    if (raw === null || raw === undefined || raw === "") return null;
    let data;
    try { data = JSON.parse(raw); } catch (_) { throw { kind: "storage" }; }
    if (!data || data.version !== 2 || !Array.isArray(data.accounts) ||
        !data.notices || typeof data.notices !== "object" || Array.isArray(data.notices)) throw { kind: "storage" };
    const names = new Set();
    for (const entry of data.accounts) {
      if (!entry || !accountPattern.test(entry.name || "") || names.has(entry.name) ||
          !entry.auth || typeof entry.auth.id !== "string" || !entry.auth.id) throw { kind: "storage" };
      names.add(entry.name);
    }
    return data;
  }
  function stateFor(entry) {
    const state = entry.state;
    return state && typeof state === "object" && !Array.isArray(state) && state.authId === entry.auth.id
      ? state : { authId: entry.auth.id, notices: {} };
  }
  function loadData() {
    const existing = readData();
    if (existing) return existing;
    const auth = read(AUTH), state = read(STATE);
    const data = { version: 2, accounts: [], notices: {} };
    if (auth && typeof auth.id === "string" && auth.id) {
      const entry = { name: "1", auth, state };
      entry.state = stateFor(entry);
      data.accounts.push(entry);
    } else if (state && state.authId === "" && state.notices && typeof state.notices === "object") {
      data.notices = state.notices;
    }
    // Commit the new collection before removing any legacy credential or state.
    write(ACCOUNTS, data);
    write(AUTH, null);
    write(STATE, null);
    return data;
  }
  function current(entry) {
    const data = readData();
    return data && data.accounts.find(item => item.name === entry.name &&
      item.auth.id === entry.auth.id && item.auth.authorization === entry.auth.authorization);
  }
  function mergeNotices(previous, incoming) {
    const notices = { ...previous };
    for (const kind of Object.keys(incoming || {})) {
      const date = incoming[kind];
      if (typeof notices[kind] !== "string" || date > notices[kind]) notices[kind] = date;
    }
    return notices;
  }
  function saveState(entry, state) {
    const data = readData();
    const index = data ? data.accounts.findIndex(item => item.name === entry.name &&
      item.auth.id === entry.auth.id && item.auth.authorization === entry.auth.authorization) : -1;
    if (index < 0) return false;
    // Capture can add notices while an account's HTTP request is pending.
    // Merge those dates before saving this run's state snapshot.
    state.notices = mergeNotices(stateFor(data.accounts[index]).notices, state.notices);
    data.accounts[index].state = state;
    write(ACCOUNTS, data);
    return true;
  }
  function finish() {
    if (completed) return;
    completed = true;
    if (lockId) {
      const lock = read(LOCK);
      if (lock && lock.id === lockId) $persistentStore.write(null, LOCK);
    }
    $done({});
  }
  function header(headers, name) {
    const key = Object.keys(headers || {}).find(k => k.toLowerCase() === name.toLowerCase());
    return key ? String(headers[key]) : "";
  }
  function noticeDate() {
    return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  }
  function report(entry, state, kind, subtitle, text) {
    const latest = current(entry);
    if (!latest) return;
    log(label(entry) + " · " + subtitle + "：" + text);
    state.notices = mergeNotices(stateFor(latest).notices, state.notices);
    if (state.notices[kind] === noticeDate()) return;
    state.notices[kind] = noticeDate();
    if (saveState(entry, state)) notify(label(entry) + " · " + subtitle, text);
  }
  function missing() {
    const data = readData();
    if (!data || data.accounts.length) return;
    log("等待登录：请登录网站并刷新控制台签到卡片。");
    if (data.notices.missing === noticeDate()) return;
    data.notices.missing = noticeDate();
    write(ACCOUNTS, data);
    notify("等待登录", "请在经过本机 Surge 的浏览器登录网站，再打开或刷新控制台签到卡片。");
  }
  function capture(request, name) {
    if (!pattern.test(request.url || "")) return;
    const authorization = header(request.headers, "Authorization");
    if (!/^Bearer [^\s]+$/i.test(authorization)) return;
    const data = loadData();
    const userAgent = header(request.headers, "User-Agent");
    const fingerprint = header(request.headers, "X-Device-Fingerprint");
    const deviceFingerprint = /^[^\s]{1,16384}$/.test(fingerprint) ? fingerprint : "";
    let timezone = "";
    try {
      const match = /[?&]timezone=([^&#]*)/.exec(request.url || "");
      const value = match ? decodeURIComponent(match[1]) : "";
      if (/^[A-Za-z0-9_+\/-]{1,80}$/.test(value)) timezone = value;
    } catch (_) {}
    const duplicate = data.accounts.find(item => item.auth.authorization === authorization);
    if (duplicate) {
      duplicate.auth = { ...duplicate.auth, userAgent, deviceFingerprint, timezone };
      write(ACCOUNTS, data);
      log(label(duplicate) + " · 已更新浏览器信息，保留现有签到状态。");
      if (duplicate.name !== name) report(duplicate, stateFor(duplicate), "duplicate", "登录态已存在", "当前登录态已保存在此槽位，未重复添加账号。");
      return;
    }
    const auth = {
      id: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2),
      authorization, userAgent, deviceFingerprint, timezone, capturedAt: new Date().toISOString()
    };
    const entry = { name, auth, state: { authId: auth.id, notices: {} } };
    const index = data.accounts.findIndex(item => item.name === name);
    if (index < 0) data.accounts.push(entry); else data.accounts[index] = entry;
    write(ACCOUNTS, data);
    log(label(entry) + " · 已保存新的登录令牌（令牌不写入日志）。");
    notify(label(entry) + " · 登录令牌已保存", "凭据仅保存在本机 Surge；定时或手动运行「星驰 API 每日签到」会处理全部已保存账号。");
  }
  function request(method, auth) {
    return new Promise((resolve, reject) => {
      const headers = { Accept: "application/json", "Content-Type": "application/json", Authorization: auth.authorization, "X-User-UI-Request": "1" };
      if (auth.userAgent) headers["User-Agent"] = auth.userAgent;
      if (/^[^\s]{1,16384}$/.test(auth.deviceFingerprint || "")) headers["X-Device-Fingerprint"] = auth.deviceFingerprint;
      const url = API + (method === "GET" && auth.timezone ? "?timezone=" + encodeURIComponent(auth.timezone) : "");
      $httpClient[method.toLowerCase()]({
        url, headers, timeout: 15,
        "auto-redirect": false, "auto-cookie": false
      }, (error, response, body) => {
        if (error || !response) return reject({ kind: "network" });
        const status = Number(response.status);
        const raw = typeof body === "string" ? body : "";
        if (/challenge/i.test(header(response.headers, "cf-mitigated")) ||
            (/text\/html/i.test(header(response.headers, "content-type")) &&
             /just a moment|cf-chl|challenge-platform/i.test(raw))) return reject({ kind: "challenge" });
        if (status >= 300 && status < 400) return reject({ kind: "redirect" });
        if (status === 401) return reject({ kind: "expired" });
        let json;
        try { json = JSON.parse(raw); } catch (_) {
          return reject({ kind: status === 403 ? "forbidden" : "schema" });
        }
        if (!json || typeof json !== "object" || Array.isArray(json)) return reject({ kind: "schema" });
        const code = typeof json.code === "string" ? json.code : json.reason;
        if (method === "POST" && (code === "CHECKIN_ALREADY_CLAIMED" || json.reason === "CHECKIN_ALREADY_CLAIMED")) return reject({ kind: "already_claimed" });
        if (status === 403) return reject({ kind: "forbidden" });
        if (status === 429) return reject({ kind: "rate" });
        if (status < 200 || status >= 300) return reject({ kind: "http", status });
        if (json.success === false || (Object.prototype.hasOwnProperty.call(json, "code") && json.code !== 0)) return reject({ kind: "schema" });
        const data = json.data === undefined || json.data === null ? json : json.data;
        if (!data || typeof data !== "object" || Array.isArray(data)) return reject({ kind: "schema" });
        resolve(data);
      });
    });
  }
  function statusShape(info) {
    if (!info || typeof info.enabled !== "boolean") throw { kind: "schema" };
    if (info.enabled && typeof info.claimed_today !== "boolean") throw { kind: "schema" };
    return info;
  }
  function reward(amount) {
    if (amount === null || amount === undefined || amount === "" ||
        !["string", "number"].includes(typeof amount) || !Number.isFinite(Number(amount)) || Number(amount) < 0) return "";
    return "，本次获得额度 " + Number(amount).toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  }
  function options() {
    const result = { mode: "checkin", checkin_enabled: true, capture_enabled: true, account: "1" };
    const argument = typeof $argument === "string" ? $argument : "";
    if (!argument) return result;
    const seen = {};
    for (const pair of argument.split("&")) {
      const match = /^(mode|checkin_enabled|capture_enabled|account)=([^&]*)$/.exec(pair);
      if (!match || seen[match[1]]) return null;
      const key = match[1], value = match[2];
      seen[key] = true;
      if (key === "mode") {
        if (!/^(status|reset|checkin)$/.test(value)) return null;
        result.mode = value;
      } else if (key === "account") {
        if (!accountPattern.test(value)) return null;
        result.account = value;
      } else {
        if (value !== "true" && value !== "false") return null;
        result[key] = value === "true";
      }
    }
    return result;
  }
  function confirm(entry, state, title, amount) {
    state.confirmedAt = new Date().toISOString();
    state.invalid = false;
    if (saveState(entry, state)) report(entry, state, "confirmed", title, "服务端已确认今日签到" + reward(amount));
  }
  async function runAccount(entry, mode) {
    const auth = entry.auth, state = stateFor(entry);
    if (!/^Bearer [^\s]+$/i.test(auth.authorization || "")) {
      report(entry, state, "missing", "等待登录", "请选择该账号原槽位，重新登录并刷新控制台。");
      return;
    }
    if (mode !== "status" && state.invalid) {
      report(entry, state, "expired", "登录已过期", "请将 account 设为 " + entry.name + "，重新登录网站并刷新控制台以保存新令牌。");
      return;
    }
    let submitted = false;
    try {
      // A slot may have been replaced while another task or capture was running.
      if (!current(entry)) return;
      const info = statusShape(await request("GET", auth));
      if (!info.enabled) throw { kind: "disabled" };
      if (info.claimed_today) { confirm(entry, state, "今日已签到"); return; }
      if (mode === "status") { log(label(entry) + " · 只读检查：今日尚未签到，未发送签到请求。"); return; }
      if (!current(entry)) { log(label(entry) + " · 登录信息已更新，留待下次检查。"); return; }
      // A timeout can occur after the server commits: never retry POST here.
      submitted = true;
      let result;
      try { result = await request("POST", auth); }
      catch (error) { if (!error || error.kind !== "already_claimed") throw error; }
      if (!current(entry)) return;
      const verified = statusShape(await request("GET", auth));
      if (!verified.enabled || !verified.claimed_today) throw { kind: "unconfirmed" };
      confirm(entry, state, result ? "签到成功" : "今日已签到", result && result.amount);
    } catch (error) {
      const kind = error && error.kind || "unexpected";
      if (kind === "expired") state.invalid = true;
      const messages = {
        expired: ["登录已过期", "请选择该账号原槽位，重新登录网站并刷新控制台，以保存新的令牌。"],
        challenge: ["需要网页验证", "接口返回 Cloudflare 验证页。请在浏览器正常打开网站检查。"],
        redirect: ["接口发生跳转", "已停止该账号请求，请打开网站检查登录状态和接口地址。"],
        disabled: ["签到暂未开放", "服务端尚未开启签到，等待下次检查。"],
        forbidden: ["请求被拒绝", "请打开控制台检查该账号状态或网站访问限制。"],
        rate: ["请求过于频繁", "本次停止，等待下次定时检查。"],
        network: ["网络请求失败", "本次不立即重试，下次先查询服务端签到状态。"],
        schema: ["接口响应无法识别", "未将本次记为签到成功，请打开控制台检查。"],
        unconfirmed: ["尚未确认签到", "复查时服务端仍显示未签到，下次先查询状态。"],
        storage: ["本地存储失败", "请检查 Surge 存储，服务端结果以网页为准。"],
        http: ["接口暂不可用", "HTTP " + (Number(error.status) || 0) + "，等待下次检查。"]
      };
      const message = messages[kind] || ["脚本运行异常", "请检查脚本日志和网站状态。"];
      report(entry, state, kind, message[0], message[1] + (submitted ? " 已尝试提交签到，请以网页记录为准。" : ""));
    }
  }
  async function run(mode) {
    const lock = read(LOCK);
    if (lock && lock.until > Date.now()) { log("已有任务运行，跳过本次。"); return; }
    lockId = Date.now().toString(36) + Math.random().toString(36).slice(2);
    write(LOCK, { id: lockId, until: Date.now() + 90000 });
    const data = loadData();
    if (!data.accounts.length) { missing(); return; }
    // Each account takes at most three 15-second requests. Parallel accounts keep
    // the entire batch within the module's 60-second timeout and 90-second lock.
    await Promise.all(data.accounts.map(async entry => {
      try { await runAccount(entry, mode); }
      catch (_) {
        log(label(entry) + " · 本地配置或存储异常，未确认签到。");
        try { if (current(entry)) notify(label(entry) + " · 脚本异常", "请检查 Surge 存储与脚本配置，详情不会包含登录令牌。"); } catch (_) {}
      }
    }));
  }
  (async function () {
    try {
      const config = options();
      if (!config) { log("脚本参数无法识别，未发送请求。"); return; }
      if (typeof $request !== "undefined") {
        if (config.capture_enabled) capture($request, config.account);
        else log("保存登录开关已关闭，未读取或保存请求中的凭据。");
        return;
      }
      if (config.mode === "reset") {
        write(AUTH, null); write(STATE, null); write(ACCOUNTS, null); write(LOCK, null);
        log("已清除本模块保存在 Surge 的全部账号、登录令牌与签到缓存。");
        return;
      }
      if (config.mode !== "status" && !config.checkin_enabled) {
        log("签到开关已关闭，跳过本次且不访问网站。"); return;
      }
      await run(config.mode);
    } catch (_) {
      log("本地配置或存储异常，未确认签到。");
      notify("脚本异常", "请检查 Surge 存储与脚本配置，详情不会包含登录令牌。");
    } finally { finish(); }
  })();
})();
