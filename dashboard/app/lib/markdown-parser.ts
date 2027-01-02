export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'image'; alt: string; src: string }
  | { type: 'link'; label: string; href: string }
  | { type: 'strong'; children: InlineToken[] }
  | { type: 'em'; children: InlineToken[] }
  | { type: 'del'; children: InlineToken[] }

export type MarkdownBlock =
  | { type: 'code'; lang: string; code: string }
  | { type: 'hr' }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; tokens: InlineToken[] }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | { type: 'table'; headers: InlineToken[][]; rows: InlineToken[][][] }
  | { type: 'oversized_table'; raw: string }
  | { type: 'ul'; items: Array<{ tokens: InlineToken[]; checked?: boolean }> }
  | { type: 'ol'; items: InlineToken[][] }
  | { type: 'paragraph'; tokens: InlineToken[] }

export const MAX_TABLE_COLS = 40
export const MAX_TABLE_CELLS = 4000

export function stripFrontmatter(source: string): string {
  const match = source.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)
  return match ? source.slice(match[0].length) : source
}

export function isSafeExternalUrl(href: string): boolean {
  return /^https?:\/\//i.test(href.trim())
}

function findBalancedUrlEnd(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length) {
      i++
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      if (depth === 0) return i
      depth--
    } else if (ch === '\n' || ch === '\r') {
      return -1
    }
  }
  return -1
}

function findClosingSingleStar(text: string, openPos: number): number {
  for (let i = openPos + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length) {
      i++
      continue
    }
    if (ch === '`') {
      const codeEnd = text.indexOf('`', i + 1)
      if (codeEnd > i) {
        i = codeEnd
        continue
      }
    }
    if (ch === '\n' || ch === '\r') return -1
    if (ch === '*') {
      if (text[i + 1] === '*') {
        // skip bold marker pair
        i++
        continue
      }
      const prev = text[i - 1]
      if (prev && !/\s/.test(prev)) return i
    }
  }
  return -1
}

export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = []
  let pos = 0
  let textBuf = ''
  let noBacktick = false
  let noCloseBracket = false
  let noCloseParenUntil = -1
  let noSingleStarUntil = -1
  let noTripleStar = false
  let noDoubleStar = false
  let noDoubleTilde = false

  const lineEndFrom = (from: number): number => {
    const nl = text.indexOf('\n', from)
    const cr = text.indexOf('\r', from)
    if (nl === -1) return cr === -1 ? text.length : cr
    if (cr === -1) return nl
    return Math.min(nl, cr)
  }

  const flushText = () => {
    if (textBuf) {
      tokens.push({ type: 'text', value: textBuf })
      textBuf = ''
    }
  }

  while (pos < text.length) {
    const ch = text[pos]

    // Backslash escape for ASCII punctuation
    if (
      ch === '\\' &&
      pos + 1 < text.length &&
      /[\\`*_{}[\]()#+\-.!~|]/.test(text[pos + 1])
    ) {
      textBuf += text[pos + 1]
      pos += 2
      continue
    }

    // Inline code
    if (ch === '`' && !noBacktick) {
      const end = text.indexOf('`', pos + 1)
      if (end === -1) {
        noBacktick = true
      } else if (end > pos + 1) {
        flushText()
        tokens.push({ type: 'code', value: text.slice(pos + 1, end) })
        pos = end + 1
        continue
      }
    }

    // Image ![alt](url)
    if (ch === '!' && text[pos + 1] === '[' && !noCloseBracket) {
      const closeBracket = text.indexOf(']', pos + 2)
      if (closeBracket === -1) {
        noCloseBracket = true
      } else if (
        text[closeBracket + 1] === '(' &&
        closeBracket + 2 >= noCloseParenUntil
      ) {
        const closeParen = findBalancedUrlEnd(text, closeBracket + 2)
        if (closeParen !== -1) {
          flushText()
          const alt = text.slice(pos + 2, closeBracket)
          const src = text
            .slice(closeBracket + 2, closeParen)
            .trim()
            .replace(/^<|>$/g, '')
          tokens.push({ type: 'image', alt, src })
          pos = closeParen + 1
          continue
        }
        const lineEnd = lineEndFrom(closeBracket + 2)
        const nextClose = text.indexOf(')', closeBracket + 2)
        if (nextClose === -1 || nextClose >= lineEnd) {
          noCloseParenUntil = lineEnd
        }
      }
    }

    // Link [label](url)
    if (ch === '[' && !noCloseBracket) {
      const closeBracket = text.indexOf(']', pos + 1)
      if (closeBracket === -1) {
        noCloseBracket = true
      } else if (
        closeBracket > pos + 1 &&
        text[closeBracket + 1] === '(' &&
        closeBracket + 2 >= noCloseParenUntil
      ) {
        const closeParen = findBalancedUrlEnd(text, closeBracket + 2)
        if (closeParen !== -1) {
          flushText()
          const label = text.slice(pos + 1, closeBracket)
          const href = text
            .slice(closeBracket + 2, closeParen)
            .trim()
            .replace(/^<|>$/g, '')
          tokens.push({ type: 'link', label, href })
          pos = closeParen + 1
          continue
        }
        const lineEnd = lineEndFrom(closeBracket + 2)
        const nextClose = text.indexOf(')', closeBracket + 2)
        if (nextClose === -1 || nextClose >= lineEnd) {
          noCloseParenUntil = lineEnd
        }
      }
    }

    // Bold italic ***...***
    if (
      ch === '*' &&
      text[pos + 1] === '*' &&
      text[pos + 2] === '*' &&
      !noTripleStar
    ) {
      const end = text.indexOf('***', pos + 3)
      if (end === -1) {
        noTripleStar = true
      } else if (end > pos + 3) {
        flushText()
        tokens.push({
          type: 'strong',
          children: [
            {
              type: 'em',
              children: parseInline(text.slice(pos + 3, end)),
            },
          ],
        })
        pos = end + 3
        continue
      }
    }

    // Bold **...**
    if (ch === '*' && text[pos + 1] === '*' && !noDoubleStar) {
      const end = text.indexOf('**', pos + 2)
      if (end === -1) {
        noDoubleStar = true
      } else if (end > pos + 2) {
        flushText()
        tokens.push({
          type: 'strong',
          children: parseInline(text.slice(pos + 2, end)),
        })
        pos = end + 2
        continue
      }
    }

    // Strikethrough ~~...~~
    if (ch === '~' && text[pos + 1] === '~' && !noDoubleTilde) {
      const end = text.indexOf('~~', pos + 2)
      if (end === -1) {
        noDoubleTilde = true
      } else if (end > pos + 2) {
        flushText()
        tokens.push({
          type: 'del',
          children: parseInline(text.slice(pos + 2, end)),
        })
        pos = end + 2
        continue
      }
    }

    // Italic *...* with CommonMark-like whitespace flanking checks
    if (ch === '*' && text[pos + 1] !== '*' && pos >= noSingleStarUntil) {
      const next = text[pos + 1]
      if (next && !/\s/.test(next)) {
        const end = findClosingSingleStar(text, pos)
        if (end > pos + 1) {
          flushText()
          tokens.push({
            type: 'em',
            children: parseInline(text.slice(pos + 1, end)),
          })
          pos = end + 1
          continue
        }
        if (end === -1) {
          noSingleStarUntil = lineEndFrom(pos + 1)
        }
      }
    }

    textBuf += ch
    pos++
  }

  flushText()
  return tokens
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1)
  }
  const cells: string[] = []
  let buf = ''
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      buf += '|'
      i++
      continue
    }
    if (ch === '|') {
      cells.push(buf.trim())
      buf = ''
    } else {
      buf += ch
    }
  }
  cells.push(buf.trim())
  return cells
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('-') || !trimmed.includes('|')) return false
  return (
    /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed) ||
    /^\|?\s*:?-{3,}:?\s*\|$/.test(trimmed) ||
    /^\|\s*:?-{3,}:?\s*\|?$/.test(trimmed)
  )
}

export function parseMarkdown(
  content: string,
  options: { allowFrontmatter?: boolean } = {},
): MarkdownBlock[] {
  const source =
    options.allowFrontmatter === false ? content : stripFrontmatter(content)
  const lines = source.split(/\r?\n/)
  const blocks: MarkdownBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block (CommonMark: 0-3 leading spaces)
    const fence = /^ {0,3}(`{3,}|~{3,})\s*([^\s`~]*)?/.exec(line)
    if (fence) {
      const marker = fence[1][0]
      const minLen = fence[1].length
      const lang = fence[2] || ''
      const closeRe = new RegExp(`^ {0,3}${marker}{${minLen},}\\s*$`)
      const codeLines: string[] = []
      i++
      while (i < lines.length) {
        if (closeRe.test(lines[i])) {
          i++
          break
        }
        codeLines.push(lines[i])
        i++
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') })
      continue
    }

    // Horizontal rule
    if (/^(?:---+|[*]{3,}|___+)$/.test(trimmed)) {
      blocks.push({ type: 'hr' })
      i++
      continue
    }

    // Heading
    const heading = /^ {0,3}(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      const level = heading[1].length as 1 | 2 | 3 | 4 | 5 | 6
      const headingText = heading[2].replace(/\s+#+\s*$/, '').trim()
      blocks.push({ type: 'heading', level, tokens: parseInline(headingText) })
      i++
      continue
    }

    // Blockquote (never strip frontmatter recursively inside a quote)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseMarkdown(quoteLines.join('\n'), {
          allowFrontmatter: false,
        }),
      })
      continue
    }

    // Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const startIdx = i
      const headers = splitTableRow(line)
      i += 2
      const rows: string[][] = []
      let totalCells = headers.length
      let oversized = headers.length > MAX_TABLE_COLS
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (oversized) {
          i++
          continue
        }
        const row = splitTableRow(lines[i])
        totalCells += row.length
        if (
          row.length > MAX_TABLE_COLS ||
          totalCells > MAX_TABLE_CELLS ||
          headers.length * (rows.length + 1) > MAX_TABLE_CELLS
        ) {
          oversized = true
        } else {
          rows.push(row)
        }
        i++
      }
      if (oversized) {
        blocks.push({
          type: 'oversized_table',
          raw: lines.slice(startIdx, i).join('\n'),
        })
        continue
      }
      blocks.push({
        type: 'table',
        headers: headers.map((c) => parseInline(c)),
        rows: rows.map((row) => headers.map((_, cIdx) => parseInline(row[cIdx] ?? ''))),
      })
      continue
    }

    // Unordered list (including task items)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: Array<{ tokens: InlineToken[]; checked?: boolean }> = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*+]\s+/, '')
        const task = /^\[([ xX])\]\s+(.*)$/.exec(rawItem)
        if (task) {
          items.push({
            tokens: parseInline(task[2]),
            checked: task[1].toLowerCase() === 'x',
          })
        } else {
          items.push({ tokens: parseInline(rawItem) })
        }
        i++
      }
      blocks.push({ type: 'ul', items })
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: InlineToken[][] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^\s*\d+\.\s+/, '')))
        i++
      }
      blocks.push({ type: 'ol', items })
      continue
    }

    // Paragraph
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|```|~~~|>|[-*+]\s|\d+\.\s|---+$|[*]{3,}$|___+$)/.test(
        lines[i].trim(),
      ) &&
      !(
        lines[i].includes('|') &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      )
    ) {
      paraLines.push(lines[i].trim())
      i++
    }
    if (!paraLines.length) {
      paraLines.push(lines[i].trim())
      i++
    }
    blocks.push({ type: 'paragraph', tokens: parseInline(paraLines.join(' ')) })
  }

  return blocks
}
