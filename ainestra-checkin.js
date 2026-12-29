/* Ainestra daily check-in for Surge. No remote dependencies.
 * Source API: api.ainestracloud.com/daily-checkin/checkin-20261004.2.js
 * Capture: only the Authorization header and User-Agent of check-in requests.
 * Arguments for script evaluate: mode=status (GET only), mode=reset (local only).
 * Module switches: checkin_enabled=true/false, capture_enabled=true/false.
 */
(function () {
  "use strict";
  const TITLE = "Ainestra 每日签到";
  const PAGE = "https://api.ainestracloud.com/daily-checkin/";
  const API = "https://api.ainestracloud.com/api/v1/user/checkin";
  const AUTH = "ainestra_checkin_auth_v1";
  const STATE = "ainestra_checkin_state_v1";
  const LOCK = "ainestra_checkin_lock_v1";
  const pattern = /^https:\/\/api\.ainestracloud\.com(?::443)?\/api\/v1\/user\/checkin(?:\/records)?(?:\?[^#]*)?$/i;
  let completed = false;
  let lockId = "";

  function log(text) { console.log("[Ainestra] " + text); }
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
  function chinaDate() {
    return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  }
  function stateFor(auth) {
    const state = read(STATE);
    return state && state.authId === (auth ? auth.id : "")
      ? state : { authId: auth ? auth.id : "", notices: {} };
  }
  function saveState(auth, state) {
    const current = read(AUTH);
    if ((current ? current.id : "") !== (auth ? auth.id : "")) return;
    write(STATE, state);
  }
  function report(auth, state, kind, subtitle, text) {
    log(subtitle + "：" + text);
    state.notices = state.notices || {};
    if (state.notices[kind] === chinaDate()) return;
    state.notices[kind] = chinaDate();
    saveState(auth, state);
    notify(subtitle, text);
  }
  function capture(request) {
    if (!pattern.test(request.url || "")) return;
    const authorization = header(request.headers, "Authorization");
    if (!/^Bearer [^\s]+$/i.test(authorization)) return;
    const previous = read(AUTH);
    const previousState = stateFor(previous);
    const userAgent = header(request.headers, "User-Agent");
    if (previous && previous.authorization === authorization) {
      if (previous.userAgent !== userAgent) write(AUTH, { ...previous, userAgent });
      return;
    }
    const auth = {
      id: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2),
      authorization, userAgent, capturedAt: new Date().toISOString()
    };
    write(AUTH, auth);
    write(STATE, stateFor(auth));
    log("已保存新的登录令牌（令牌不写入日志）。");
    if (!previous || previousState.invalid) {
      notify("登录令牌已保存", "凭据仅保存在本机 Surge；将按模块设置的时间检查，也可手动运行「Ainestra 每日签到」。");
    }
  }
  function request(method, auth) {
    return new Promise((resolve, reject) => {
      const headers = { Accept: "application/json", Authorization: auth.authorization };
      if (auth.userAgent) headers["User-Agent"] = auth.userAgent;
      $httpClient[method.toLowerCase()]({
        url: API, headers, timeout: 15,
        "auto-redirect": false, "auto-cookie": false
      }, (error, response, body) => {
        if (error || !response) return reject({ kind: "network" });
        const status = Number(response.status);
        const raw = typeof body === "string" ? body : "";
        if (/challenge/i.test(header(response.headers, "cf-mitigated")) ||
            (/text\/html/i.test(header(response.headers, "content-type")) &&
             /just a moment|cf-chl|challenge-platform/i.test(raw))) {
          return reject({ kind: "challenge" });
        }
        if (status >= 300 && status < 400) return reject({ kind: "redirect" });
        if (status === 401) return reject({ kind: "expired" });
        let json;
        try { json = JSON.parse(raw); } catch (_) {
          return reject({ kind: status === 403 ? "forbidden" : "schema" });
        }
        if (!json || typeof json !== "object" || Array.isArray(json)) return reject({ kind: "schema" });
        const code = typeof json.code === "string" ? json.code : json.reason;
        if (code === "DAILY_CHECKIN_DISABLED") return reject({ kind: "disabled" });
        if (code === "DAILY_CHECKIN_NOT_ELIGIBLE") return reject({ kind: "ineligible" });
        if (status === 403) return reject({ kind: "forbidden" });
        if (status === 429) return reject({ kind: "rate" });
        if (status < 200 || status >= 300) return reject({ kind: "http", status });
        if (json.success === false || (Object.prototype.hasOwnProperty.call(json, "code") && json.code !== 0)) {
          return reject({ kind: "schema" });
        }
        const data = json.data === undefined || json.data === null ? json : json.data;
        if (!data || typeof data !== "object" || Array.isArray(data)) return reject({ kind: "schema" });
        resolve(data);
      });
    });
  }
  function statusShape(info) {
    if (!info || typeof info.enabled !== "boolean") throw { kind: "schema" };
    if (!info.enabled) return info;
    if (typeof info.claimed !== "boolean" || typeof info.date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(info.date)) {
      throw { kind: "schema" };
    }
    if (info.eligibility && typeof info.eligibility.eligible !== "boolean") throw { kind: "schema" };
    return info;
  }
  function reward(info) {
    const amount = info.record && info.record.amount;
    if (amount === null || amount === undefined || amount === "" || !Number.isFinite(Number(amount))) return "";
    return "，今日获得额度 " + Number(amount).toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  }
  function options() {
    const result = { mode: "checkin", checkin_enabled: true, capture_enabled: true };
    const argument = typeof $argument === "string" ? $argument : "";
    if (!argument) return result;
    const seen = {};
    for (const pair of argument.split("&")) {
      const match = /^(mode|checkin_enabled|capture_enabled)=([^&]*)$/.exec(pair);
      if (!match || seen[match[1]]) return null;
      const key = match[1], value = match[2];
      seen[key] = true;
      if (key === "mode") {
        if (!/^(status|reset|checkin)$/.test(value)) return null;
        result.mode = value;
      } else {
        if (value !== "true" && value !== "false") return null;
        result[key] = value === "true";
      }
    }
    return result;
  }
  function confirm(auth, state, info, title) {
    state.confirmedDate = info.date;
    state.invalid = false;
    saveState(auth, state);
    report(auth, state, "confirmed", title, info.date + reward(info));
  }
  async function run(mode) {
    const auth = read(AUTH);
    const state = stateFor(auth);
    if (!auth || !/^Bearer [^\s]+$/i.test(auth.authorization || "")) {
      report(auth, state, "missing", "等待登录", "请在经过本机 Surge 的浏览器登录网站，再打开或刷新每日签到页。");
      return;
    }
    if (mode !== "status" && state.confirmedDate === chinaDate()) {
      log("北京时间 " + chinaDate() + " 已确认签到，跳过网络请求。");
      return;
    }
    if (mode !== "status" && state.invalid) {
      report(auth, state, "expired", "登录已过期", "请重新登录网站并刷新签到页，保存新的令牌后才会继续。");
      return;
    }
    const lock = read(LOCK);
    if (lock && lock.until > Date.now()) { log("已有任务运行，跳过本次。"); return; }
    lockId = Date.now().toString(36) + Math.random().toString(36).slice(2);
    write(LOCK, { id: lockId, until: Date.now() + 90000 });
    let submitted = false;
    try {
      const info = statusShape(await request("GET", auth));
      if (!info.enabled) throw { kind: "disabled" };
      if (info.claimed) { confirm(auth, state, info, "今日已签到"); return; }
      if (info.eligibility && !info.eligibility.eligible) throw { kind: "ineligible" };
      if (mode === "status") { log("只读检查：" + info.date + " 尚未签到，未发送签到请求。"); return; }
      if (!read(AUTH) || read(AUTH).id !== auth.id) { log("登录信息已更新，留待下次检查。"); return; }
      // A timeout can occur after the server commits: never retry POST here.
      submitted = true;
      await request("POST", auth);
      const verified = statusShape(await request("GET", auth));
      if (!verified.enabled || !verified.claimed) throw { kind: "unconfirmed" };
      confirm(auth, state, verified, "签到成功");
    } catch (error) {
      const kind = error && error.kind || "unexpected";
      if (kind === "expired") state.invalid = true;
      const messages = {
        expired: ["登录已过期", "请重新登录网站并刷新签到页，以保存新的令牌。"],
        challenge: ["需要网页验证", "接口返回 Cloudflare 验证页。请在浏览器正常打开网站；当前自动请求未完成，仍需实测。"],
        redirect: ["接口发生跳转", "已停止请求，请打开网站检查登录状态和接口地址。"],
        disabled: ["签到暂未开放", "服务端尚未开启签到，等待下次检查。"],
        ineligible: ["尚不满足签到条件", "请在签到页查看账户资格要求。"],
        forbidden: ["请求被拒绝", "请打开签到页检查账户状态或网站访问限制。"],
        rate: ["请求过于频繁", "本次停止，等待下次定时检查。"],
        network: ["网络请求失败", "本次不立即重试，下次先查询服务端签到状态。"],
        schema: ["接口响应无法识别", "未将本次记为签到成功，请打开签到页检查。"],
        unconfirmed: ["尚未确认签到", "复查时服务端仍显示未签到，下次先查询状态。"],
        storage: ["本地存储失败", "请检查 Surge 存储，服务端结果以网页为准。"],
        http: ["接口暂不可用", "HTTP " + (Number(error.status) || 0) + "，等待下次检查。"]
      };
      const message = messages[kind] || ["脚本运行异常", "请检查脚本日志和网站状态。"];
      const suffix = submitted ? " 已尝试提交签到，请以网页记录为准。" : "";
      report(auth, state, kind, message[0], message[1] + suffix);
    }
  }
  (async function () {
    try {
      const config = options();
      if (!config) {
        log("脚本参数无法识别，未发送请求。"); return;
      }
      if (typeof $request !== "undefined") {
        if (config.capture_enabled) capture($request);
        else log("保存登录开关已关闭，未读取或保存请求中的凭据。");
        return;
      }
      if (config.mode === "reset") {
        write(AUTH, null); write(STATE, null); write(LOCK, null);
        log("已清除本模块保存在 Surge 的登录令牌与签到缓存。");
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
