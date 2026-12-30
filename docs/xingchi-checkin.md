# 星驰 API 每日签到 · Surge 模块

模块版本 **1.1.0**，支持在一台设备上保存多个账号。用于 https://xingchiapi.com/dashboard 的每日签到，默认每天 **13:00（下午 1 点，设备本地时间）** 执行全部已保存账号。

## 安装与首次使用

在 Surge → 模块中添加：

~~~text
https://raw.githubusercontent.com/Kiritoner/ai-relay-daily-checkin/main/xingchi-checkin.sgmodule
~~~

模块会从同一仓库加载 xingchi-checkin.js。设备需要能访问 raw.githubusercontent.com；行条件要求 Surge iOS 5.11.0+ 或 Surge Mac 5.7.0+。

1. 保持 checkin_enabled、capture_enabled 为 true，account 为 1，开启 Surge 脚本与 MITM，并安装、信任 Surge CA。
2. 在经过本设备 Surge 的浏览器正常登录 https://xingchiapi.com/。
3. 打开或刷新 https://xingchiapi.com/dashboard，模块会将登录态保存到账号槽位 1。
4. 收到带有账号名称的「登录令牌已保存」通知后，可继续添加其他账号，或手动运行「星驰 API 每日签到」。也可等待每天 13:00；iOS 可长按该脚本手动运行。
5. 全部账号保存成功后可将 capture_enabled 设为 false；令牌过期时选择原槽位，再开启保存登录并刷新已登录的控制台。

每台设备需分别获取登录态。Ainestra 的凭据不能用于星驰 API。

## 添加和更新多个账号

account 是本机保存登录态时使用的槽位名称。可以使用 1、2，也可以使用 main、备用等名称；支持 1 至 32 个字母、数字、中文、下划线或短横线。

1. 将模块参数 account 设为 1，登录第一个账号并刷新控制台，确认保存通知中的账号为 1。
2. 将 account 改为 2 并保存，再在浏览器切换到第二个账号，刷新控制台，确认账号 2 已保存。
3. 其他账号使用不同槽位，重复上述步骤。
4. 运行一次「星驰 API 每日签到」即可处理所有账号。account 保持最后一次的值即可，它不限制定时、手动运行或 mode=status 检查的账号范围。

同一个令牌再次捕获时，会更新其原有账号的浏览器信息并保留签到状态，不会重复添加，即使当前 account 参数指向另一个槽位。

**重新登录生成新令牌时，请先将 account 切回该账号原来的槽位。** 新令牌会替换该槽位旧令牌，并清除旧令牌的过期标记；其他账号不受影响。模块按槽位管理账号，不从令牌中推测网站用户身份。

升级自单账号版本时，已有登录态自动迁移到槽位 1，并保留与该令牌匹配的签到状态；无需重新获取。旧格式的星驰存储在新格式保存成功后清理。

## 参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| account | 1 | 保存登录态时使用的账号槽位；运行时处理全部已保存账号 |
| cronexp | 0 13 * * * | 每天 13:00，可编辑 |
| checkin_enabled | true | false 关闭全部账号的定时与手动签到 |
| capture_enabled | true | false 关闭登录态保存，并停止追加本模块的 MITM 主机 |

两个开关互相独立，关闭时保留全部登录态与历史确认信息。mode=status 是显式的只读诊断，可在关闭签到时查询全部账号状态。

## 请求与凭据

- 只捕获 https://xingchiapi.com/api/v1/user/checkin 的请求；各账号分别保存 Authorization、User-Agent、请求原有的 X-Device-Fingerprint（如有）与 timezone 参数。不会读取密码、刷新令牌或其他站点凭据。
- 这些信息仅存放在本机 Surge 持久化存储中，仅用于请求星驰 API 的同一签到接口；不会写入日志或上传到 GitHub。设备指纹只原样使用浏览器提供的值，不生成或修改指纹。
- 一次运行并发处理所有已保存账号，各账号分别先 GET 状态，以 enabled 和 claimed_today 为准。服务端显示未签到时才 POST 一次，之后再 GET 复查；复查确认成功才记录完成。每账号最多三次请求，各次超时 15 秒，保留模块的 60 秒运行限时。
- 账号的签到状态、过期标记与通知去重记录彼此独立，日志和通知通过本机槽位名称区分。一个账号失败不会阻止其他账号继续执行。
- 服务端的重置时区尚未经过账户实测，因此不使用本地日期缓存跳过查询。同一账号的同类通知按 UTC+8 日期去重，不影响签到判断。GET 复用该账号捕获到的 timezone 参数（如有）。
- POST 超时、网络失败或限流时不立即重复提交。明确返回 CHECKIN_ALREADY_CLAIMED 时，仍需 GET 确认。
- 登录过期后暂停使用该账号的旧令牌，其他账号继续处理。需选择原槽位，重新打开已登录网页获取登录态。Cloudflare、设备验证、403 或其他访问限制会停止该账号本次请求并提醒，不自动完成网页验证。
- Surge 停止、设备休眠或 iOS 后台调度限制可能导致错过定时。wake-system 不保证所有设备状态下均按时执行。

## 诊断与验证范围

在仓库目录使用 Surge Mac 只读检查全部账号，不提交签到：

~~~sh
/Applications/Surge.app/Contents/Applications/surge-cli script evaluate ./xingchi-checkin.js generic 60 auto mode=status
~~~

清除本模块的全部账号和缓存，包括升级前的旧格式数据。先关闭 capture_enabled 或禁用模块，避免浏览器请求再次保存登录态；此操作不影响 Ainestra：

~~~sh
/Applications/Surge.app/Contents/Applications/surge-cli script evaluate ./xingchi-checkin.js generic 5 auto mode=reset
~~~

接口依据为站点公开的 DashboardView-BDcoH9v5.js、AppLayout.vue_vue_type_script_setup_true_lang-b-as8AzG.js 与 index-CB4mEhXQ.js。模拟测试使用虚构凭据，覆盖原有签到流程、开关、访问限制，以及多账号迁移、槽位隔离、重复捕获和执行期间的凭据变化，由 GitHub Actions 执行。

多账号版本已通过本地 40 项星驰模拟测试和 Surge LSP 离线模块语法校验；与 Ainestra 的 21 项测试合计 61 项全部通过。原单账号版本曾在 Surge Mac 中验证关闭签到的分支不访问网站。**多账号版本尚未完成 Surge 实机验证，真实账户领取和 iOS 实机运行仍待验证。** 不包含任何用户凭据。
