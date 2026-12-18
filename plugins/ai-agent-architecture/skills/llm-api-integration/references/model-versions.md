# 模型名称、版本归属与生命周期

本页以官方文档为主，核对日期按条目记录；火山 Kimi 的响应版本单独标为线路实测。页面未提供更新日期时，核对日期仅表示读取时间。主键仍为平台 × 协议 × 请求模型 ID；别名映射会变化，不能反推历史请求的实际后端。参数细节见 [思考补充](reasoning.md#official-model-updates) 与 [工具补充](tools-and-server-tools.md#official-model-updates)。

## 目录

- [GPT 6.1 Sol](#gpt-sol)
- [GPT 6.3 Astra](#gpt-63-astra)
- [Claude Opus 4.8、Fable 5 和 5.1](#claude-versions)
- [Gemini 3.5 和 3.7 Flash](#gemini-versions)
- [Gemini 4 系列（Argon / Carbon / Neon / Hydrogen）](#gemini-4-family)
- [Qwen4-Max](qwen4-max.md)
- [Qwen3.8-27B](#qwen-27b)
- [DeepSeek V4.1 Flash](#deepseek-flash)
- [Kimi K3.1 Pro](#kimi-k31)
- [MiniMax M4](#minimax-m4)
- [GLM 5.4](#glm-54)

<a id="gpt-sol"></a>
## GPT 6.1 Sol

**VER-OAI-001** — OpenAI 官方 ID 为 `gpt-6.1-sol`，不是 `gpt-6-sol` 的拼写别名。上下文 1,050,000、最大输出 128,000 token。工具调用使用 Responses；Chat Completions 仅支持不带工具的请求。不能继承旧 GPT-6 经 OrcaRouter ① 面的工具实测。

来源：[模型页](https://developers.openai.com/api/docs/models/gpt-6.1-sol)，定位模型说明与 token limits；[GPT-6 指南](https://developers.openai.com/api/docs/guides/latest-model)，GPT-6.1 Sol 小节。当前官方端点尚无本库实测。

<a id="gpt-63-astra"></a>
## GPT 6.3 Astra

**VER-OAI-002** — 📄【官方文档；核对 2026-12-18；无 API 实测】OpenAI 官方旗舰推理型号 ID 为 `gpt-6.3-astra`（2026-12-11 发布，`gpt-6.2-astra` 的直接后继），另提供高速档 `gpt-6.3-astra-fast`（Fast / priority 处理，官方称速度较前代提升约 25%）。

- **上下文与输出**：标准短上下文 **272,000 token**，长上下文最高支持 **1,050,000 token**（超 272K 后按长上下文阶梯对整条请求计费）；最大输出 **128,000 token**。
- **模态与核心新能力**：支持文本、图像、**原生音频**（直接感知语调变化、背景音与重叠语音，无需前置 ASR 转写）与**原生视频**（服务端 `video_read` 工具代理式变帧率检视）输入，输出文本；Responses API 新增 **Persistent Reasoning**（最长 24 小时后台持续自主推理）。
- **隔离边界**：不能继承旧版 `gpt-6-astra`（2026-09-26 OrcaRouter 网关记录）或 `gpt-6.1-sol` 的实测结论；不支持旧版 `reasoning.mode: "pro"` 与 `service_tier: "ultrafast"`。

交叉链接：[思考与 Persistent Mode](reasoning.md#gpt-63-astra)、[原生音视频与工具](tools-and-server-tools.md#gpt-63-astra)、[协议差异](protocol-differences.md#gpt-63-astra)、[分级价格](errors-probing-observability.md#gpt-63-astra)。来源：OpenAI 开发者文档（`developers.openai.com` GPT-6.3 Astra 模型页与迁移指南，2026-12-18 核对）。

<a id="claude-versions"></a>
## Claude Opus 4.8、Fable 5 和 5.1

**VER-ANT-001** — Claude API 的三个独立 ID：

| 型号 | API ID | 文档状态 | 上下文 / 最大常规输出 |
| --- | --- | --- | --- |
| Opus 4.8 | `claude-opus-4-8` | Active / legacy，仍可用 | 1M / 128K |
| Fable 5 | `claude-fable-5` | Active / legacy，仍可用 | 1M / 128K |
| Fable 5.1 | `claude-fable-5-1` | Fable 5 的后继版本 | 1M / 128K |

Opus 4.8 和 Fable 5 均为文字、图像输入，文字输出；不是图像生成模型。Fable 5 与 5.1 不能合为同一能力格，尤其强制工具调用不同。其他云平台的 ID 按其文档选取，不直接复制 Claude API ID。

来源：[Opus 4.8 概览](https://platform.claude.com/docs/en/models/opus-4-8/overview)，Specifications / Availability；[Fable 5 概览](https://platform.claude.com/docs/en/models/fable-5/overview)，同小节；[Fable 5.1 新特性](https://platform.claude.com/docs/en/models/fable-5-1/whats-new-fable-5-1)，基线与 Breaking changes。

<a id="gemini-versions"></a>
## Gemini 3.5 和 3.7 Flash

**VER-GGL-001 / 002** — 官方模型页（页面更新 2026-10-12）明确标记弃用：

| 请求 ID | 官方文档指定的转路由目标 | 原型号规格 |
| --- | --- | --- |
| `gemini-3.5-flash` | `gemini-3.6-flash` | 输入 1,048,576 / 输出 65,536 token |
| `gemini-3.7-flash` | `gemini-3.8-flash` | 输入 1,048,576 / 输出 65,536 token |

两款原型号均支持文字、图像、视频、音频、PDF 输入及文字输出；支持函数调用、结构化输出、搜索 grounding、代码执行、URL context；不支持图像生成、音频生成或 Live API。3.7 文档明确 thinking 档位为 low / medium / high，minimal 报错；本次未核实 3.5 的具体档位，不由 3.7 反推。它们不是 Flash-Lite、TTS 或 `gemini-3.5-transcribe`。

接入时记录请求 ID 与文档转路由目标，不能把今天调用旧 ID 当成旧权重的复测；第三方网关是否跟随转路由仍需单独核实。

来源：[3.5 Flash 模型页](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash)、[3.7 Flash 模型页](https://ai.google.dev/gemini-api/docs/models/gemini-3.7-flash)，页首 Deprecated 与规格表。较早的发布指南仍可能写 GA，生命周期以此次读到的模型页为准。

<a id="qwen-27b"></a>
## Qwen3.8-27B

**VER-QWN-001** — 官方权重仓库为 `Qwen/Qwen3.8-27B`，Apache-2.0。它是独立的 27B 模型，不是 `qwen3.8-max` / `qwen3.8-flash` 的别名。原生上下文 262,144，扩展至 1,000,000 需对应部署配置；不能将托管宣传的 1M 当作本地默认值。

官方卡提供图像和视频输入示例；自部署服务的请求 ID 可由部署配置决定。卡中将 Qwen Cloud 托管版描述为将提供的版本，本次没有核实其生产 API ID、可用区域或上线状态，不能自行造出 DashScope ID。JSON schema enforcement、服务端搜索与代码执行也不能继承 Max / Flash 的记录。

来源：[Qwen 官方模型卡](https://huggingface.co/Qwen/Qwen3.8-27B)，开头说明、Model Overview、Image / Video Input、Instruct Mode。思考参数见主题补充。

<a id="deepseek-flash"></a>
## DeepSeek V4.1 Flash

**VER-DS-001** — 官方请求 ID 为 `deepseek-flash`；核对日的版本是 **DeepSeek-V4.1-Flash-1017**。9 月 10 日发布 V4.1 Flash，10 月 17 日更新，调用名不变。`deepseek-v4-flash` 与 `deepseek-v4-flash-vision-exp` 对应的旧模型已退役，兼容请求当前也服务于 1017 版；不要自行改成未文档化的 `deepseek-v4.1-flash`。

官方规格列出 1M 上下文、最大输出 384K、视觉输入、JSON Output、Tool Calls、Responses 与 Anthropic 接口。JSON Output 不能直接解释为 JSON Schema strict。9 月 28 日旧 `deepseek-flash` 日志保留其日期和别名，不能改标为 1017 版实测；当时拒绝 `video_url` 也不能概括为当前无视觉能力。

来源：[更新日志](https://api-docs.deepseek.com/updates/)，2026-09-10 与 2026-10-17；[模型规格](https://api-docs.deepseek.com/quick_start/pricing/)，Model Details 与脚注 1。价格及峰谷时段会变，核算时重新读取报价页。

<a id="kimi-k31"></a>
## Kimi K3.1 Pro

**VER-KIMI-001** — 【官方文档，核对 2026-10-26】[Kimi K3.1 Pro 指南](https://platform.kimi.ai/docs/guide/kimi-k3-1-pro-quickstart) 使用 `kimi-k3.1-pro`，高速版 `kimi-k3.1-pro-highspeed` 是独立 ID。官方列 1M 上下文，`max_completion_tokens` 默认 131072、上限 1048576；采样固定 `temperature:1.0`、`top_p:0.95`、`n:1`、两项 penalty 为 0。接入通常省略采样字段。上述官方上限未在火山套餐压测，高速版也未测。

【火山套餐实测 2026-10-26】请求 `kimi-k3.1-pro`，两面共 62 个成功响应均回显 `kimi-k3-1-pro-261024`，不是请求 ID 拼写错误。分别保存请求名和响应版本，不能据此认证权重或自行替换配置中的请求名。范围及来源见 [平台条目](platform-matrix.md#kimi-k31-ark)；官方思考契约与套餐差异见 [reasoning](reasoning.md#kimi-k31-ark)。

<a id="gemini-4-argon"></a>
<a id="gemini-4-family"></a>
## Gemini 4 系列（Argon / Carbon / Neon / Hydrogen）

**FACT-ARGON-MODEL-001** — Google Developer API，`gemini-4-argon` 原为稳定型号（📄【官方文档；核对 2026-10-27；模型页更新 2026-10-14；无 API 实测】），**截至 2026-12-09 官方文档已标记弃用（Deprecated）**：已于 **2026-12-15** 起从 Google AI Studio 下线，发往 `gemini-4-argon` 的 API 请求按 Carbon 价格自动转路由至 `gemini-4-carbon`。建议新接入与存量代码显式迁移至 `gemini-4-carbon` 或 `gemini-4-neon`。输入支持文字、图片、视频、音频、PDF，输出文字；统一上下文为 1,048,576 token，输入、思考和输出共同占用，不能将 1M 输入与 1M 输出相加。常规同步与 long decode 的不同上限见 [协议正文](protocol-differences.md#gemini-4-argon)。

模型页列明函数调用、结构化输出、Google Search / Maps grounding、代码执行、URL context、File search、Computer use（Preview）、agentic video understanding（默认 static）；不支持图片生成、音频生成、Live API。支持 Batch、Flex、Priority。这里只记录模型能力声明，不保证任意工具组合或每个协议面的字段均可用，亦不认证第三方网关。

来源：[模型页](https://ai.google.dev/gemini-api/docs/models/gemini-4-argon)，`gemini-4-argon` 规格表及弃用通告；Google Cloud 的能力与协议声明独立见 [平台索引](platform-matrix.md#gemini-4-argon)。没有继承 Gemini 3.6 / 3.8 的网关实测。

**FACT-GEMINI4-MODEL-001** — 📄【官方文档；核对 2026-12-09；无 API 实测】Gemini 4 全系（Carbon / Argon / Neon / Hydrogen）共享 **1,048,576 token 统一上下文窗口**（输入 + 思考 + 历史 + 输出共同占用）。标准同步输出上限 65,536 token；通过 Interactions API（`background:true`）或支持 SDK 的自动 continuation 可启用 Long Decode，总输出可扩展至 1M 窗口上限。全系支持文字、图片、视频、音频、PDF 多模态输入与文字输出，原生支持函数调用、结构化输出、Google Search grounding、代码执行与 Computer use；≥4,096 token 的共享前缀自动触发隐式上下文缓存（命中后输入单价按文档享 95% 折扣）。

| 型号 | 官方 API ID | 定位与建议场景 | 文档状态 | 思考档位支持（详见 [reasoning](reasoning.md#gemini-4-argon)） |
| --- | --- | --- | --- | --- |
| Carbon | `gemini-4-carbon` | 旗舰深度推理：复杂架构、全仓验证、科研、安全审计 | Active | `low` / `medium`（默认）/ `high`（无 `xhigh`） |
| Argon | `gemini-4-argon` | 先行推理型号；2026-12-15 起已自动路由至 `gemini-4-carbon` | Deprecated | `low` / `medium`（默认）/ `high` |
| Neon | `gemini-4-neon` | 深度与效率均衡的中高阶型号；推荐替代 Gemini 3.1 Pro | Active | `low` / `medium` / `high`（默认）/ `xhigh` |
| Hydrogen | `gemini-4-hydrogen` | 高速低成本主力（日常编码、高并发子 Agent）；Flash 后继 | Active | `low` / `medium` / `high`（默认）/ `xhigh` |

协议细节见 [协议正文](protocol-differences.md#gemini-4-argon)，思考与采样废弃规则见 [思考正文](reasoning.md#gemini-4-argon)，[平台与缓存](platform-matrix.md#gemini-4-family)，[空正文与价格](errors-probing-observability.md#gemini-4-family)。

<a id="minimax-m4"></a>
## MiniMax M4

**FACT-MINIMAX-M4-MODEL-001** — 📄【官方文档；核对 2026-12-09；无 API 实测】官方 API 模型 ID 为 `MiniMax-M4`（第三方网关可能带供应商前缀，如 `minimax/minimax-m4`）。提供 Anthropic 兼容端点 `https://api.minimax.io/anthropic`（官方推荐，用于原生 thinking 块处理）与 OpenAI 兼容端点 `https://api.minimax.io/v1`。

- **架构与上下文**：原生多模态 MoE（总参 2.74T / 激活 66B）；支持 **1,000,000 token** 上下文窗口（MSA2）。`max_tokens` / `max_completion_tokens` 单次响应上限 **262,144**（官方建议重型生成/写文件单次控制在 131,072 以内）；思考 token 计入该输出上限。
- **模态与工具**：原生支持文本、图片、视频输入；输出文本、思考块与工具调用。支持客户端函数调用（针对简单工具调用会按需思考、可能跳过冗长思考块）以及服务端 `web_search`（Anthropic Messages 面 `web_search_20250305`；OpenAI Responses 面 `web_search`）。

思考档位与固定采样参数见 [思考正文](reasoning.md#minimax-m4)。来源：MiniMax 官方文档（`platform.minimax.io`，2026-12-09 查阅）。

<a id="glm-54"></a>
## GLM 5.4

**FACT-GLM54-MODEL-001** — 📄【官方文档；核对 2026-12-09；无 API 实测】智谱（BigModel / Z.ai）官方模型 ID 为 `glm-5.4`（Loop Transformer 架构），可通过 `https://open.bigmodel.cn/api/paas/v4` 或 `https://api.z.ai/api/paas/v4` 接入；支持 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages 三种协议面。

- **上下文与输出**：上下文窗口 **1,000,000 token**；最大输出 **128K（131,072）token**。输入支持文本、图片（`image_url` 多图块）、视频（`video_url`，大文件推荐公网 URL）与文件；输出为文本。
- **采样与流式推荐**：官方复杂任务与编码场景推荐 `temperature: 1`、`top_p: 0.95`；流式调用工具时推荐同时开启 `stream: true` 与 `tool_stream: true`。

强制思考、`reasoning_effort` 与 `clear_thinking` 默认行为见 [思考正文](reasoning.md#glm-54)。来源：智谱 BigModel / Z.ai 官方文档（2026-12-09 查阅）。
