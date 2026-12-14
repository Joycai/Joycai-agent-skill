---
name: sakura-jp-zh
description: 调用本地或远程 SakuraLLM（OpenAI 兼容接口，默认 http://127.0.0.1:8080）进行日文到简体中文的高质量轻小说/ACGN/对话文本翻译，支持术语表（GPT 字典）、上下文衔接、按 n_ctx 自动分块以及复读/退化自动重试。当用户要求用 SakuraLLM、本地翻译模型、或翻译日文文本/小说/剧本/字幕/游戏文本到中文时使用。
metadata:
  version: "1.0.0"
  updated: "2026-12-14"
---

# SakuraLLM 日中翻译（`sakura-jp-zh`）

使用用户部署的 SakuraLLM OpenAI 兼容服务完成日文 → 简体中文翻译，兼顾术语一致性、上下文人称衔接与抗退化重试。

## 适用范围与平台适配

- **Codex**：在技能选择器中选择 `sakura-jp-zh`，或明确要求使用 `$sakura-jp-zh` / `sakura-jp-zh`。
- **Claude Code**：使用 `/sakura-translator:sakura-jp-zh`，或通过自然语言触发。
- **通用 Agent Skills 宿主**：按本文件流程调用脚本或直连 HTTP 接口即可，不依赖特定宿主的专用工具。
- **默认服务端点**：`http://127.0.0.1:8080`；若用户指定了其他地址，或环境中存在 `SAKURA_API_BASE`（以及可选的 `SAKURA_API_KEY`），以用户指定或环境变量为准。

## 核心原则

1. **禁止用宿主模型替代 SakuraLLM**：只要用户要求调用 SakuraLLM 进行翻译，必须实际请求 SakuraLLM HTTP API（禁止用当前对话模型自己“脑补翻译”冒充接口结果）。
2. **先探测再翻译**：首次调用前先探测 `GET /v1/models`（以及 `llama.cpp` 的 `GET /props`），获取真实 `model` ID 和单槽位 `n_ctx`。不要假设训练上下文 `n_ctx_train` 就是当前服务可用的 `n_ctx`（例如并发槽位下服务实际 `n_ctx` 可能仅为 `1536`）。
3. **严格使用 SakuraLLM v1.0 提示词与推荐采样参数**：
   - `temperature=0.1`、`top_p=0.3`（不要沿用 `llama.cpp` 默认的 `temperature=0.8`、`top_p=0.95`）。
   - 无术语表与有术语表的标准模板见 [SakuraLLM API 与提示词参考](references/sakura-api-and-prompts.md)。
4. **控制上下文与分块长度**：依据 `/props` 返回的 `n_ctx` 控制单块字符数和历史轮次，避免超窗截断或注意力迷失。
5. **保留原文格式与占位符**：保留空行、对话引号（「」/『』）、缩进、标签或代码占位符；对逐行文件或字幕/脚本翻译，启用逐行保护（`--preserve-lines`）。
6. **善用术语表（GPT 字典）**：用户提供术语表时按 `原文->译文 #备注` 注入；遇到长文或多次出现的专有名词/人名/称号时，先向用户确认或从已有资料整理术语表后再批量翻译。

## 标准调用流程

### 1. 探测本地 / 远程服务

优先使用脚本探测（仅依赖 Python 3 标准库）：

```bash
python3 "<skill目录>/scripts/sakura_translate.py" --probe
```

探测会返回 `model`、`n_ctx`、`total_slots` 与推荐的 `recommended_chunk_chars`。若服务不可达，立即如实报告地址和错误并停止，不私自改用宿主模型翻译。

### 2. 准备输入与术语表

- **纯文本**：直接通过 `--text` 或标准输入传入。
- **文件**：通过 `--input <输入路径> --output <输出路径>` 处理，避免把大段译文完整打印到终端后再人工抄写。
- **术语表**：支持两种形式，可组合使用：
  - 行内术语：`--term "星野->星野 #女性角色"`（可重复多次）。
  - 术语文件：`--glossary glossary.json`（`[{"src": "...", "dst": "...", "info": "..."}]`）或纯文本逐行 `原文->译文 #备注`。
  - 默认按当前分块文本自动过滤命中术语以节省 `n_ctx`；如需全量注入可加 `--full-glossary`。

### 3. 执行翻译

```bash
# 翻译文本片段
python3 "<skill目录>/scripts/sakura_translate.py" \
  --text "「おはよう、先輩！今日もいい天気ですね。」" \
  --term "先輩->学长 #男性前辈"

# 翻译文件（带上下文衔接与逐行对齐保护）
python3 "<skill目录>/scripts/sakura_translate.py" \
  --input source_jp.txt \
  --output translated_zh.txt \
  --glossary glossary.json \
  --preserve-lines
```

脚本内置行为：
- 自动按 `n_ctx` 计算分块上限，优先按空行/段落与换行边界切分，保留原始空行结构。
- 默认携带最近 `1` 轮（可通过 `--context-turns` 调整，设为 `0` 关闭）的 `(user, assistant)` 历史作为上文语境，且不传递冗余或过旧的术语表历史。
- 检测到 `finish_reason=length`、输出异常膨胀、高频 n-gram 复读或逐行数量不匹配时，自动按 `frequency_penalty=0.1` → `0.2`（配合 `temperature=0.15`）重试；开启 `--preserve-lines` 且多行块仍对齐失败时，会二分拆块重试直至单行。

### 4. 无 Python 环境时的回退直连

若当前沙箱禁用 Python 或缺少运行环境，直接使用 `curl` 或 PowerShell `Invoke-RestMethod`（注意显式指定 UTF-8 编码，避免中文/日文乱码）请求 `/v1/chat/completions`。完整命令模板与请求体格式见 [SakuraLLM API 与提示词参考](references/sakura-api-and-prompts.md)。

### 5. 译后检查与交付

- 核对译文是否完整（无漏翻、无整句残留假名、无复读死循环）。
- 核对术语表中的人名、专有名词、代词是否一致。
- 交付时说明实际使用的服务端点、模型 ID、检测到的 `n_ctx`、是否触发过退化重试以及输出文件路径（若写文件）。

## 参考资料

- [SakuraLLM API 与提示词参考](references/sakura-api-and-prompts.md)：v1.0 / v0.10 提示词模板、术语表格式、解码参数、`llama.cpp` 槽位预算及常见故障排查。
