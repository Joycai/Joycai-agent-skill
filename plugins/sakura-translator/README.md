# sakura-translator

基于 [SakuraLLM](https://github.com/SakuraLLM/SakuraLLM) 的日文 → 简体中文翻译插件（兼容 Codex、Claude Code 及通用 Agent Skills 宿主），通过 OpenAI 兼容接口（默认 `http://127.0.0.1:8080`）完成轻小说、Galgame、字幕、游戏文本等 ACGN 日中翻译任务。

## 包含技能

- `sakura-jp-zh`：探测本地或远程 SakuraLLM 服务、构造 v1.0 标准提示词与术语表（GPT 字典）、按单槽位 `n_ctx` 自动分块、维护多轮上下文并检测复读/退化重试。

## 快速开始

### 1. 安装与启用

- **Codex**：添加本仓库市场后安装 `sakura-translator@joycai-agent-skill`，或在技能选择器中选用 `sakura-jp-zh`。
- **Claude Code**：安装 `sakura-translator@joycai-agent-skill` 后，使用 `/sakura-translator:sakura-jp-zh` 或自然语言触发。
- **通用 Agent Skills 宿主**：将 `plugins/sakura-translator/skills/sakura-jp-zh/` 挂载到宿主的 skills 目录即可。

### 2. 环境变量

- `SAKURA_API_BASE`：SakuraLLM 服务地址，默认 `http://127.0.0.1:8080`（无需带 `/v1`）。
- `SAKURA_API_KEY`：可选，远程代理或鉴权网关的 Bearer Token。

### 3. CLI 脚本示例

脚本位于 `skills/sakura-jp-zh/scripts/sakura_translate.py`（仅依赖 Python 3 标准库）：

```bash
# 1. 探测模型与单槽位上下文预算
python3 skills/sakura-jp-zh/scripts/sakura_translate.py --probe

# 2. 翻译单段日文（带行内术语）
python3 skills/sakura-jp-zh/scripts/sakura_translate.py \
  --text "星野はアビドスの対策委員会の委員長だ。" \
  --term "星野->星野 #女性角色" \
  --term "アビドス->阿拜多斯 #学园名称"

# 3. 翻译文本文件并严格保持逐行对齐
python3 skills/sakura-jp-zh/scripts/sakura_translate.py \
  --input chapter01_jp.txt \
  --output chapter01_zh.txt \
  --glossary glossary.json \
  --preserve-lines
```

## 关键注意事项

1. **按实际 `n_ctx` 分块**：`llama.cpp` 启动多并发槽位（如 `total_slots = 16`）时，`/props` 中的单槽位 `n_ctx`（如 `1536`）往往远小于模型训练上限 `n_ctx_train`（如 `131072`）。请以 `/props` 返回的 `n_ctx` 为准控制单块大小与上下文轮数。
2. **显式采样参数**：`llama.cpp` 默认参数常为 `temperature=0.8`、`top_p=0.95`，不适合翻译。调用时应显式传入 `temperature=0.1`、`top_p=0.3`。
3. **v1.0 Prompt 规范**：使用 SakuraLLM v1.0 约定的 `system` 与 `user` 模板，术语表按 `原文->译文 #备注` 传入。详情见 [sakura-api-and-prompts.md](skills/sakura-jp-zh/references/sakura-api-and-prompts.md)。
