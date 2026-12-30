# 来电闪开 · CloudBase V2 部署指南

当前环境为 `oran-laidian-d7gwy39hb59f24d53`，环境名为 `oran-laidian`。以下操作在腾讯云 CloudBase 控制台完成。先部署查询和投稿，暂时不用上传提醒服务。

## 1. 初始化数据库

左边点 PostgreSQL，进入 SQL 编辑器，新建查询，执行完整的 [setup.sql](setup.sql)。脚本在独立的 `laidian` 模式中创建四张表，并提供一个仅服务端可用的数据库函数。可重复运行，不会清空记录。运行后另开查询验证：

```sql
select public.laidian_service('check', '{}'::jsonb);
```

应返回 `{"ready":true}`。遇到权限错误时，检查当前环境与数据库角色，勿将函数或表授权给匿名用户。

## 2. 创建普通云函数

云函数 / 托管 → 函数管理 → 通过代码包创建。使用项目根目录中的 `outputs/cloud/laidian.zip`，不要压入外层文件夹。

| 配置 | 建议值 |
| --- | --- |
| 函数名称 | `laidian` |
| 类型和运行时 | 普通云函数，Node.js 24 |
| 入口 | `index.main` |
| 规格 | 最小档，测试期如可设置最大实例数，先设 1 |
| 执行超时 | 60 秒 |
| 依赖 | 开启云端安装依赖，包内有 package.json 和锁文件 |
| API Key 设置 | 选择本环境的服务端 API Key，平台注入 CLOUDBASE_APIKEY，勿填入小程序 |
| 数据源 | 仅在确认获准从云端查询后，设置环境变量 `ENABLE_ISSKS=yes`。未开启时仍可验数据库和坐标投稿 |
| 访问 | 仅允许关联小程序调用，按 PG 环境的 OPA 策略设置访问权限。无需开 HTTP 网关 |

部署完成后，用控制台的函数测试运行以下事件。这个请求只检查数据库和配置，不访问充电平台。

```json
{"path":"/health"}
```

预期 `ready` 为 true，`version` 为 `0.1.1`。`sourceEnabled` 仅表示数据源开关，不表示平台连通。普通查询需要平台传递微信身份，在控制台伪造 uid 无效。

更新时在现有 `laidian` 函数中替换 ZIP 并部署，保留 API Key 设置和数据源开关。再次测试健康检查确认版本，再回小程序查询。若出现橙色提示，括号内的代码标记了失败步骤。只需反馈错误码，不要发送原始身份上下文、密钥或用户数据。

| 提示代码 | 含义 |
| --- | --- |
| WX_CONTEXT / WX_ID / WX_APP | 微信身份解析失败、身份缺失或 AppID 不匹配 |
| DB_CONFIG | 环境或服务端密钥配置异常 |
| DB_TAKE / DB_SAVE | 缓存登记或采样保存失败 |
| DB_WATCH | 读取提醒状态失败 |
| API | 其他业务处理异常 |

主楼 C 区可在 SQL 编辑器里只读核对缓存。若 `total` 是 0，说明还没有这三个站号的记录。若 `sampled` 大于 0，只表示表中存在带时间戳的采样，是否仍然有效以采样时间和实际插座状态为准。

```sql
select count(*) as total, count(*) filter (where at > 0) as sampled
from laidian.samples where id in (74677,74746,74719);
```

## 3. 连接微信开发者工具

确认 [config.js](../miniprogram/config.js) 第 2 行为 `const mode = 'cloud'`，重新编译。确认小程序与环境已关联。如提示身份错误，检查 AppID、云环境关联和本次请求的微信身份上下文，禁止使用客户端传来的 OpenID。环境 ID 可以写在前端，任何服务端凭据都只在控制台配置。

1. 在小程序里打开主楼 C 区，刷新查询，与官方同一时段对照。断网、未知、过期时不能显示旧空位。搜索会分批返回可见区域数据。
2. 用真实核实过的点验证投稿。仅在授权人员的 SQL 编辑器查看 `select * from laidian.reports order by day desc;`。本机旧投稿不会自动上传，投稿也不会直接发布到地图。
3. 未配置提醒服务时，按钮显示「云端提醒暂不可用」。回到本地开发只需把模式改回 `local`。

## 4. 需要关闭小程序后继续提醒时

[云函数 V2 暂不支持定时触发器](https://docs.cloudbase.net/cloud-function/v2)。单独的 `outputs/cloud/laidian-worker.zip` 是云托管 Docker 服务，不能当普通云函数上传。它需要持续运行，会消耗资源点。开通前先在控制台核对当前套餐、可用规格和整月预算，未确认前保持关闭。

在云托管服务管理选择代码包部署，使用包根目录的 Dockerfile，监听 8080。禁用公网入口，只保留平台健康检查。最小和最大实例均设 1，运行时要能在没有请求时持续执行任务。健康检查可用 TCP 8080，应用路径 `/health` 只反映最近轮询。配置以下服务端变量：

- `CLOUDBASE_APIKEY` 使用同环境服务端密钥，由云托管安全配置注入。
- `ENABLE_ISSKS=yes` 仅在确认数据源许可后配置。
- `WX_APPID`、`WX_SECRET` 对应本小程序。不要把密钥写入仓库、ZIP 或截图。
- `WX_TEMPLATE`、`WX_AREA_FIELD`、`WX_PORT_FIELD` 使用实际可用的一次性订阅模板和两个不同的 thing 字段。字段不兼容时先调整 [发送器](../server/providers.js)。
- `WX_STATE=trial` 用于体验版，正式发布后使用 `formal`。

进程每分钟检查有效任务，无任务时不查桩。小程序自动获取健康监控进程报告的模板 ID。超过 150 秒无心跳时，刷新后停用新订阅，已创建的任务仍可取消。发送前核验订阅、时间和唯一任务编号，发送结果不明时不重发。验收需用真机验证授权拒绝、同意、退出后一次送达、跳转、取消和过期。停止服务前先取消有效任务。

## 重新生成代码包与本地验证

项目根目录 PowerShell 中运行以下命令。生成文件在 outputs/cloud 下，不包含本机数据库、密钥或 Excel。打包后如修改源码，请重新生成并上传。

```powershell
powershell.exe -NoProfile -File tools/pack-cloud.ps1
node --test --test-isolation=none tests/*.test.js
```

可选的 PostgreSQL 集成测试在 outputs 目录安装临时工具。使用 PGlite 测试脚本和部署包，云数据库传输、微信身份、消息和充电 API 使用模拟数据，不需要真实密钥。

```powershell
npm.cmd install --prefix outputs/cloud-check --ignore-scripts --no-audit --no-fund @electric-sql/pglite@0.6.4 @cloudbase/node-sdk@4.3.0
Expand-Archive outputs/cloud/laidian.zip outputs/cloud-check/function -Force
Expand-Archive outputs/cloud/laidian-worker.zip outputs/cloud-check/worker -Force
node tools/check-cloud.js
```

参考 [小程序连接 PG 环境](https://docs.cloudbase.net/quick-start/pg-in-miniprogram)、[V2 环境变量](https://docs.cloudbase.net/cloud-function/v2/env-vars)、[PostgreSQL 权限模型](https://docs.cloudbase.net/database/postgresql/authorization-model)。
