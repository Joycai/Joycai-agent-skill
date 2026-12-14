#!/usr/bin/env python3
"""SakuraLLM Japanese-to-Simplified-Chinese translation CLI (stdlib only)."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_BASE_URL = "http://127.0.0.1:8080"
SYSTEM_PROMPT_V1 = (
    "你是一个轻小说翻译模型，可以流畅通顺地以日本轻小说的风格将日文翻译成简体中文，"
    "并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。"
)
RETRY_SCHEDULE: list[tuple[float, float]] = [
    (0.0, 0.1),
    (0.1, 0.15),
    (0.2, 0.15),
]


def _configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8")


@dataclass(frozen=True)
class GlossaryEntry:
    src: str
    dst: str
    info: str = ""

    def format_line(self) -> str:
        if self.info:
            return f"{self.src}->{self.dst} #{self.info}"
        return f"{self.src}->{self.dst}"


@dataclass(frozen=True)
class ServerInfo:
    base_url: str
    model: str
    n_ctx: int | None
    total_slots: int | None
    recommended_chunk_chars: int


def _request_json(
    url: str,
    *,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    api_key: str = "",
    timeout: int = 120,
) -> dict[str, Any]:
    headers = {"Accept": "application/json"}
    data: bytes | None = None
    if payload is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code} calling {url}: {body}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Failed to connect to {url}: {exc.reason}") from exc


def compute_recommended_chunk_chars(n_ctx: int | None, context_turns: int) -> int:
    effective_ctx = n_ctx if (n_ctx is not None and n_ctx > 0) else 2048
    reserve = 320
    budget = max(256, effective_ctx - reserve)
    # Roughly 1.25 tokens/char input+output + ~2 tokens/char per retained context turn
    divisor = 2.6 + max(0, context_turns) * 2.2
    chars = int(budget / divisor)
    return max(120, min(chars, 900))


def probe_server(
    base_url: str,
    *,
    api_key: str = "",
    explicit_model: str = "",
    context_turns: int = 1,
    timeout: int = 15,
) -> ServerInfo:
    base = base_url.rstrip("/")
    models_resp = _request_json(f"{base}/v1/models", api_key=api_key, timeout=timeout)

    model = explicit_model
    if not model:
        data = models_resp.get("data") or []
        if data and isinstance(data[0], dict) and data[0].get("id"):
            model = str(data[0]["id"])
        else:
            models = models_resp.get("models") or []
            if models and isinstance(models[0], dict):
                model = str(models[0].get("model") or models[0].get("name") or "")
    if not model:
        raise RuntimeError(f"No model ID returned by {base}/v1/models")

    n_ctx: int | None = None
    total_slots: int | None = None
    try:
        props = _request_json(f"{base}/props", api_key=api_key, timeout=timeout)
        dgs = props.get("default_generation_settings") or {}
        if isinstance(dgs.get("n_ctx"), int):
            n_ctx = dgs["n_ctx"]
        if isinstance(props.get("total_slots"), int):
            total_slots = props["total_slots"]
    except RuntimeError as exc:
        if "HTTP 404" not in str(exc) and "HTTP 405" not in str(exc):
            raise

    return ServerInfo(
        base_url=base,
        model=model,
        n_ctx=n_ctx,
        total_slots=total_slots,
        recommended_chunk_chars=compute_recommended_chunk_chars(n_ctx, context_turns),
    )


def parse_term_line(line: str) -> GlossaryEntry | None:
    stripped = line.strip()
    if not stripped or stripped.startswith("#"):
        return None
    if "->" in stripped:
        src, rest = stripped.split("->", 1)
        if "#" in rest:
            dst, info = rest.split("#", 1)
            return GlossaryEntry(src=src.strip(), dst=dst.strip(), info=info.strip())
        return GlossaryEntry(src=src.strip(), dst=rest.strip())
    if "\t" in stripped:
        parts = [p.strip() for p in stripped.split("\t")]
        if len(parts) >= 2 and parts[0] and parts[1]:
            return GlossaryEntry(
                src=parts[0],
                dst=parts[1],
                info=parts[2] if len(parts) >= 3 else "",
            )
    raise ValueError(f"Invalid glossary entry line: {line!r} (expected 'src->dst #info')")


def load_glossary(glossary_path: str | None, inline_terms: list[str]) -> list[GlossaryEntry]:
    entries: list[GlossaryEntry] = []
    if glossary_path:
        path = Path(glossary_path)
        raw = path.read_text(encoding="utf-8")
        if path.suffix.lower() == ".json":
            data = json.loads(raw)
            if not isinstance(data, list):
                raise ValueError("JSON glossary must be a list of {src, dst, info?} objects")
            for item in data:
                if not isinstance(item, dict) or "src" not in item or "dst" not in item:
                    raise ValueError(f"Invalid JSON glossary item: {item!r}")
                entries.append(
                    GlossaryEntry(
                        src=str(item["src"]).strip(),
                        dst=str(item["dst"]).strip(),
                        info=str(item.get("info") or "").strip(),
                    )
                )
        else:
            for line in raw.splitlines():
                entry = parse_term_line(line)
                if entry is not None:
                    entries.append(entry)

    for term in inline_terms:
        entry = parse_term_line(term)
        if entry is not None:
            entries.append(entry)

    return [e for e in entries if e.src and e.dst]


def filter_glossary(entries: list[GlossaryEntry], text: str, include_all: bool) -> list[GlossaryEntry]:
    if include_all or not entries:
        return entries
    return [e for e in entries if e.src in text]


def build_user_prompt(text: str, glossary: list[GlossaryEntry]) -> str:
    if glossary:
        dict_block = "\n".join(e.format_line() for e in glossary)
        return (
            f"根据以下术语表（可以为空）：\n{dict_block}\n"
            f"将下面的日文文本根据对应关系和备注翻译成中文：{text}"
        )
    return f"将下面的日文文本翻译成中文：{text}"


def split_text_blocks(text: str, max_chars: int) -> list[tuple[bool, str]]:
    """Split text into (is_translatable, segment) blocks, preserving blank-line separators."""
    parts = re.split(r"(\n[ \t]*\n+)", text)
    segments: list[tuple[bool, str]] = []

    for idx, part in enumerate(parts):
        if not part:
            continue
        if idx % 2 == 1:
            segments.append((False, part))
            continue

        if len(part) <= max_chars:
            segments.append((True, part))
            continue

        # Split oversized paragraph on single line breaks first, then sentence/char boundaries.
        lines = part.split("\n")
        current: list[str] = []
        current_len = 0

        for line in lines:
            if len(line) > max_chars:
                if current:
                    segments.append((True, "\n".join(current)))
                    current = []
                    current_len = 0
                for sub in _split_long_line(line, max_chars):
                    segments.append((True, sub))
                continue

            added = len(line) + (1 if current else 0)
            if current and current_len + added > max_chars:
                segments.append((True, "\n".join(current)))
                current = [line]
                current_len = len(line)
            else:
                current.append(line)
                current_len += added

        if current:
            segments.append((True, "\n".join(current)))

    return segments


def _split_long_line(line: str, max_chars: int) -> list[str]:
    pieces: list[str] = []
    remaining = line
    sentence_break = re.compile(r"[。！？!?…」』\n]")
    while len(remaining) > max_chars:
        window = remaining[:max_chars]
        cut = -1
        for m in sentence_break.finditer(window):
            cut = m.end()
        if cut < max_chars // 3:
            cut = max_chars
        pieces.append(remaining[:cut])
        remaining = remaining[cut:]
    if remaining:
        pieces.append(remaining)
    return pieces


def has_repetition_degradation(text: str) -> bool:
    if len(text) < 48:
        return False
    # Detect >=4 consecutive identical substrings of length 4..24
    return bool(re.search(r"(.{4,24}?)\1{3,}", text))


def is_bad_translation(
    source: str,
    translated: str,
    finish_reason: str | None,
    preserve_lines: bool,
) -> str | None:
    if not translated.strip() and source.strip():
        return "empty_output"
    if finish_reason == "length":
        return "finish_reason_length"
    if len(translated) > max(120, int(len(source) * 3.5)):
        return "excessive_length"
    if has_repetition_degradation(translated):
        return "repetition_loop"
    if preserve_lines:
        src_lines = [ln for ln in source.splitlines() if ln.strip()]
        dst_lines = [ln for ln in translated.splitlines() if ln.strip()]
        if len(src_lines) != len(dst_lines):
            return f"line_count_mismatch({len(src_lines)}!={len(dst_lines)})"
    return None


def call_sakura_chunk(
    info: ServerInfo,
    chunk_text: str,
    *,
    glossary: list[GlossaryEntry],
    full_glossary: bool,
    history: list[tuple[str, str]],
    preserve_lines: bool,
    api_key: str,
    timeout: int,
) -> tuple[str, int, dict[str, int]]:
    matched_glossary = filter_glossary(glossary, chunk_text, full_glossary)
    messages: list[dict[str, str]] = [{"role": "system", "content": SYSTEM_PROMPT_V1}]
    for prev_src, prev_dst in history:
        messages.append({"role": "user", "content": build_user_prompt(prev_src, [])})
        messages.append({"role": "assistant", "content": prev_dst})
    messages.append({"role": "user", "content": build_user_prompt(chunk_text, matched_glossary)})

    max_tokens = max(128, int(len(chunk_text) * 2.2) + 96)
    if info.n_ctx is not None and info.n_ctx > 0:
        max_tokens = min(max_tokens, max(128, info.n_ctx // 2))

    last_error = ""
    total_usage = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
    retries_used = 0

    for attempt, (freq_pen, temp) in enumerate(RETRY_SCHEDULE):
        payload = {
            "model": info.model,
            "messages": messages,
            "temperature": temp,
            "top_p": 0.3,
            "frequency_penalty": freq_pen,
            "max_tokens": max_tokens,
        }
        resp = _request_json(
            f"{info.base_url}/v1/chat/completions",
            method="POST",
            payload=payload,
            api_key=api_key,
            timeout=timeout,
        )
        choice = (resp.get("choices") or [{}])[0]
        content = ((choice.get("message") or {}).get("content") or "").strip("\r\n")
        finish_reason = choice.get("finish_reason")
        usage = resp.get("usage") or {}
        for k in total_usage:
            total_usage[k] += int(usage.get(k) or 0)

        reason = is_bad_translation(chunk_text, content, finish_reason, preserve_lines)
        if reason is None:
            return content, retries_used, total_usage
        last_error = reason
        if attempt < len(RETRY_SCHEDULE) - 1:
            retries_used += 1

    # If preserve_lines failed on a multi-line chunk, bisect recursively down to single lines.
    lines = chunk_text.splitlines()
    if preserve_lines and len(lines) > 1 and last_error.startswith("line_count_mismatch"):
        mid = len(lines) // 2
        left_text = "\n".join(lines[:mid])
        right_text = "\n".join(lines[mid:])
        left_out, left_retries, left_usage = call_sakura_chunk(
            info,
            left_text,
            glossary=glossary,
            full_glossary=full_glossary,
            history=history,
            preserve_lines=True,
            api_key=api_key,
            timeout=timeout,
        )
        right_out, right_retries, right_usage = call_sakura_chunk(
            info,
            right_text,
            glossary=glossary,
            full_glossary=full_glossary,
            history=(history + [(left_text, left_out)])[-len(history):] if history else [],
            preserve_lines=True,
            api_key=api_key,
            timeout=timeout,
        )
        for k in total_usage:
            total_usage[k] += left_usage[k] + right_usage[k]
        return f"{left_out}\n{right_out}", retries_used + 1 + left_retries + right_retries, total_usage

    raise RuntimeError(f"SakuraLLM translation failed quality check after retries ({last_error})")


def translate_document(
    info: ServerInfo,
    text: str,
    *,
    glossary: list[GlossaryEntry],
    full_glossary: bool,
    chunk_chars: int,
    context_turns: int,
    preserve_lines: bool,
    api_key: str,
    timeout: int,
) -> dict[str, Any]:
    segments = split_text_blocks(text, chunk_chars)
    out_parts: list[str] = []
    history: list[tuple[str, str]] = []
    total_retries = 0
    chunk_count = 0
    usage_sum = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}

    for is_translatable, seg in segments:
        if not is_translatable:
            out_parts.append(seg)
            continue
        if not seg.strip():
            out_parts.append(seg)
            continue

        active_history = history[-context_turns:] if context_turns > 0 else []
        translated, retries, usage = call_sakura_chunk(
            info,
            seg,
            glossary=glossary,
            full_glossary=full_glossary,
            history=active_history,
            preserve_lines=preserve_lines,
            api_key=api_key,
            timeout=timeout,
        )
        out_parts.append(translated)
        history.append((seg, translated))
        chunk_count += 1
        total_retries += retries
        for k in usage_sum:
            usage_sum[k] += usage[k]

    return {
        "model": info.model,
        "base_url": info.base_url,
        "n_ctx": info.n_ctx,
        "chunks": chunk_count,
        "retries": total_retries,
        "usage": usage_sum,
        "translated": "".join(out_parts),
    }


def main(argv: list[str] | None = None) -> int:
    _configure_stdio()
    parser = argparse.ArgumentParser(
        description="Translate Japanese text to Simplified Chinese via SakuraLLM OpenAI-compatible API."
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("SAKURA_API_BASE", DEFAULT_BASE_URL),
        help=f"SakuraLLM base URL (default: $SAKURA_API_BASE or {DEFAULT_BASE_URL})",
    )
    parser.add_argument(
        "--api-key",
        default=os.environ.get("SAKURA_API_KEY", ""),
        help="Optional Bearer token (default: $SAKURA_API_KEY)",
    )
    parser.add_argument("--model", default="", help="Override model ID (auto-detected if omitted)")
    parser.add_argument("--probe", action="store_true", help="Probe service and print JSON info")
    parser.add_argument("--text", default="", help="Inline Japanese text to translate")
    parser.add_argument("--input", default="", help="Input file path, or '-' for stdin")
    parser.add_argument("--output", default="", help="Output file path (default: stdout)")
    parser.add_argument("--glossary", default="", help="Glossary file (.json or 'src->dst #info' text)")
    parser.add_argument(
        "--term",
        action="append",
        default=[],
        help="Inline glossary term in 'src->dst #info' format (repeatable)",
    )
    parser.add_argument(
        "--full-glossary",
        action="store_true",
        help="Send all glossary entries for every chunk instead of filtering per chunk",
    )
    parser.add_argument(
        "--chunk-chars",
        type=int,
        default=0,
        help="Max source characters per chunk (auto-computed from n_ctx if 0)",
    )
    parser.add_argument(
        "--context-turns",
        type=int,
        default=1,
        help="Previous translated chunks to retain as chat history (default: 1)",
    )
    parser.add_argument(
        "--preserve-lines",
        action="store_true",
        help="Enforce matching non-empty line counts per chunk (retries/bisects on mismatch)",
    )
    parser.add_argument("--timeout", type=int, default=120, help="HTTP timeout in seconds (default: 120)")
    parser.add_argument("--json-output", action="store_true", help="Emit JSON result metadata + translation")

    args = parser.parse_args(argv)
    info = probe_server(
        args.base_url,
        api_key=args.api_key,
        explicit_model=args.model,
        context_turns=max(0, args.context_turns),
        timeout=min(args.timeout, 30),
    )

    if args.probe:
        print(
            json.dumps(
                {
                    "base_url": info.base_url,
                    "model": info.model,
                    "n_ctx": info.n_ctx,
                    "total_slots": info.total_slots,
                    "recommended_chunk_chars": info.recommended_chunk_chars,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    if args.text and args.input:
        raise SystemExit("Pass either --text or --input, not both.")

    if args.text:
        source_text = args.text
    elif args.input == "-":
        source_text = sys.stdin.read()
    elif args.input:
        source_text = Path(args.input).read_text(encoding="utf-8")
    else:
        raise SystemExit("Provide --probe, --text, or --input <file|->.")

    glossary = load_glossary(args.glossary or None, args.term)
    chunk_chars = args.chunk_chars if args.chunk_chars > 0 else info.recommended_chunk_chars

    result = translate_document(
        info,
        source_text,
        glossary=glossary,
        full_glossary=args.full_glossary,
        chunk_chars=chunk_chars,
        context_turns=max(0, args.context_turns),
        preserve_lines=args.preserve_lines,
        api_key=args.api_key,
        timeout=args.timeout,
    )

    if args.output:
        Path(args.output).write_text(result["translated"], encoding="utf-8")

    if args.json_output:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    elif not args.output:
        print(result["translated"])
    else:
        print(
            json.dumps(
                {
                    "output": args.output,
                    "model": result["model"],
                    "chunks": result["chunks"],
                    "retries": result["retries"],
                    "usage": result["usage"],
                },
                ensure_ascii=False,
            )
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
