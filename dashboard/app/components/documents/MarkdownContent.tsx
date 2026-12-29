'use client'

import React from 'react'
import { resolveDocumentRelativePath, isMarkdownPath } from '../../../shared/documents'

function stripFrontmatter(source: string): string {
  const match = source.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)
  return match ? source.slice(match[0].length) : source
}

function isSafeExternalUrl(href: string): boolean {
  return /^https?:\/\//i.test(href.trim())
}

function renderInline(
  text: string,
  docPath: string,
  resolveImageUrl: (docPath: string, href: string) => string | null,
  onOpenDocument: (path: string) => void,
  keyPrefix: string,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  let idx = 0
  let pos = 0
  let textBuf = ''
  let noBacktick = false
  let noDoubleStar = false
  let noDoubleTilde = false
  let noCloseBracket = false
  let noCloseParen = false

  const flushText = () => {
    if (textBuf) {
      nodes.push(textBuf)
      textBuf = ''
    }
  }

  while (pos < text.length) {
    const ch = text[pos]
    const key = `${keyPrefix}-${idx}`

    // Inline code
    if (ch === '`' && !noBacktick) {
      const end = text.indexOf('`', pos + 1)
      if (end === -1) {
        noBacktick = true
      } else if (end > pos + 1) {
        flushText()
        nodes.push(
          <code key={key} className="md-inline-code">
            {text.slice(pos + 1, end)}
          </code>,
        )
        idx++
        pos = end + 1
        continue
      }
    }

    // Image ![alt](url)
    if (ch === '!' && text[pos + 1] === '[' && !noCloseBracket && !noCloseParen) {
      const closeBracket = text.indexOf(']', pos + 2)
      if (closeBracket === -1) {
        noCloseBracket = true
      } else if (text[closeBracket + 1] === '(') {
        const closeParen = findBalancedUrlEnd(text, closeBracket + 2)
        if (closeParen === -1) {
          noCloseParen = true
        } else {
          flushText()
          const alt = text.slice(pos + 2, closeBracket)
          const rawSrc = text
            .slice(closeBracket + 2, closeParen)
            .trim()
            .replace(/^<|>$/g, '')
          const resolved = isSafeExternalUrl(rawSrc)
            ? rawSrc
            : resolveImageUrl(docPath, rawSrc)
          if (resolved) {
            nodes.push(
              <img
                key={key}
                className="md-image"
                src={resolved}
                alt={alt}
                loading="lazy"
              />,
            )
          } else {
            nodes.push(
              <span key={key} className="md-missing-img">
                [图片: {alt || rawSrc}]
              </span>,
            )
          }
          idx++
          pos = closeParen + 1
          continue
        }
      }
    }

    // Link [label](url)
    if (ch === '[' && !noCloseBracket && !noCloseParen) {
      const closeBracket = text.indexOf(']', pos + 1)
      if (closeBracket === -1) {
        noCloseBracket = true
      } else if (closeBracket > pos + 1 && text[closeBracket + 1] === '(') {
        const closeParen = findBalancedUrlEnd(text, closeBracket + 2)
        if (closeParen === -1) {
          noCloseParen = true
        } else {
          flushText()
          const label = text.slice(pos + 1, closeBracket)
          const rawHref = text
            .slice(closeBracket + 2, closeParen)
            .trim()
            .replace(/^<|>$/g, '')
          if (isSafeExternalUrl(rawHref)) {
            nodes.push(
              <a
                key={key}
                className="md-link"
                href={rawHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                {label}
              </a>,
            )
          } else {
            const target = resolveDocumentRelativePath(docPath, rawHref)
            if (target && isMarkdownPath(target)) {
              nodes.push(
                <button
                  key={key}
                  type="button"
                  className="md-link md-doc-link"
                  onClick={() => onOpenDocument(target)}
                >
                  {label}
                </button>,
              )
            } else {
              nodes.push(
                <span key={key} className="md-link-disabled">
                  {label}
                </span>,
              )
            }
          }
          idx++
          pos = closeParen + 1
          continue
        }
      }
    }

    // Bold **...**
    if (ch === '*' && text[pos + 1] === '*' && !noDoubleStar) {
      const end = text.indexOf('**', pos + 2)
      if (end === -1) {
        noDoubleStar = true
      } else if (end > pos + 2) {
        flushText()
        nodes.push(
          <strong key={key}>
            {renderInline(
              text.slice(pos + 2, end),
              docPath,
              resolveImageUrl,
              onOpenDocument,
              key,
            )}
          </strong>,
        )
        idx++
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
        nodes.push(
          <del key={key}>
            {renderInline(
              text.slice(pos + 2, end),
              docPath,
              resolveImageUrl,
              onOpenDocument,
              key,
            )}
          </del>,
        )
        idx++
        pos = end + 2
        continue
      }
    }

    // Italic *...*
    if (ch === '*') {
      const end = text.indexOf('*', pos + 1)
      if (end > pos + 1 && !text.slice(pos + 1, end).includes('\n')) {
        flushText()
        nodes.push(
          <em key={key}>
            {renderInline(
              text.slice(pos + 1, end),
              docPath,
              resolveImageUrl,
              onOpenDocument,
              key,
            )}
          </em>,
        )
        idx++
        pos = end + 1
        continue
      }
    }

    textBuf += ch
    pos++
  }

  flushText()
  return nodes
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

const MAX_TABLE_COLS = 40
const MAX_TABLE_CELLS = 4000

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('-') || !trimmed.includes('|')) return false
  return /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed) ||
    /^\|?\s*:?-{3,}:?\s*\|$/.test(trimmed) ||
    /^\|\s*:?-{3,}:?\s*\|?$/.test(trimmed)
}

export function MarkdownContent({
  content,
  docPath,
  resolveImageUrl,
  onOpenDocument,
}: {
  content: string
  docPath: string
  resolveImageUrl: (docPath: string, href: string) => string | null
  onOpenDocument: (path: string) => void
}) {
  const lines = stripFrontmatter(content).split(/\r?\n/)
  const blocks: React.ReactNode[] = []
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
      blocks.push(
        <div key={`code-${i}`} className="md-code-block">
          {lang && <span className="md-code-lang">{lang}</span>}
          <pre>
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>,
      )
      continue
    }

    // Horizontal rule
    if (/^(?:---+|[*]{3,}|___+)$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="md-hr" />)
      i++
      continue
    }

    // Heading
    const heading = /^ {0,3}(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const headingText = heading[2].replace(/\s+#+\s*$/, '').trim()
      const inner = renderInline(
        headingText,
        docPath,
        resolveImageUrl,
        onOpenDocument,
        `h-${i}`,
      )
      const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      blocks.push(
        <Tag key={`h-${i}`} className={`md-h${level}`}>
          {inner}
        </Tag>,
      )
      i++
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      blocks.push(
        <blockquote key={`q-${i}`} className="md-blockquote">
          <MarkdownContent
            content={quoteLines.join('\n')}
            docPath={docPath}
            resolveImageUrl={resolveImageUrl}
            onOpenDocument={onOpenDocument}
          />
        </blockquote>,
      )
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
        blocks.push(
          <div key={`tbl-${i}`} className="md-code-block">
            <span className="md-code-lang">表格过大，已切换为源码显示</span>
            <pre>
              <code>{lines.slice(startIdx, i).join('\n')}</code>
            </pre>
          </div>,
        )
        continue
      }
      blocks.push(
        <div key={`tbl-${i}`} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((cell, cIdx) => (
                  <th key={cIdx}>
                    {renderInline(
                      cell,
                      docPath,
                      resolveImageUrl,
                      onOpenDocument,
                      `th-${i}-${cIdx}`,
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx}>
                      {renderInline(
                        row[cIdx] ?? '',
                        docPath,
                        resolveImageUrl,
                        onOpenDocument,
                        `td-${i}-${rIdx}-${cIdx}`,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    // Unordered list (including task items)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: Array<{ text: string; checked?: boolean }> = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*+]\s+/, '')
        const task = /^\[([ xX])\]\s+(.*)$/.exec(rawItem)
        if (task) {
          items.push({
            text: task[2],
            checked: task[1].toLowerCase() === 'x',
          })
        } else {
          items.push({ text: rawItem })
        }
        i++
      }
      blocks.push(
        <ul key={`ul-${i}`} className="md-list">
          {items.map((item, idx) => (
            <li
              key={idx}
              className={item.checked !== undefined ? 'md-task-item' : undefined}
            >
              {item.checked !== undefined && (
                <input
                  type="checkbox"
                  className="ui-cb"
                  checked={item.checked}
                  readOnly
                  tabIndex={-1}
                  aria-hidden="true"
                />
              )}
              <span>
                {renderInline(
                  item.text,
                  docPath,
                  resolveImageUrl,
                  onOpenDocument,
                  `li-${i}-${idx}`,
                )}
              </span>
            </li>
          ))}
        </ul>,
      )
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      blocks.push(
        <ol key={`ol-${i}`} className="md-list md-ol">
          {items.map((text, idx) => (
            <li key={idx}>
              {renderInline(
                text,
                docPath,
                resolveImageUrl,
                onOpenDocument,
                `oli-${i}-${idx}`,
              )}
            </li>
          ))}
        </ol>,
      )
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
    blocks.push(
      <p key={`p-${i}`} className="md-p">
        {renderInline(
          paraLines.join(' '),
          docPath,
          resolveImageUrl,
          onOpenDocument,
          `p-${i}`,
        )}
      </p>,
    )
  }

  return <div className="md-body">{blocks}</div>
}
