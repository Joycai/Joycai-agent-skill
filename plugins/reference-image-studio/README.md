# 参考图工作室

支持 Codex 与 Claude，共用同一套 skills。[安装与使用说明](../../README.md)。Codex 可在技能选择器中选择技能，或明确说“使用 `<skill-name>`”；本文 `/插件名:技能名` 示例用于 Claude Code。

插件包含八个 skill，既可直接出图，也可共用工作区内的可信参考索引。

## 1.10.0 更新

Dashboard 与 [Framebase 工作台](../../dashboard/README.md) 通过项目内的 `.studio/meta.json` 共享样本分类、采用状态和备注。已有项目执行一次 `build` 即可升级，不需要搬移图片。离线页新增“样本库”，可以按分类和采用状态筛选、搜索备注。服装与形态分组仍由 `.studio/categories.json` 独立保存。

## 1.9.1 更新

移除指定图片时默认直接删除文件，明确要求归档或只隐藏时才保留原图。删除前检查引用，删除后保留任务记录与 prompt。

## 1.9.0 更新

新增 LoRA 训练集技能，支持按目标张数制作或续补 SDXL、Anima、FLUX 数据集。样本与验收记录保存在 `training/{datasetId}/`，独立于 Dashboard。

## 1.8.0 更新

新增 `reference-image-render`。可以指定 Agent 内置工具或 MCP 生图代理，并按工具公开的模型能力优化提示词。使用 GPT Image 2、2.5 或 2.6 系列反复改款时，可先用黑白线稿确定设计，再用干净底稿和定稿线稿一次生成成品。

## 1.7.1 更新

浏览页按用途排列筛选和视图控件。缩略图统一预览比例、摘要行数与底部操作栏，文字设定使用紧凑资料行。已有项目重新 build 后即可查看。

## 1.7.0 更新

Dashboard 默认打开角色概览，展示当前项目的角色资料与概念图。侧栏展开服装分组，顶部路径同步显示形态与素材类型。浏览区支持调节缩略图大小、图文列表和并排对比。分类编辑器和浏览控件随浅色、深色或系统主题切换。已有项目重新运行 dashboard build 即可生成新版页面。

## 1.6.0 更新

Dashboard 默认跟随系统主题，可手动切换浅色和深色。新增“服装 / 形态”栏目，可按形态和素材类型归集素材，在页面中编辑分组、调整素材归属，并将结果保存到项目的 `.studio/categories.json`。现有项目重新 build 即可使用。

## 1.5.0 更新

Dashboard 增加「文字资料」页，可按角色设定、服装设定等自定义分类筛选 Markdown，搜索正文并查看原文。参考图附带的 Markdown 与 references 目录中的 Markdown 都可浏览。

修复 Windows 下 Dashboard 扫描任务、发现素材和读取归档状态时的路径错误。归档检查、归档与恢复也统一使用正斜杠格式的项目相对路径。

## 1.4.3 更新

增加 Codex 插件清单，与 Claude 共用六个 skills；补充双平台安装入口。此次仅调整打包和说明，skill 内容版本保持不变。

## 安装与调用

Claude Code 添加本仓库的 marketplace 后安装（Codex 步骤见根 README）：

```bash
claude plugin install reference-image-studio@joycai-agent-skill
```

Claude Code 显式调用：

```text
/reference-image-studio:reference-image-workspace
/reference-image-studio:reference-image-dashboard
/reference-image-studio:reference-image-repair
/reference-image-studio:reference-image-generate
/reference-image-studio:reference-image-render
/reference-image-studio:reference-image-lora-dataset
/reference-image-studio:reference-image-cosplay
/reference-image-studio:reference-image-cosplay-photo
```

| Skill | 用途 |
| --- | --- |
| `reference-image-workspace` | 初始化标准目录与 Dashboard，更新参考图片、文字描述和可信设定 |
| `reference-image-dashboard` | 浏览可信参考、逐次任务输入/输出/prompt 与保留结果，缩略图筛选与并排对比 |
| `reference-image-repair` | 提出具体修改计划，经用户确认或调整后修复成图 |
| `reference-image-generate` | 根据可信设定与样本，将文字描述或草图生成新图片 |
| `reference-image-lora-dataset` | 从参考图和文字设定制作 LoRA 训练集，检查一致性并按覆盖缺口补样 |
| `reference-image-render` | 通过内置工具或 MCP 代理出图，可按模型能力适配提示词 |
| `reference-image-cosplay` | 先审查并确认材质、结构与展示方案，再生成真实 cosplay 服装人台图 |
| `reference-image-cosplay-photo` | 按服装设计图或角色原画生成真人 cosplay 照片，模特照片可选 |

使用示例：

- 使用 reference-image-workspace 初始化当前工作区，用于参考驱动的图片创作。
- 使用 reference-image-lora-dataset，依据当前角色的正侧面设定图，把 SDXL 数据集 summer-coat 补到 40 张，优先补侧面动作和全身构图。
- 使用 reference-image-render，用 MCP 代理的 GPT Image 2 模型改这件外套。先在线稿上试袖口，定稿后用原图的配色和材质出成品。
- 使用 reference-image-workspace，将这些图片和文字说明更新到参考索引。
- 使用 reference-image-repair，先指出这张成图需要改哪些地方，等我确认后再修。
- 使用 reference-image-generate，根据仓库设定画一张角色在雨中奔跑的图片。
- 使用 reference-image-generate，保留这张草图的构图和动作，按仓库标准完成图片。
- 使用 reference-image-cosplay，根据这些角色原画和饰品特写，先提出真实材质及人台展示方案，确认后生成正侧背与细节图。
- 使用 reference-image-cosplay，在完整造型之外补充移除外裙的内层连体衣展示；也可以仅生成内层服装图。
- 使用 reference-image-cosplay-photo，按服装 V1 和这组模特面部照片生成一张全身漫展照，配饰和假发保持一致。
- 使用 reference-image-cosplay-photo，没有服装设计图，直接按这张角色原画生成清晨花园中的真人 cosplay 摄影，不指定模特。

使用 reference-image-cosplay-photo，根据已确认的 cosplay 设计图生成漫展、棚拍或户外真人照片；可提供模特四宫格锁定面部，也可不指定模特。没有预先设计图时可直接从角色原画转译成照片，不强制先做人台图。支持按本次场景表现天气与材质，并核对工具实际输出尺寸；照片生成默认直接执行已明确的请求。

Cosplay 人台展示默认包含全套服装、假发与配饰的正侧背视图及必要特写；内层展示为可选项。先审查参考并给出结构、材质、缺失依据与出图清单，用户补充和确认后再生成。角色原设定与本次真实化方案分开记录，缺少背面或隐藏结构时不将推断当作事实。

插件提供工作流程与初始化脚本，实际出图使用所在环境已有的图像能力。没有捆绑角色素材、供应商账户或密钥。生成图不会自动成为可信样本。

## 工作区初始化

需要 Python 3.9+，无第三方 Python 依赖。在本仓库根目录运行：

```bash
python3 plugins/reference-image-studio/skills/reference-image-workspace/scripts/init_workspace.py /path/to/workspace
```

脚本创建 `references/`、`inputs/`、`tasks/`、`retained/`、`.studio/`、`dashboard/`，兼容保留 `edits/`、`generations/`、`design_notes/`。只写入缺少的规则、索引和项目登记表，构建可离线打开的 `dashboard/index.html`；页面和缩略图可重建。已有项目 `AGENTS.md` 时，参考规则另存为 `REFERENCE_WORKSPACE.md`，由 skill 阅读后合并或链接；脚本不会自动修改原项目规则。重复运行保留已有素材和登记表，并刷新 Dashboard 快照。

初始化不是生成或修复的必要前置条件。用户本次提供的明确设定和参考也可直接使用；纯文字依据足够时无需补交图片。独立修复任务默认先确认修改清单；已授权范围内的纠偏无需重复确认。生成和修复均保留原件，输出按批次另存。

## 插件结构

```text
.claude-plugin/plugin.json
.codex-plugin/plugin.json
skills/
├── reference-image-workspace/   # 入口、初始化脚本与模板
├── reference-image-dashboard/   # 仓库结构、逐次记录、离线浏览与对比
├── reference-image-repair/      # 分析、计划、修复与核对
├── reference-image-generate/    # 文字或草图生成与核对
├── reference-image-lora-dataset/ # 按参考制作和补齐独立训练集
├── reference-image-render/      # 工具选择、模型提示词适配与线稿迭代
├── reference-image-cosplay/     # 角色服装真实化、人台展示与分层核对
└── reference-image-cosplay-photo/ # 真人穿着摄影、可选面部参考与场景材质核对
```

同时提供 `.claude-plugin/plugin.json` 和 `.codex-plugin/plugin.json`；两端安装相同的八个 skill，保留相互引用。各 skill 的 `agents/openai.yaml` 提供 Codex 界面元数据。

验证清单：在仓库根目录运行 `claude plugin validate .` 和 `claude plugin validate plugins/reference-image-studio`。

## 项目 Dashboard

初始化即提供本地 Dashboard：可信参考及限定说明、每次任务的输入/职责/实际传图、模型参数、prompt、输出和检查，以及用户明确保留的结果与来源链。失败尝试保留记录；手工新增但未登记的图片单列，不自动成为标准。

页面支持搜索、样本分类与采用状态筛选、模型筛选、原图放大、2–4 张并排对比和复制选择编号。网页勾选仅供挑选，正式保留或更新参考由用户在对话中确认后登记。所有素材留在项目内，无账户、网络服务或 CDN 依赖。

除独立训练集外，各创作 skill 在每次产出/失败后更新 task.json 并构建页面，已打开页面刷新即可查看。离线页是快照，不实时监控磁盘。已有项目保持原目录，按记录协议接入；未知的历史 prompt 或输入如实留空。完整目录、JSON 和命令见 [记录协议](skills/reference-image-dashboard/references/workspace-contract.md)。

```bash
python3 plugins/reference-image-studio/skills/reference-image-dashboard/scripts/dashboard.py build /path/to/workspace
```

用 `inspect <项目目录> --json` 只读查看待同步状态。使用 `meta-apply` 修改分类、采用状态或备注后再执行 `build`，已打开的离线页面需刷新。命令和冲突处理见 [样本整理记录协议](skills/reference-image-dashboard/references/workspace-contract.md#样本整理记录)。样本的“已采用”仅用于挑选，可信参考、明确保留和归档记录仍按原流程维护。

要求移除图片或清理指定试稿时，Dashboard 技能默认检查引用并直接删除图片文件，保留任务履历和 prompt，在“已删除”栏显示记录。明确要求归档或只隐藏时才原位保留图片，可从“已归档”恢复。见 [清理与归档流程](skills/reference-image-dashboard/references/cleanup-and-archive.md)。
