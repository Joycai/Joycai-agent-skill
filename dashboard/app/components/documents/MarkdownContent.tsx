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
  let rest = text
  let idx = 0

  // Match inline code, images, links, bold, italic, strikethrough
  const pattern =
    /(`[^`]+`|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*)/

  while (rest.length > 0) {
    const match = pattern.exec(rest)
    if (!match) {
      nodes.push(rest)
      break
    }
    if (match.index > 0) {
      nodes.push(rest.slice(0, match.index))
    }
    const token = match[0]
    const key = `${keyPrefix}-${idx++}`

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={key} className="md-inline-code">
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('![')) {
      const m = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(token)
      if (m) {
        const alt = m[1]
        const rawSrc = m[2].trim().replace(/^<|>$/g, '')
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
      } else {
        nodes.push(token)
      }
    } else if (token.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
      if (m) {
        const label = m[1]
        const rawHref = m[2].trim().replace(/^<|>$/g, '')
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
      } else {
        nodes.push(token)
      }
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key}>
          {renderInline(
            token.slice(2, -2),
            docPath,
            resolveImageUrl,
            onOpenDocument,
            key,
          )}
        </strong>,
      )
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <del key={key}>
          {renderInline(
            token.slice(2, -2),
            docPath,
            resolveImageUrl,
            onOpenDocument,
            key,
          )}
        </del>,
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key}>
          {renderInline(
            token.slice(1, -1),
            docPath,
            resolveImageUrl,
            onOpenDocument,
            key,
          )}
        </em>,
      )
    } else {
      nodes.push(token)
    }

    rest = rest.slice(match.index + token.length)
  }
  return nodes
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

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

    // Fenced code block
    const fence = /^(`{3,}|~{3,})\s*([^\s`~]*)?/.exec(trimmed)
    if (fence) {
      const marker = fence[1][0]
      const minLen = fence[1].length
      const lang = fence[2] || ''
      const codeLines: string[] = []
      i++
      while (i < lines.length) {
        if (
          lines[i].trim().startsWith(marker.repeat(minLen)) &&
          lines[i].trim().replaceAll(marker, '') === ''
        ) {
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
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const inner = renderInline(
        heading[2],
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
      const headers = splitTableRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i++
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
