# 星驰 API 每日签到 · Surge 模块

模块版本 **1.0.0**。用于 https://xingchiapi.com/dashboard 的每日签到，默认每天 **13:00（下午 1 点，设备本地时间）** 执行。

## 安装与首次使用

在 Surge → 模块中添加：

~~~text
https://raw.githubusercontent.com/Kiritoner/ainestra-surge-checkin/main/xingchi-checkin.sgmodule
~~~

模块会从同一仓库加载 xingchi-checkin.js。设备需要能访问 raw.githubusercontent.com；行条件要求 Surge iOS 5.11.0+ 或 Surge Mac 5.7.0+。

1. 保持 checkin_enabled、capture_enabled 为 true，开启 Surge 脚本与 MITM，并安装、信任 Surge CA。
2. 在经过本设备 Surge 的浏览器正常登录 https://xingchiapi.com/。
3. 打开或刷新 https://xingchiapi.com/dashboard，页面查询签到状态时，模块自动保存本设备的登录态。
4. 收到「登录令牌已保存」通知后，手动运行「星驰 API 每日签到」，或等待每天 13:00。iOS 可长按该脚本手动运行。
5. 获取成功后可将 capture_enabled 设为 false；令牌过期时重新开启并刷新已登录的控制台。

每台设备需分别获取登录态。Ainestra 的凭据不能用于星驰 API。

## 参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| cronexp | 0 13 * * * | 每天 13:00，可编辑 |
| checkin_enabled | true | false 关闭定时与手动签到 |
| capture_enabled | true | false 关闭登录态保存，并停止追加本模块的 MITM 主机 |

两个开关互相独立，关闭时保留登录态与历史确认信息。mode=status 是显式的只读诊断，可在关闭签到时查询状态。

## 请求与凭据

- 只捕获 https://xingchiapi.com/api/v1/user/checkin 的请求；保存 Authorization、User-Agent、请求原有的 X-Device-Fingerprint（如有）与 timezone 参数。不会读取密码、刷新令牌或其他站点凭据。
- 这些信息仅存放在本机 Surge 持久化存储中，仅用于请求星驰 API 的同一签到接口；不会写入日志或上传到 GitHub。设备指纹只原样使用浏览器提供的值，不生成或修改指纹。
- 每次执行都先 GET 状态，以 enabled 和 claimed_today 为准。服务端显示未签到时才 POST 一次，之后再 GET 复查；复查确认成功才记录完成。
- 服务端的重置时区尚未经过账户实测，因此不使用本地日期缓存跳过查询。通知按 UTC+8 日期去重，不影响签到判断。GET 复用捕获到的 timezone 参数（如有）。
- POST 超时、网络失败或限流时不立即重复提交。明确返回 CHECKIN_ALREADY_CLAIMED 时，仍需 GET 确认。
- 登录过期后暂停使用旧令牌，需重新打开已登录网页获取。Cloudflare、设备验证、403 或其他访问限制会停止本次请求并提醒，不自动完成网页验证。
- Surge 停止、设备休眠或 iOS 后台调度限制可能导致错过定时。wake-system 不保证所有设备状态下均按时执行。

## 诊断与验证范围

在仓库目录使用 Surge Mac 只读检查，不提交签到：

~~~sh
/Applications/Surge.app/Contents/Applications/surge-cli script evaluate ./xingchi-checkin.js generic 60 auto mode=status
~~~

清除本模块的凭据与缓存（不影响 Ainestra）：

~~~sh
/Applications/Surge.app/Contents/Applications/surge-cli script evaluate ./xingchi-checkin.js generic 5 auto mode=reset
~~~

接口依据为站点公开的 DashboardView-BDcoH9v5.js、AppLayout.vue_vue_type_script_setup_true_lang-b-as8AzG.js 与 index-CB4mEhXQ.js。模拟测试覆盖状态字段、独立存储、请求顺序、失败停止、重复领取、凭据更新及两个开关。

已完成模拟测试与 Surge 模块语法校验，并在 Surge Mac 中执行过关闭签到的分支，确认正常结束且未访问网站。**尚未使用登录账户验证实际领取，iOS 也尚未完成实机验证。** 不包含任何用户凭据。
