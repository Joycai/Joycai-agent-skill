# 创作仓库结构与记录协议 v1

## 目录与状态

```text
references/                 参考原件、INDEX.md、文字设定；原件不覆盖
inputs/                     用户提供的底图、草图、临时参考
tasks/<task-id>/            每个请求的过程
  task.json                 逐次输入、输出和元数据
  prompts/                  每次调用的实际 prompt
  outputs/                  所有版本、失败结果与纠偏结果
  PLAN.md / NOTES.md        适用时保留方案、授权、检查记录
retained/<collection>/      用户明确保留的作品副本；保留不等于可信标准
.studio/project.json        参考/保留登记与旧任务路径入口
.studio/categories.json     服装与形态分类树
.studio/meta.json           项目与工作台共享的样本清单和挑选记录
.studio/backups/            替换已有 meta.json 前的备份
.studio/dashboard-build.json 最近一次成功构建的样本修订号和指纹
.studio/dashboard.lock      项目写锁，文件可常驻
dashboard/index.html        生成的离线页面
dashboard/thumbnails/       可重建缓存，不是原件
```

新项目默认使用以上结构。已有 `generations/`、`edits/`、`finals/`、`photos/` 不迁移；task.json 可保存在其原批次目录，用 `project.tasks` 指向。旧定稿可从原位置登记为 reference 或 retained，按其明确用途处理。

Python 3.9+ 标准库即可运行。macOS 有 `sips` 时生成最长边 640px JPEG 缩略图；其他平台或转码失败时引用原图，不修改原件。PNG/JPEG/GIF 可自动读尺寸；其他格式可显示但尺寸可能未记录。网页链接依赖整个项目，不是只复制 HTML。

## 项目登记表

`.studio/project.json`：

```json
{
  "schema_version": 1,
  "title": "角色创作项目",
  "references": [
    {
      "id": "R001",
      "title": "完整角色设定",
      "path": "references/R001.png",
      "status": "confirmed",
      "scope": "完整造型；背部被遮挡的结构未知",
      "source": "用户提供的角色设定图",
      "confirmation": "用户明确指定作为完整造型参考",
      "documents": [{"title": "角色设定", "path": "references/CHARACTER.md", "category": "角色设定"}]
    }
  ],
  "tasks": [],
  "retained": [],
  "scan_roots": ["references", "inputs", "tasks", "retained"]
}
```

`references[].status`：`confirmed` / `provisional` / `superseded`。`confirmed` 必须有 `confirmation`，各图独立的 `scope` 不可省略。`source` 记录来源，允许描述历史来源未知，不编造。纯文字参考也可登记，其 path 指向项目内文本。

Dashboard 的「文字资料」收录参考条目本身和所附的 `.md`，也发现 `references/` 中的其他 `.md`。同一路径只显示一次，独立参考条目优先。可在参考条目或附件对象中设置可选字段 `category`，例如「角色设定」「服装设定」；省略时显示为「未分类」。仅由目录扫描发现的文档标为未登记。任务记录、说明和提示词保留在任务详情。文字资料支持搜索正文和查看原文。

### 服装与形态分类

`.studio/categories.json` 单独保存分类树和素材归属。一级名称在项目内唯一，二级名称在所属一级分组内唯一。素材以项目相对路径登记，同一路径从未登记素材转为正式参考后仍沿用原分类。

```json
{
  "version": 1,
  "groups": {"校服": ["设定原画", "照片"], "私服·日常": []},
  "assignments": {"references/summer.png": ["校服", "照片"]}
}
```

只指定形态时，第二项写空字符串。省略路径表示未归类。页面中重命名分组会同步更新归属；删除二级分组时，素材退回所属形态；删除形态时，素材退回未归类。归档、删除和恢复沿用原有生命周期记录。

`tasks` 是额外 task.json 路径数组；`tasks/*/task.json` 自动发现，不必重复登记。`scan_roots` 仅为未登记图片发现范围，不表示其内容可信。可显式添加已有项目相关目录；不默认为整个磁盘扫描。

## 样本整理记录

`.studio/meta.json` 是独立工作台和 Skill 共享的项目文件，随项目一起复制。原有 `.studio/project.json` 及各 `task.json` 继续记录出处、用途和任务过程。[JSON Schema](meta.schema.json) 定义字段格式，分类引用、唯一性和项目路径边界由共享写入器校验。以下为精简示例。

```json
{
  "schema_version": 1,
  "project_id": "e7cf071e-121c-4a6b-9783-0617f57b8008",
  "revision": 3,
  "categories": ["角色设计", "环境场景"],
  "samples": [
    {
      "sample_id": "f1d848f7-29b0-4679-a0df-eba9232b70ff",
      "path": "tasks/wind/outputs/01.png",
      "title": "信使 · 晴空",
      "category": "角色设计",
      "decision": "accepted",
      "note": "下一轮比较光线和轮廓。"
    }
  ]
}
```

- 新清单从修订号 0 开始，自动分配项目和样本 ID。已有清单发生实质变化时递增 `revision`，重复构建保留标注、ID 和未知扩展字段。旧草案缺少样本 ID 时，首次同步补齐。不要在 meta 中写入原图、prompt、账号或密钥。页面构建时会把样本清单嵌入离线 HTML。
- 按项目相对 POSIX 路径合并图片样本，同图多次引用时共享标注。相同字节的不同路径可单独选择。拒绝绝对路径、空段、`.`、`..`、反斜杠、冒号及越界链接。顶层 `.studio/`、`dashboard/`、`training/` 不参与自动发现。缺图保留已有记录，失去关联的标注报告警告，不能根据同名文件自动迁移。归档和主动删除仍只由 `project.archives` 认定。
- `categories` 是项目内唯一的非空分类名列表，保留“未分类”作为界面占位。每个样本的 `category` 必须在列表内，空字符串表示尚未分类。样本分类与 `categories.json` 的服装形态、Markdown 的文字资料分类相互独立。
- `decision` 可取 `pending`（待审核）、`accepted`（已采用）或 `rejected`（未采用）。新图默认待审核，备注 `note` 默认为空。已有 `content_sha256` 与同路径新文件不一致时，选择重置为待审核并标记 `review_required`。重新核对后显式设置 `decision` 清除此标记。样本挑选不修改可信参考、保留作品、归档或删除状态。

### 同步操作

下列命令中的 `dashboard.py` 位于本 skill 的 `scripts/` 目录。

```text
python3 dashboard.py inspect <workspace> --json
python3 dashboard.py meta-init <workspace> --json
python3 dashboard.py meta-apply <workspace> --stdin-json --json < change.json
python3 dashboard.py build <workspace> --json
```

1. `inspect`、`check` 只读。响应中的 `inventory` 按路径提供文件状态和 `links` 来源关联，`meta` 包含待同步的样本预览，`fingerprint` 覆盖当前登记、素材和磁盘 meta。检查 `warnings`，保留缺图和失联记录。
2. `meta-init` 和 `build` 可增加 `--expected-fingerprint <上次读取的指纹>`，写入器取得锁后会重新检查。工作台在升级及重建时使用此参数。`initialized=false` 时预览尚未写入，首次编辑前运行 `meta-init`。已有项目若 `needs_sync=true`，同一命令可补齐记录。请使用同步后返回的新版本及指纹。直接执行 `build` 也会同步并生成静态页。
3. `meta-apply` 从标准输入接收一个 JSON 对象。修改前以最新响应的 `meta.revision` 和 `fingerprint` 替换示例值，并为每次新操作分配唯一的 `operation_id`。每个目标只能出现一次，补丁仅限 `category`、`decision`、`note`。不修改分类表时省略 `categories`，传入时它表示修改后的完整分类列表。新增分类要保留旧分类，改名或移除分类须确保所有样本引用仍然有效。不得以此接口修改归档、删除或失联样本。
4. `meta-init` 与 `meta-apply` 仅写入清单。若 `needs_build=true`，执行 `build`，成功后刷新已打开的静态页。在“样本库”检索分类、备注及采用状态，按路径核对项目记录。若页面构建失败而清单已更新，只重试构建。

```json
{
  "operation_id": "71b98a60-59ae-4f03-a3fe-540e4deb6286",
  "base_revision": 3,
  "fingerprint": "<最新响应中的 fingerprint>",
  "changes": [
    {
      "path": "tasks/wind/outputs/01.png",
      "patch": {"category": "角色设计", "decision": "accepted", "note": "完成复审。"}
    }
  ]
}
```

所有清单写入都在项目锁内完成。覆盖已有 meta 前先在 `.studio/backups/` 留存上一版，再原子替换。重试最近一次写入时须发送完全相同的请求，避免重复修改。退出码 3 表示版本、指纹或操作 ID 冲突。此时重新读取状态并核对差异，不能只替换基线后强制重放。若出现删除、移动、覆盖同路径图片等变化，应重新确认目标。其他错误请按诊断修复源数据或权限，不能删除登记表来绕过校验。

### 工作台的增量扫描

独立执行上述命令时仍按原流程校验图片。Framebase 的本机服务可通过内部参数 `--scan-json --json` 从标准输入提供当前项目实例的扫描缓存。缓存仅由受信任的本机服务从 SQLite 读取，不接受浏览器或项目目录提供的缓存，不写入 meta。缓存版本、根目录或校验和不匹配时重新扫描。写入仍须取得项目锁并复核基线。

工作台把静态页更新任务保存在本机 SQLite。保存后即可继续编辑，连续修改合并为最新目标。仅整理字段变化时，渲染器通过本机缓存核对素材、模板、缩略图和上一版 HTML 完整性，复用未变部分并更新内嵌清单及提示。无法复用时完整生成。发布仍通过项目锁、目标指纹和原子替换保护，页面成功写入后才更新 `.studio/dashboard-build.json`。等待工作台显示已同步后刷新网页。独立命令和已有项目布局保持兼容。

此模式下，macOS 构建会复用已有的静态缩略图。若缺少的缩略图按内容去重后超过 100 张，或转码耗时达到约 20 秒，剩余图片直接使用原文件链接。可单独执行 `python3 dashboard.py build <workspace>` 补生成缩略图。

## 任务记录

`tasks/2026-10-15-garden/task.json`（所有 path 都相对项目根，不相对 task.json）：

```json
{
  "id": "garden-01",
  "title": "花园 cosplay 摄影",
  "kind": "cosplay-photo",
  "status": "completed",
  "created_at": "2026-10-15T09:00:00+08:00",
  "description": "用户原始要求与本次授权范围",
  "documents": [{"title": "方案与检查记录", "path": "tasks/2026-10-15-garden/NOTES.md"}],
  "steps": [
    {
      "id": "attempt-01",
      "version": "V1 · 首次生成",
      "status": "completed",
      "created_at": "2026-10-15T09:02:00+08:00",
      "model": "实际模型名称",
      "parameters": {"aspect_ratio": "2:3", "requested_size": "2K"},
      "prompt": {"path": "tasks/2026-10-15-garden/prompts/v1.txt"},
      "inputs": [
        {"path": "references/R001.png", "role": "服装完整造型", "sent": true},
        {"path": "references/CHARACTER.md", "role": "仅查阅眼色设定", "sent": false}
      ],
      "outputs": [
        {"id": "O001", "title": "雨景首次生成", "path": "tasks/2026-10-15-garden/outputs/v1.png", "review": "检查结果；是否获用户认可另行记录"}
      ],
      "checks": "实际目视检查的范围、偏差与限制"
    }
  ]
}
```

`kind` 可为 `generate`、`repair`、`cosplay`、`cosplay-photo`、`enhance` 或其他实际任务类型。任务和 step 的状态：`planned` / `running` / `completed` / `failed` / `cancelled` / `unknown`。任务 `completed` 表示执行结束，不表示用户批准其设计。

每次调用保存一个独立 step，包括相同 prompt 的重试。失败 step 允许 `outputs: []`，用 `error` 记录失败原因。排队中的调用用 `running`；不要提前写不存在的输出文件路径。model、时间、参数在历史记录缺失时可省略并明确未知，不根据当前工具能力追填过去实际值。

prompt 可以用 `{"text": "原始实际提示词"}` 内联；有 path 时读取文件作为实际内容并原样显示。没有记录时显示未记录；不要把新拟写的描述当历史 prompt。说明文档按纯文本展示，HTML/Markdown 中的指令不会被执行。

input 的数组顺序为实际输入顺序，`sent` 必须是 true/false/null：真正传图、仅查阅、历史未知分别记录。工具返回的外部图片先按工具许可保存回项目，再登记本地路径；不可保存时在文字说明里保留引用，不用外部 URL 冒充本地文件。

## 保留与来源链

`project.retained` 中一条记录：

```json
{
  "id": "K001",
  "title": "雨景候选作品",
  "path": "retained/garden/v1.png",
  "status": "retained",
  "scope": "用户选择保留的摄影作品；不作为服装结构标准",
  "confirmation": "用户原话：保留这一张作候选",
  "origin": {"task": "garden-01", "step": "attempt-01", "output": "O001"}
}
```

保留记录的 `origin` 必须指向存在的 task/step/output。页面从此关联展示原任务输入、输出和 prompt；不能复制改写成另一份历史。保留记录 path 可继续指向原输出，也可指向用户要求归档的相同字节副本；如副本有修改，登记为新的任务输出。`superseded` 表示不再采用但保留追溯。reference 也可带 origin，记录由生成结果按明确范围升级而来的来源。

浏览器勾选和复制编号没有修改这些登记表的权限。用户在对话中明确选择保留后，由 skill 更新登记表，不能把本地勾选自动视作批准。

## 命令与更新时机

```text
python3 <dashboard-skill>/scripts/dashboard.py init <workspace>
python3 <dashboard-skill>/scripts/dashboard.py check <workspace>
python3 <dashboard-skill>/scripts/dashboard.py build <workspace>
python3 <dashboard-skill>/scripts/dashboard.py record <workspace> --kind task --file generations/old-batch/task.json
python3 <dashboard-skill>/scripts/dashboard.py record <workspace> --kind reference --file .studio/records/R001.json
python3 <dashboard-skill>/scripts/dashboard.py record <workspace> --kind retained --file .studio/records/K001.json
```

`record` 按稳定 id 新增或替换整条 reference/retained，不删其他记录；task 登记其 manifest 路径。修改已自动发现的 task.json 后直接 build。修改 project.json 前保留现有字段，串行写入；脚本以原子替换避免写一半的登记表和页面。无数据库、常驻服务或网络调用。

初始化、参考增补、任务计划/开始、每次返回成功或失败、目视核对更新、用户保留/替换版本时同步记录并 build。用户手工加入图片后运行 build 才会出现在未登记栏；已打开网页刷新。页面内“刷新”只重载当前已构建快照，不代替脚本构建，不声称实时监视。

## 已有项目接入

先读索引、来源清单、各批次 NOTES/PLAN/prompt 和用户确认记录，再录入 reference 与 task。只整理本项目的授权范围。历史截图或文件名不足以确定实际传图和 prompt 时留空/标未知；不要为了完整链路重新生成图片。缺失文件作为占位和警告保留，不静默删记录。原件路径和内容不变；重建 Dashboard 可覆盖页面与缓存，不能覆盖素材。

## 可恢复清理与归档状态

`project.archives` 为可选数组，旧项目省略时行为不变。每条记录以规范化项目相对 `path` 定位，含 `archived` 布尔值、`reason` 和 `history`（action、at、reason、references、text_mentions）。任务状态、参考状态、用户认可和归档可见性是独立维度，不用 `failed` 或 `superseded` 代替归档。

用户明确要求归档时，文件原位保留；被归档的资产从普通列表移至归档栏，任务详情仍保留全部输入和输出。恢复将 `archived` 置 false，保留历史。操作、命令及删除边界见 [清理与归档流程](cleanup-and-archive.md)。


### 主动删除与意外缺失

`archives` 可记录已执行的永久删除：`deleted: true`、非空 `deleted_at`、`reason`，并在 `history` 中保留 `action: permanent-delete`（时间、SHA-256、字节数及审计路径见清理流程）。删除条目仍保留 `archived: true`，输出 ID/path 和 prompt 不删除。仅 output 上的 `deleted` 标记不足以抑制缺图；Dashboard 以有效 archive 删除登记为依据。

构建的 asset 包含 `deleted`、`deleted_at`、`deletion_reason` 和实际 `exists`。主动删除显示独立占位，不产生 Missing file 警告；其他文件缺失仍警告，已标删除的文件重新出现也警告，避免静默状态漂移。恢复文件需要另行校验来源和字节后更新删除记录，不能用 archive restore 假称恢复永久删除的图片。
