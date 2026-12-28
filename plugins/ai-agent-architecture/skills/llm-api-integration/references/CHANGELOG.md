# CHANGELOG · 本库改动日志

每次写回一行：日期 | 入口（A 实测 / B 审查发现 / C 文档·源码 / D 口述→待核实 / M 整理）| 改了哪些文件 | 一句话。新的在上面。

| 日期 | 入口 | 文件 | 一句话 |
| --- | --- | --- | --- |
| 2026-12-28 | A／B／C | 媒体 skill、视频正文与脱敏证据、媒体／平台矩阵、待核实项、结论历史 | 收录 2026-11-19 实测的 Wan 3.0 Token Plan 编辑成功与临时 OSS 失败、files 上传／查询／MD5 复用／429、输入输出时长拆分；纠正声音开关加价旧判断；媒体 skill 1.1.12，未发布插件版本 |
| 2026-12-18 | C | LLM skill、型号版本、能力矩阵、支持汇总、协议差异、思考、工具、平台矩阵、错误与价格；媒体 skill、图片正文、媒体矩阵；插件 README 与清单 | 依据官方文档新增 GPT 6.3 Astra（规格、Persistent Reasoning、原生音视频/video_read、废弃 pro/ultrafast、分档价格），补齐 Gemini 4 全系价格/渠道/缓存及 Argon 已下线状态，并补充 Nano Banana 3（task/background 枚举与单张/token 定价）及 GPT Image 2.6（沿用 2.5 单价与无附加费、默认 complexity）；llm-api-integration 2.2.13，ai-media-api-integration 1.1.11，插件 4.0.12，无 API 实测 |
| 2026-12-09 | C | LLM skill、型号版本、协议差异、思考、能力矩阵；媒体 skill、图片正文、视频正文、媒体矩阵；插件版本 | 依据官方文档补齐 Gemini 4 系列（Argon 弃用转 Carbon + Carbon/Neon/Hydrogen）、Gemini Nano Banana 3、Google Omni 1.2 Flash、MiniMax M4 与 GLM 5.4；llm-api-integration 2.2.12，ai-media-api-integration 1.1.10，插件 4.0.11，无 API 实测 |
| 2026-11-17 | C | LLM skill、Qwen4 专篇、型号与能力矩阵、思考、结构化输出及主题入口 | 加入百炼 Qwen4-Max 四协议接入、思考密文、工具与显式缓存；修正 Responses 无密文及无 text 字段的旧说明；skill 2.2.11 |
| 2026-11-06 | C | 媒体 skill、图片正文、媒体矩阵、待核实项、插件版本 | 增加 GPT Image 2.6 Flare / Sunburst 与 complexity、markup、SVG／GIF 契约及文档差异；skill 1.1.9，无 API 实测 |
| 2026-11-03 | C | 媒体 skill、图片正文、媒体矩阵、待核实项、结论历史 | 复核 Seedream 5.0 Pro / Flash 普通文生图与单／多图生图，补充模型 ID、输入／尺寸／默认值和响应契约，纠正 Flash 流式未知及尺寸白名单化；skill 1.1.8，无交互编辑审查或 API 实测 |
| 2026-11-03 | C | 媒体 skill、图片正文、媒体矩阵、待核实项 | 补齐 Z-Image 同步文生图独立契约、800 字符限制、竖图默认尺寸、改写费用与响应／usage；保留尺寸范围语义和错误码待核实；skill 1.1.7，无 API 实测 |
| 2026-11-03 | C | 媒体 skill、图片正文、媒体矩阵、结论历史 | 核对 Qwen 文生图同步／异步／查询：纠正仅同步判断，补充型号范围、无图参数和默认尺寸，区分 choices/results、task_metric/task_metrics 与 usage 契约；skill 1.1.6，无 API 实测 |
| 2026-11-03 | C | 媒体 skill、图片正文、媒体矩阵、待核实项 | 复核 Wan 同步／查询：补齐请求和完成判据，区分失败／取消／UNKNOWN，记录文档示例与尺寸歧义，清理重复和顺序矛盾；skill 1.1.5，无 API 实测 |
| 2026-11-03 | C | 媒体 skill、图片正文、媒体矩阵、待核实项、结论历史 | 对照 Wan 2.7 创建／同步／查询文档修正默认值、4K 场景及异步结果，补齐编辑约束；skill 1.1.4，无 API 实测 |
| 2026-11-03 | C | 媒体 skill、图片正文、媒体矩阵 | 依据 Qwen 图像编辑文档修正原正文与矩阵的尺寸、参考图、计量阈值泛化；补齐参数／输入限制／usage，旧结论归档并同步坑 102；无付费实测 |
| 2026-10-27 | C/M | [计费 skill](../../ai-usage-accounting/SKILL.md) 及其六篇参考；[图片](../../ai-media-api-integration/references/image-generation.md)、[视频](../../ai-media-api-integration/references/video-generation.md)、媒体矩阵、待核实项 | 输入视频独立按秒计价和原子结算；分模态 token 与缓存范围；修复失败免费、输入图计费及总价覆盖矛盾；官方文档审查，无新增付费实测 |
| 2026-09-28 | M | 删 15、21；[provider-layering](provider-layering.md) §9、20、22、23、11 重组；[protocol-differences](protocol-differences.md) §1 换转置总对照表 + §1.1；SKILL.md 文件地图改五层；30 决策树同步 | 结构重组去冗余：15 厂商索引并入 20（§0 协议族、§3 各节「正文所在」行）；21 协议矩阵并入 [protocol-differences](protocol-differences.md) §1 / §1.1；[provider-layering](provider-layering.md) §9 只留架构教训、逐渠道事实以 [platform-matrix](platform-matrix.md) §3 为家；[platform-matrix](platform-matrix.md) §3 只留平台级、模型级压成指向 22 的指针；22 / 23 每格压成记号 + 关键值 + 指针，压掉的值移入 03 / 06 补遗；11 改成反查索引表（原因段留在正文，5 坑的独有值移入 05 / 06）。全库 1.05 MB → 0.76 MB，坑号与小节号不变，留痕句全部保留 |
| 2026-09-28 | A | [reasoning](reasoning.md) §2（Gemini 小写档位）、§3.5（新）、§4.1（新）、§5（① MiniMax 行）；[protocol-differences](protocol-differences.md) §1 表后；[errors-probing-observability](errors-probing-observability.md) §2；[provider-layering](provider-layering.md) §8.1、§9.4；[platform-matrix](platform-matrix.md) §2 DeepSeek／百炼／MiniMax／Gemini／火山×2／智谱 Coding Plan 行 + §3 各节；21 §2 三行 + §3.5／3.15／3.16；[model-capability-matrix](model-capability-matrix.md) §2、§5、§7、§8、§9、§11、§13；15 五行；31 OQ-013／021／025／030／031 更新，新增 OQ-071–074；11 组 AC（坑 217–223） | 四家 ④ 面思考实测（simple-ai-writer PR #733）：DeepSeek `/anthropic` 默认开、`disabled` 真关、`bogus` 422；百炼 `/apps/anthropic` 千问默认想、翻译层透传上游拒绝点名 `enable_thinking`、kimi-k2.6 空块；智谱 `/api/anthropic` 5.3 系 1210 关不掉、4.6 真关；MiniMax `/anthropic` M3 真关、M2.7 照想、`bogus` 开思考、未知模型名改映射；MiniMax ① 交错思考回传不强制；Gemini AI Studio 直连 `thinking_level` 小写也收（本库第一条 AI Studio 直连）；火山 `/api/coding` 前缀（仅文档 + 无 key 探测，进 31） |
| 2026-09-27 | B | [provider-layering](provider-layering.md) §9.2（前缀规则留痕改写）、§6（`thinkingDialect` 已迁成类目的注记）；[platform-matrix](platform-matrix.md) §2 New API 总览行、另一台行、§3.4；15 New API 行；[pitfalls](pitfalls.md) 坑 223 | 规范化 id（simple-ai-writer LLD §9.8 P6b，【实现】）：中转平台上按前缀表最长匹配去作者前缀、否则去开头 `[…]`、再去 `vendor/`，只用来查目录；平台格与上游格仍按原始 id；「所有平台都去」被金标 / 变异检查（离线）收回——推翻本库「不加剥前缀规则」的旧结论，旧句保留 |
| 2026-09-28 | M | SKILL.md 重写（三轴 / 四种用法 / 按主题查表）；新增 20、21、22、23、30、31、CHANGELOG；15 / 00 / 12 加指针 | 增加「平台 × 协议 × 模型」四张结论矩阵（20 平台、21 协议、22 模型能力、23 媒体）、待核实清单（31）与知识吸收协议（30）；主题篇正文不动，编号与坑号全部保留。独立审稿后修订：删去无出处的 Anthropic 缓存价格；GPT web_search 45.7K／112 s 改记「经 New API 第十个样本」；智谱 `video_url` 收缩为一行「型号未标」；火山按量 base 出图 / Files API 改 📄／⚠；日期未标的实测格补 ⏳待复核 |
| 2026-09-28 | A | [reasoning](reasoning.md) §2.1、§3.4；[protocol-differences](protocol-differences.md) §1 表后；11 组 Z / AA | 思考「关闭」只是最低档时的回退测法；④ 开关型方言关思考时温度按平台；`video_url` 按平台放行 |
| 2026-09-26 | A | [provider-layering](provider-layering.md) §9.5；03 / 04 / 05 / 06 多处；11 组 W / X / Y | OrcaRouter 四面付费实测：按面判后端、花费字段需请求头、Claude 5 / Gemini 3.8 / GPT-6 原样回包事实 |
| 2026-09-24 | A | [provider-layering](provider-layering.md) §9.2「同一个 GPT，两类上游」；[reasoning](reasoning.md) §7.4；[structured-output](structured-output.md) §5.1；[tools-and-server-tools](tools-and-server-tools.md) §5；[errors-probing-observability](errors-probing-observability.md) §1 / §2 / §4.1；11 组 V | New API 上 GPT-5.6 四上游对照：账号池 vs 网关、`instructionsField`、`[Pro]` 丢 `text.format` |
| 2026-09-23 | A | [provider-layering](provider-layering.md) §9.2「五个渠道」「上游做成作者声明的数据」；[reasoning](reasoning.md) §3.3；[structured-output](structured-output.md) §4；[tools-and-server-tools](tools-and-server-tools.md) §5；11 组 S / T / U | New API 上 Claude 五渠道对照；上游画像做成作者声明的数据 |
| 2026-09-19 | A | [provider-layering](provider-layering.md) §9.4；[reasoning](reasoning.md) §3.1；[structured-output](structured-output.md) §2 / §4；[tools-and-server-tools](tools-and-server-tools.md) §5；[errors-probing-observability](errors-probing-observability.md) §2；11 组 L | 智谱 11 款对话模型实测：三代三种思考控制、`json_schema` 静默无视、路径决定计费 |
| 2026-09-18 | A | [provider-layering](provider-layering.md) §9.3；[reasoning](reasoning.md) §3.2；[image-generation](../../ai-media-api-integration/references/image-generation.md) §4.1；11 组 J / R | 火山方舟套餐三面对话 + Seedream 出图（流式、拆图层） |
| 2026-09-17 | A | [tools-and-server-tools](tools-and-server-tools.md) §5「代码解释器」；11 组 I | 千问 DashScope 服务端工具按模型放行、按请求丢弃 |
| 2026-09-13 | A | 16 全篇 | 百炼 ASR 两条路（同步 / filetrans）实测 |
| 2026-08-29 | A | [video-generation](../../ai-media-api-integration/references/video-generation.md) §2 | 千问 wan3 / MiniMax v2 视频全链路实测 |

> 2026-09-28 之前的行是从各篇证据日期回填的摘要，细节以各篇正文为准。

## 2026-10-25 · 组织迁移（非 API 复测）

插件 4.0.0：四个入口调整为五个，媒体正文独立，参考文件改为语义名称与链接；修订实现边界、知识复核策略与核算失败处理。已有 API 证据日期保持不变。文件对应见 [迁移清单](../../../MIGRATION.md)。


## 2026-10-25：官方型号与版本核对（入口 C）

补入 GPT 6.1 Sol、Claude Opus 4.8 / Fable 5 / 5.1、Gemini 3.5 / 3.7 Flash、Qwen3.8-27B、DeepSeek V4.1 Flash 的官方名称、版本归属与接入限制。正文按 [版本](model-versions.md)、[思考](reasoning.md#official-model-updates)、[工具](tools-and-server-tools.md#official-model-updates) 分工，矩阵和入口链接同步；新增事实均为官方文档，核对日期不是实测日期。Fable 5.1 网关记录与官方契约冲突单列待复核；没有发起付费/API 测试。skill 元数据更新为 2.2.1，插件仍为尚未发布的 4.0.0。


## 2026-10-25：OrcaRouter 小规模实测（入口 A）

完成目录读取及 8 次低输出上限非流式请求，详见 [验证记录](orcarouter-verification.md)。官方文档结论与网关观测分别保留；新增 Qwen 身份不一致待核实项。费用为网关报价合计，未对账。


## 2026-10-25：OrcaRouter 扩展验证（入口 A）

新增 51 次请求的 [脱敏证据与结论](orcarouter-extended-verification.md)，覆盖流式、schema 枚举对照、工具与思考参数；费用报价 $0.075768，错误响应无报价，不宣称免费。Qwen 身份与 Fable any/具名差异按网关事实记录，官方契约保留。llm-api-integration 元数据版本更新 2.2.2。


## 2026-10-25：Gemini 验证范围更正

按用户指定仅验证 google/gemini-3.8-flash、google/gemini-3.6-flash，追加 12 次请求及脱敏证据，9 个 200、3 个超时；已报告费用 $0.003712。历史 3.5/3.7 保留并明确非当前目标。未将超时、截断或缺失计数标为支持/零消耗。llm-api-integration 更新为 2.2.3。


## 2026-10-25：Gemini 3.6 结构化上限补测

按授权将输出上限提高至 1024，schema / 基线两条均 200 + STOP，分别 red / green；报价 $0.001750。保留原 384 截断证据，更新当前结论及待核实项。


## 2026-10-25：图片、PDF、effort 补测与支持汇总

新增 [53 次实测](orcarouter-multimodal-effort-verification.md)：18 个图片/PDF 读取精确匹配；35 档参数均 200、正常结束且答案正确，Fable 5.1 low/medium 额外解释单列格式不遵从。网关报价 $0.151，低于用户本轮 $1 预算，未对账。新增 [当前支持汇总](model-support-status.md)、脱敏证据和可复现附件；Qwen 身份及 Fable 工具差异保留。skill 版本 2.2.4。


## 2026-10-25：Claude Sonnet 4.6 / Opus 4.6

补齐 26 条网关测试及支持汇总：图片/PDF、文本流、四档 effort、思考关闭、schema 对照、auto 与强制工具。两款 adaptive+low 的具名/any 未强制，Sonnet high/max 格式偏差单列。本轮报价 $0.076024，与前轮 $0.151 合计 $0.227024，未对账。skill 元数据更新 2.2.5。


## 2026-10-25：Gemini 3.8 超时项授权重试

5 次请求全 200 / STOP；工具与 schema 对照完成，预算 0 仍报告 132 思考 token。已更新支持汇总并保留旧超时和缺失计数。报价 $0.001850，预算周期累计 $0.228874，未对账。skill 版本 2.2.6。


## 2026-10-25：累计结果归并

将全部已完成验证归并到 11 条路由支持汇总及协议、thinking、工具、结构化主题当前结果；清理重复进展通知。待核实列表统一为当前状态，逐轮状态迁入结论历史，Gemini 已完成项不再作为待办。保留全部实测报告、脱敏证据、官方来源与范围限制；本次未新增 API 请求。skill 版本 2.2.7。

## 2026-10-26：火山套餐 Kimi K3.1 Pro（入口 A + C）

新增 [67 次远端验证](volcengine-kimi-k31-verification.md)、脱敏 JSON 与按阶段显式运行的探测脚本；对照 Kimi 和火山官方文档。更新型号版本、平台与能力矩阵、reasoning、工具、结构化、协议/多模态、用量观测及待核实项。Responses 47 次（11 流式）、Chat 20 次；62 个 200、5 个诊断性 400，另记 1 次本地网络失败。确认图片/PDF、schema 与手动工具闭环，同时记录② tool_choice 未遵从、关闭思考通道异常、bogus→medium、store 默认 false。skill 元数据 2.2.8；插件仍为 4.0.0，未发布。

## 2026-10-26：Kimi 流式追加验证（入口 A）

新增 [24 次流式请求](volcengine-kimi-k31-stream-verification.md) 与脱敏证据，覆盖 Chat 七档 effort、多模态、JSON/schema、工具闭环/选择、双协议预算截断。22 个 200 建流（20 个正常结束、2 个预期截断）、2 个建流前 400。确认 Chat usage 重复快照，Responses tool_choice 在流式冲突中仍未遵从；同步主题正文、矩阵与待核实项，保留首轮历史范围。探测脚本新增 Chat SSE 重建和 phase7/8；skill 2.2.9，插件仍 4.0.0。

## 2026-10-26：插件 4.0.1 发布准备

同步插件清单与市场清单为 4.0.1，纳入上述 Kimi 接入及流式知识更新（LLM skill 2.2.9）。结构验证改为检查两个清单的语义版本一致，不再锁死历史 4.0.0；历史实测与版本记录保持原样。

## 2026-10-27：MiniMax H3 视频知识更新（入口 C + A）

核对官方指南及创建/查询/列表/取消/Context-IR/再生成/定价页，更新 [视频正文 FACT-MINIMAX-VIDEO-001–005](../../ai-media-api-integration/references/video-generation.md#minimax-h3-v2)、媒体矩阵、平台矩阵、OQ-041、核算 recording 与结论历史；新增 [脱敏证据](../../ai-media-api-integration/references/minimax-h3-evidence.json)。补齐 H3/Highspeed/Lite/Max、素材与比例约束，标记单尾帧及 resolution 默认值文档冲突；纠正视频秒数与折算 tokens 重复计费推断。唯一一次 H3 768P 4秒首尾帧任务成功，下载并检查107帧/4.458333秒MP4，API计量4秒、输入图2张；估价¥2，实扣未核。精简媒体 skill 入口与证据说明；统一 HTTP/任务双层错误检查，取消失败明确提示；删除“全行业视频均异步”的无依据概括。媒体 skill 更新至1.1.0，插件清单仍4.0.1。

## 2026-10-27：插件 4.0.2

同步插件清单与市场清单为 4.0.2，包含 MiniMax H3 知识更新与媒体接入表述优化；媒体 skill 保持 1.1.0。

## 2026-10-27 · Grok Imagine Video（入口 A/C，插件 4.0.3）

补齐模型/模式、帧锚点、音色、输出限制、分档价格与错误处理；收录 1.5 首尾帧静音成功样本及脱敏证据。归档初代全局下线结论，保留历史报价观测；同步媒体矩阵、OQ-034、媒体 skill 1.1.1、插件与市场版本 4.0.3。没有新增付费请求。

## 2026-10-27：Gemini 4 Argon 官方知识（入口 C）

依据官方模型页、Developer API 两套迁移指南与 Cloud 模型页，补入 FACT-ARGON 系列：统一窗口、Interactions 后台执行、GenerateContent continuation、思考预算渠道差异、采样、隐式缓存、空正文状态和阶段价格。正文按版本/协议/思考/平台/错误观测分工，入口及能力矩阵同步导航，旧 Flash 实测保留范围。未发起 API 请求，未将文档能力加入 OrcaRouter 已验证表。skill 2.2.10；插件与 marketplace 同步 4.0.5。
