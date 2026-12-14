# SakuraLLM API 与提示词参考

对应上游仓库：[SakuraLLM/SakuraLLM](https://github.com/SakuraLLM/SakuraLLM)。

## 1. 服务端点与探测

SakuraLLM 常见通过 `llama.cpp`（`llama-server`）、`vLLM`、`Ollama` 或 Sakurallm 自带启动器暴露 OpenAI 兼容接口（默认 `http://127.0.0.1:8080`）：

1. **`GET /v1/models`**（通用 OpenAI 兼容端点）
   - 从 `data[0].id`（或 `models[0].model`）读取模型 ID，例如 `sakura-14b-qwen2.5-v1.0-iq4xs.gguf`。
   - 注意：`data[0].meta.n_ctx_train`（如 `131072`）仅代表模型训练时的最大上下文，**不代表当前服务的实际可用上下文**。
2. **`GET /props`**（`llama.cpp` 特有端点；非 `llama.cpp` 后端返回 404 时可忽略）
   - `default_generation_settings.n_ctx`：单个并发槽位（slot）的实际上下文上限（例如 `1536`）。
   - `total_slots`：并发槽位数（例如 `16`）。
   - `default_generation_settings.params`：服务侧默认采样参数（常见为 `temperature=0.8`、`top_p=0.95`，**不适合直接用于翻译**）。

### 单槽位 `n_ctx` 分块预算经验值

日文文本在 Qwen2.5 分词器下约 `0.8 ~ 1.3` token/字符，译成简体中文约 `0.7 ~ 1.2` token/字符。假设需要预留：
- 系统提示词 + 术语表 + 提示词前缀：约 `150 ~ 300` tokens
- 上一轮上下文（`user` + `assistant`）：约 `2 * chunk_tokens`（开启 1 轮历史时）
- 当前块输入 + 输出：约 `2.3 * chunk_tokens`

因此在 `n_ctx = 1536`、开启 `1` 轮上下文时，单块建议控制在 **220 ~ 300 日文字符**以内；关闭上下文（`--context-turns 0`）时可放宽到 **350 ~ 450 日文字符**。若 `n_ctx >= 4096`，单块可设为 `600 ~ 900` 字符。

## 2. SakuraLLM v1.0 标准提示词格式

适用于 `sakura-*-v1.0` 系列模型（包括 Qwen2.5-v1.0）。

### 2.1 System Prompt（固定）

```text
你是一个轻小说翻译模型，可以流畅通顺地以日本轻小说的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。
```

### 2.2 User Prompt（无术语表）

```text
将下面的日文文本翻译成中文：<日文原文>
```

### 2.3 User Prompt（携带术语表 / GPT 字典）

术语表每条格式为 `原文->译文` 或 `原文->译文 #备注`（按 `\n` 拼接；术语表为空时也可使用此模板或退回无术语表模板）：

```text
根据以下术语表（可以为空）：
<原文1->译文1 #备注1>
<原文2->译文2>
将下面的日文文本根据对应关系和备注翻译成中文：<日文原文>
```

## 3. 旧版模型（v0.9 / v0.10）兼容说明

若探测到模型名为 `v0.9` 或 `v0.10`：
- `v0.10` 同样支持术语表提示词；无术语表时可使用：
  - System：`你是一个轻小说翻译模型，可以流畅通顺地以日本轻小说的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。`
  - User：`将下面的日文文本翻译成中文：<日文原文>`
- `v0.9` 不支持术语表语法，请仅使用无术语表格式。

## 4. 术语表（GPT 字典）文件格式

`sakura_translate.py` 同时支持两种常见格式：

### JSON 格式（`.json`）

```json
[
  {
    "src": "星野",
    "dst": "星野",
    "info": "女性角色，自称おじさん（大叔）"
  },
  {
    "src": "アビドス",
    "dst": "阿拜多斯",
    "info": "学园名称"
  }
]
```

### 纯文本格式（`.txt` / `.tsv`）

```text
# 注释行会被忽略
星野->星野 #女性角色
アビドス->阿拜多斯 #学园名称
先生->老师
```

也兼容两列/三列 Tab 分隔（`src<TAB>dst[<TAB>info]`）。

## 5. 推荐推理参数与退化重试阶梯

| 参数 | 首轮默认 | 第 1 次重试 | 第 2 次重试 | 说明 |
| --- | --- | --- | --- | --- |
| `temperature` | `0.1` | `0.15` | `0.15` | 保持翻译稳定，避免发散 |
| `top_p` | `0.3` | `0.3` | `0.3` | 限制长尾采样 |
| `frequency_penalty` | `0.0` | `0.1` | `0.2` | 抑制复读与输出退化 |
| `max_tokens` | 按块预算 | 按块预算 | 按块预算 | 建议 `max(128, min(n_ctx // 2, int(len(text) * 2.2) + 96))` |

触发退化重试的典型信号：
1. `choices[0].finish_reason == "length"`（通常意味着输出陷入死循环或单块过长被截断）。
2. 输出字符数相对输入异常膨胀（例如译文长度超过原文 `3.5` 倍且超过 120 字符）。
3. 出现连续重复的短语/子串（如同一片段连续重复 4 次以上）。
4. 开启逐行对齐（`--preserve-lines`）时，输出非空行数与输入不一致。

## 6. 无 Python 时的直连请求示例

### PowerShell（Windows，强制 UTF-8 避免日文/中文乱码）

```powershell
$body = @{
  model = 'sakura-14b-qwen2.5-v1.0-iq4xs.gguf'
  messages = @(
    @{
      role = 'system'
      content = '你是一个轻小说翻译模型，可以流畅通顺地以日本轻小说的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。'
    }
    @{
      role = 'user'
      content = "将下面的日文文本翻译成中文：「おはよう、先輩！」"
    }
  )
  temperature = 0.1
  top_p = 0.3
  frequency_penalty = 0.0
  max_tokens = 256
} | ConvertTo-Json -Depth 5

$resp = Invoke-RestMethod `
  -Uri 'http://127.0.0.1:8080/v1/chat/completions' `
  -Method Post `
  -ContentType 'application/json; charset=utf-8' `
  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))

$resp.choices[0].message.content
```

### curl（Linux / macOS / Git Bash）

```bash
curl -sS http://127.0.0.1:8080/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "sakura-14b-qwen2.5-v1.0-iq4xs.gguf",
    "messages": [
      {"role": "system", "content": "你是一个轻小说翻译模型，可以流畅通顺地以日本轻小说的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。"},
      {"role": "user", "content": "将下面的日文文本翻译成中文：「おはよう、先輩！」"}
    ],
    "temperature": 0.1,
    "top_p": 0.3,
    "frequency_penalty": 0.0,
    "max_tokens": 256
  }'
```

## 7. 常见故障排查

- **连接被拒绝（Connection refused）**：确认 SakuraLLM 服务已启动并监听目标端口；若端口不同，传入 `--base-url` 或设置 `SAKURA_API_BASE`。
- **提示 context size exceeded**：当前单块或历史消息超过 `/props` 的 `n_ctx`，调小 `--chunk-chars` 或设 `--context-turns 0`。
- **Windows PowerShell 输出乱码**：直接传字符串给 `Invoke-RestMethod -Body` 在 Windows PowerShell 5.1 默认按 ISO-8859-1 编码，必须用 `[System.Text.Encoding]::UTF8.GetBytes($body)` 并配合 `application/json; charset=utf-8`。
- **译文遗留部分原文或人称错乱**：补充 `原文->译文 #角色性别/身份` 术语表，并保留 `--context-turns 1` 以提供前文人称语境。
