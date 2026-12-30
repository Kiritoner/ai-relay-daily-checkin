# AI中转站每日签到

提供 Ainestra 与星驰 API 两个独立模块，默认每天 **13:00（下午 1 点，设备本地时间）** 执行。仓库版本为 **1.4.0**，每个模块分别保存本设备的登录态。

| 站点 | 模块版本 | 安装链接与说明 |
| --- | --- | --- |
| Ainestra | 1.2.2 | [模块](https://raw.githubusercontent.com/Kiritoner/ai-relay-daily-checkin/main/ainestra-checkin.sgmodule)，见下文 |
| 星驰 API | 1.1.0 | [模块](https://raw.githubusercontent.com/Kiritoner/ai-relay-daily-checkin/main/xingchi-checkin.sgmodule) · [使用说明](docs/xingchi-checkin.md) |

星驰 API 支持多账号：在模块参数中为每个登录账号设置不同的 account 槽位，依次登录并刷新控制台保存；定时或手动运行会处理全部已保存账号。已有单账号登录态会自动迁移到槽位 1，详见[多账号说明](docs/xingchi-checkin.md#添加和更新多个账号)。

以下为 **Ainestra** 的安装和使用说明。星驰 API 的接口、凭据与状态字段独立处理，详见其使用说明。

模块从本仓库加载 JavaScript，手机只需添加模块链接；首次使用仍需在手机上获取登录态。项目不包含账户令牌、密码或 API Key。

## 安装

在 Surge → 模块中添加以下 URL：

~~~text
https://raw.githubusercontent.com/Kiritoner/ai-relay-daily-checkin/main/ainestra-checkin.sgmodule
~~~

[查看模块原文](https://raw.githubusercontent.com/Kiritoner/ai-relay-daily-checkin/main/ainestra-checkin.sgmodule) · [查看 JavaScript](https://github.com/Kiritoner/ai-relay-daily-checkin/blob/main/ainestra-checkin.js)

Surge 会从 GitHub 下载配套脚本，无需手动复制 JS 到手机。设备需要能够访问 raw.githubusercontent.com。行条件要求 Surge iOS 5.11.0+ 或 Surge Mac 5.7.0+；项目尚未在 iPhone 上完成实机验证。

## 首次获取登录态

1. 保持模块的 checkin_enabled、capture_enabled 为 true，开启 Surge 脚本与 MITM，并安装、信任 Surge CA。
2. 在经过本设备 Surge 的浏览器正常登录 https://api.ainestracloud.com/。
3. 打开或刷新 https://api.ainestracloud.com/daily-checkin/。
4. 收到「登录令牌已保存」通知后，手动运行「Ainestra 每日签到」进行验证，或等待定时触发。iOS 可长按该脚本手动运行。

模块只在该站点的签到状态、签到记录请求中保存 Authorization 和 User-Agent。凭据存放在本设备 Surge 持久化存储中，不写入日志，也不上传到 GitHub。每台设备分别获取登录态。

## 开关与定时

在「Ainestra 每日签到」模块的参数设置中编辑后保存。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| checkin_enabled | true | true 开启签到，false 关闭；定时与手动运行均受此开关控制 |
| capture_enabled | true | true 保存登录态，false 关闭；获取成功后可关闭，需更新令牌时再开启 |
| cronexp | 0 13 * * * | 每天 13:00 执行，可编辑 |

开关使用小写 true、false。关闭后保留已有登录态与签到缓存。capture_enabled=false 时，本模块不再追加目标 MITM 主机，其他配置中已有的主机设置继续生效。

| cronexp 示例 | 触发时间 |
| --- | --- |
| 0 13 * * * | 每天 13:00（默认） |
| 0 8 * * * | 每天 08:00 |
| 0 8,20 * * * | 每天 08:00、20:00 |
| */30 * * * * | 每半小时 |

cron 按设备本地时间触发，脚本按北京时间（UTC+8）判断当天是否已签到。更改频率不会增加每日领取次数或延长令牌有效期。

升级模块后，已保存的自定义定时可能继续生效。如需改为每天 13:00，请将模块参数 cronexp 设置为 0 13 * * * 并保存。

## 执行方式与限制

- 先查询服务端状态，仅在明确开启、尚未签到且未报告资格不足时提交签到；提交后再次查询，确认成功后才记录当天完成。
- 当天已完成后跳过网络请求。网络失败、提交超时或限流时不立即重发 POST，下次先重新查询状态。同类通知每天最多一次。
- HTTP 401 后暂停使用旧令牌。开启 capture_enabled，重新登录网站并刷新签到页，以保存新令牌。模块不自动续签或保存刷新令牌。
- Cloudflare 验证、账户限制或接口变更可能使自动请求失败，届时会提醒用户检查网页。模块不自动完成网页挑战。
- Mac 休眠或 Surge 停止可能错过定时。wake-system 参数用于 iOS，不保证唤醒 Mac，也不保证 iOS 在所有状态下均按时执行。
- 令牌属于登录凭据，请保护本地持久化存储及备份。仓库不需要上传该存储目录。

## 开发与测试

项目无第三方 npm 依赖。使用 Node.js 20+ 执行模拟测试：

~~~sh
npm test
~~~

测试使用虚构令牌和模拟响应，不访问账户，不提交真实签到。GitHub Actions 会在 push 和 pull request 时执行测试。

当前共有 61 项模拟测试：Ainestra 21 项、星驰 API 40 项。

在安装 Surge Mac 的机器上，通过 Surge LSP 校验模块：

~~~sh
npm run check:module
~~~

可用 SURGE_CLI 环境变量指定 surge-cli 的可执行文件路径。

## 本机诊断

以下命令在本仓库目录运行。

只读检查，不发送签到 POST：

~~~sh
/Applications/Surge.app/Contents/Applications/surge-cli script evaluate ./ainestra-checkin.js generic 60 auto mode=status
~~~

手动执行签到：

~~~sh
/Applications/Surge.app/Contents/Applications/surge-cli script run "Ainestra 每日签到"
~~~

清除登录态与缓存：先关闭 capture_enabled 或禁用模块，再执行：

~~~sh
/Applications/Surge.app/Contents/Applications/surge-cli script evaluate ./ainestra-checkin.js generic 5 auto mode=reset
~~~

## 项目结构与验证

~~~text
ainestra-checkin.sgmodule      远程加载版模块
ainestra-checkin.js            签到与登录态保存逻辑
xingchi-checkin.sgmodule       星驰 API 独立模块
xingchi-checkin.js             星驰 API 签到与登录态保存逻辑
docs/xingchi-checkin.md        星驰 API 安装说明与验证范围
tests/                        模拟测试
scripts/validate-module.py    Surge Mac 离线语法校验
.github/workflows/test.yml    GitHub Actions 自动测试
~~~

Ainestra 的 21 项模拟测试覆盖域名范围、凭据更新、北京时间跨日、重复执行、错误响应、401/403/429、Cloudflare、跳转、提交超时、服务端复查、并发保护、清除缓存和开关独立生效。

曾在 Surge Mac 上验证登录态获取、后台状态查询、当天去重，以及关闭签到后不访问网站。真实未签到日期的自动领取和 iOS 实机运行仍待验证。

## 参考

- [Surge 模块](https://manual.nssurge.com/profile/module.html)
- [Surge 脚本格式](https://manual.nssurge.com/scripting/overview.html)
- [Surge JavaScript API](https://manual.nssurge.com/scripting/api.html)
- [定时脚本](https://manual.nssurge.com/scripting/cron.html)
- [行条件](https://manual.nssurge.com/profile/requirement.html)

接口依据为站点公开的 common-20261004.2.js 与 checkin-20261004.2.js；接口调整后可能需要同步更新脚本。
