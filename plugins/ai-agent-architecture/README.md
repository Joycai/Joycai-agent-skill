# ai-agent-architecture

支持 Codex 与 Claude，共用同一套 skills。[安装与使用说明](../../README.md)。Codex 可在技能选择器中选择技能，或明确说“使用 `<skill-name>`”；本文 `/插件名:技能名` 示例用于 Claude Code。

<img src="assets/icon.png" alt="AI Agent Architecture：中央核心连接五个能力模块" width="160" height="160">

一个插件，五个按任务加载的 skill。插件安装名不变，4.0.0 调整了三个 skill 名称，并拆出媒体 API 接入。

| 任务 | 显式调用 |
| --- | --- |
| 聊天 API 接入、协议兼容、模型能力、流式与排错 | `/ai-agent-architecture:llm-api-integration` |
| 图片/视频生成与 ASR API、上传、轮询、产物与时间码 | `/ai-agent-architecture:ai-media-api-integration` |
| Agent 工具循环、执行权限、子代理、上下文与会话 | `/ai-agent-architecture:agent-runtime-architecture` |
| 凭据、端点、线路、模型参数配置及迁移 | `/ai-agent-architecture:llm-provider-config` |
| 用量、价格快照、成本统计与异步结算 | `/ai-agent-architecture:ai-usage-accounting` |

## 内容归属

- 协议字段、原始 usage 与厂商行为归 API 接入；媒体专有行为归媒体接入。
- 平台/模型能力矩阵给简明结论与正文链接；厂商按平台索引定位，不新增厂商 skill。
- 配置实体和画像结构归供应商配置；用量归一化后的价格和核算规则归成本核算。
- 工具执行、审批、取消与会话生命周期归 runtime。
- 知识维护规范由聊天 API skill 保存，媒体 skill 引用；只有维护请求才写回知识库。

入口只加载当前任务所需资料。参考实现与带日期的证据需区分，历史记录不代表当前所有端点的保证。单纯使用已有工具生成图片不触发 API 工程 skill；图片创作使用独立的 reference-image-studio 插件。

## 未发布知识更新（媒体 skill 1.1.12）

补充 [Wan 3.0 编辑／延长与 Token Plan 上传](skills/ai-media-api-integration/references/video-generation.md#wan3-video)：普通 Key 文件管理 URL → Plan Key 生成／轮询的成功实测、临时 OSS 失败边界、内容去重与 Base64 MD5、429 查询恢复、输入／输出时长拆分。同步脱敏证据、矩阵与待核实项；修正声音开关加价旧判断。此处只更新知识内容，插件发布版本与生成清单保持不变。

## 4.0.12 更新

依据 2026-12-18 核对的官方文档，补充 [GPT 6.3 Astra](skills/llm-api-integration/references/model-versions.md#gpt-63-astra)（及 Fast 档、272K/1.05M 分段上下文、Responses [Persistent Reasoning](skills/llm-api-integration/references/reasoning.md#gpt-63-astra) 与 `clock` 工具、原生音视频与 [`video_read`](skills/llm-api-integration/references/tools-and-server-tools.md#gpt-63-astra)、废弃 `pro`/`ultrafast` mode 及[分档价格](skills/llm-api-integration/references/errors-probing-observability.md#gpt-63-astra)），补齐 Gemini 4 全系（Carbon / Neon / Hydrogen / 已下线转路由的 Argon）在[平台渠道与隐式缓存](skills/llm-api-integration/references/platform-matrix.md#gemini-4-family)及[官方价格](skills/llm-api-integration/references/errors-probing-observability.md#gemini-4-family)中的对应说明，并在媒体 skill 补全 [Nano Banana 3](skills/ai-media-api-integration/references/image-generation.md#gemini-nano-banana-3)（`task`、`background` 枚举及分辨率/token 定价）与 [GPT Image 2.6](skills/ai-media-api-integration/references/image-generation.md#gpt-image-26)（沿用 2.5 计费与无附加费、默认 `complexity`）细节。LLM skill 内容版本为 2.2.13，媒体 skill 内容版本为 1.1.11；无 API 实测。

## 4.0.11 更新

依据 2026-12-09 核对的官方文档，补齐 [Gemini 4 系列](skills/llm-api-integration/references/model-versions.md#gemini-4-family)（Argon 弃用转路由至 Carbon + Carbon / Neon / Hydrogen）、MiniMax M4、GLM 5.4、[Gemini Nano Banana 3](skills/ai-media-api-integration/references/image-generation.md#gemini-nano-banana-3) 与 [Google Omni 1.2 Flash](skills/ai-media-api-integration/references/video-generation.md#gemini-omni-12-flash)。LLM skill 内容版本为 2.2.12，媒体 skill 内容版本为 1.1.10；无 API 实测。

## 4.0.10 更新

加入 [Qwen4-Max](skills/llm-api-integration/references/qwen4-max.md) 的百炼四协议接入知识，涵盖思考强度、摘要与密文回传、结构化输出、工具约束及显式缓存，修正旧款规则的适用范围。LLM skill 内容版本为 2.2.11。

## 4.0.9 更新

增加 Codex 插件清单，与 Claude 共用五个 skills；安装与更新步骤见仓库根 README。此次仅调整打包和说明，skill 内容版本保持不变。

## 4.0.8 更新

补充 GPT Image 2.6 Flare / Sunburst 官方文档知识，涵盖 complexity、标注编辑、SVG 与 GIF 输出，并记录指南和接口参考的差异。媒体 skill 1.1.9；未执行付费 API 实测。

## 4.0.7 更新

依据 2026-11-03 查阅的火山方舟官方文档，补齐 [Seedream 5.0 Pro / Flash 普通文生图与单／多参考图生图](skills/ai-media-api-integration/references/image-generation.md#seedream50-generation)契约，修正 Flash 流式能力与尺寸白名单误解，补充输入限制、默认参数、响应与 SDK 示例，同步媒体矩阵和结论历史。媒体 skill 内容版本为 1.1.8；未涉及交互式编辑，无新增 API 实测。

## 4.0.6 更新

依据 2026-11-03 查阅的千问AI平台官方文档，修正并补齐 [Qwen 文生图与编辑、Wan 2.7／Pro、Z-Image](skills/ai-media-api-integration/references/image-generation.md)的请求约束、默认参数、同步／异步响应及用量字段，同步媒体矩阵与待核实项，归档被替代的结论。媒体 skill 内容版本为 1.1.7；本次仅文档审查，无新增 API 实测。

## 4.0.5 更新

新增 Gemini 4 Argon [官方型号与能力](skills/llm-api-integration/references/model-versions.md#gemini-4-argon)及[协议迁移](skills/llm-api-integration/references/protocol-differences.md#gemini-4-argon)知识，区分 Developer API / Google Cloud、Interactions / GenerateContent、长输出与思考预算规则。均为 2026-10-27 核对的官方文档，未做 Argon API 实测。LLM skill 内容版本为 2.2.10。

## 4.0.1 更新

新增火山套餐 `kimi-k3.1-pro` 接入知识，包含 91 次请求的[协议与能力验证](skills/llm-api-integration/references/volcengine-kimi-k31-verification.md)、[流式补测](skills/llm-api-integration/references/volcengine-kimi-k31-stream-verification.md)、脱敏证据及按阶段运行的探测脚本。LLM skill 内容版本为 2.2.9；重点记录 Responses 工具选择约束、思考字段差异、SSE usage 快照及截断终态。

## 从 3.x 迁移

| 原调用 | 新调用 |
| --- | --- |
| `ai-agent-architecture:ai-agent-architecture` | `ai-agent-architecture:llm-api-integration`；媒体任务改用 `ai-agent-architecture:ai-media-api-integration` |
| `ai-agent-architecture:channel-route-model` | `ai-agent-architecture:llm-provider-config` |
| `ai-agent-architecture:llm-billing-model` | `ai-agent-architecture:ai-usage-accounting` |
| `ai-agent-architecture:agent-runtime-architecture` | 不变 |

更新自定义提示词、工作流与引用；旧入口不保留重复别名。原参考文件去掉历史编号，完整路径对应见 [迁移清单](MIGRATION.md)。已有问题编号与证据日期保留，文件迁移不刷新实测日期。

## 检查

在仓库根运行 `python3 plugins/ai-agent-architecture/scripts/validate_structure.py`，检查五个入口、清单版本、内部文件与锚点链接、迁移目标和参考资料可达性。再运行 `claude plugin validate plugins/ai-agent-architecture` 与 `claude plugin validate .` 检查插件格式。

路由场景和人工检查结果见 [验证记录](VALIDATION.md)。结构检查不能证明实际模型的自动选择效果，也不重新验证厂商 API。
