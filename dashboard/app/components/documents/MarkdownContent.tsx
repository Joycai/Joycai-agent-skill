'use client'

import React, { useMemo } from 'react'
import {
  isMarkdownPath,
  resolveDocumentRelativePath,
} from '../../../shared/documents'
import {
  isSafeExternalUrl,
  parseMarkdown,
  type InlineToken,
  type MarkdownBlock,
} from '../../lib/markdown-parser'

function renderTokens(
  tokens: InlineToken[],
  docPath: string,
  resolveImageUrl: (docPath: string, href: string) => string | null,
  onOpenDocument: (path: string) => void,
  keyPrefix: string,
): React.ReactNode[] {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`
    switch (token.type) {
      case 'text':
        return token.value
      case 'code':
        return (
          <code key={key} className="md-inline-code">
            {token.value}
          </code>
        )
      case 'image': {
        const resolved = isSafeExternalUrl(token.src)
          ? token.src
          : resolveImageUrl(docPath, token.src)
        return resolved ? (
          <img
            key={key}
            className="md-image"
            src={resolved}
            alt={token.alt}
            loading="lazy"
          />
        ) : (
          <span key={key} className="md-missing-img">
            [图片: {token.alt || token.src}]
          </span>
        )
      }
      case 'link': {
        if (isSafeExternalUrl(token.href)) {
          return (
            <a
              key={key}
              className="md-link"
              href={token.href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {token.label}
            </a>
          )
        }
        const target = resolveDocumentRelativePath(docPath, token.href)
        if (target && isMarkdownPath(target)) {
          return (
            <button
              key={key}
              type="button"
              className="md-link md-doc-link"
              onClick={() => onOpenDocument(target)}
            >
              {token.label}
            </button>
          )
        }
        return (
          <span key={key} className="md-link-disabled">
            {token.label}
          </span>
        )
      }
      case 'strong':
        return (
          <strong key={key}>
            {renderTokens(token.children, docPath, resolveImageUrl, onOpenDocument, key)}
          </strong>
        )
      case 'em':
        return (
          <em key={key}>
            {renderTokens(token.children, docPath, resolveImageUrl, onOpenDocument, key)}
          </em>
        )
      case 'del':
        return (
          <del key={key}>
            {renderTokens(token.children, docPath, resolveImageUrl, onOpenDocument, key)}
          </del>
        )
    }
  })
}

function renderBlocks(
  blocks: MarkdownBlock[],
  docPath: string,
  resolveImageUrl: (docPath: string, href: string) => string | null,
  onOpenDocument: (path: string) => void,
  keyPrefix: string,
): React.ReactNode[] {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-${idx}`
    switch (block.type) {
      case 'code':
        return (
          <div key={key} className="md-code-block">
            {block.lang && <span className="md-code-lang">{block.lang}</span>}
            <pre>
              <code>{block.code}</code>
            </pre>
          </div>
        )
      case 'oversized_table':
        return (
          <div key={key} className="md-code-block">
            <span className="md-code-lang">表格过大，已切换为源码显示</span>
            <pre>
              <code>{block.raw}</code>
            </pre>
          </div>
        )
      case 'hr':
        return <hr key={key} className="md-hr" />
      case 'heading': {
        const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
        return (
          <Tag key={key} className={`md-h${block.level}`}>
            {renderTokens(block.tokens, docPath, resolveImageUrl, onOpenDocument, key)}
          </Tag>
        )
      }
      case 'blockquote':
        return (
          <blockquote key={key} className="md-blockquote">
            <div className="md-body">
              {renderBlocks(block.blocks, docPath, resolveImageUrl, onOpenDocument, key)}
            </div>
          </blockquote>
        )
      case 'table':
        return (
          <div key={key} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {block.headers.map((cell, cIdx) => (
                    <th key={cIdx}>
                      {renderTokens(cell, docPath, resolveImageUrl, onOpenDocument, `${key}-th-${cIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx}>
                        {renderTokens(cell, docPath, resolveImageUrl, onOpenDocument, `${key}-td-${rIdx}-${cIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      case 'ul':
        return (
          <ul key={key} className="md-list">
            {block.items.map((item, iIdx) => (
              <li
                key={iIdx}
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
                  {renderTokens(item.tokens, docPath, resolveImageUrl, onOpenDocument, `${key}-li-${iIdx}`)}
                </span>
              </li>
            ))}
          </ul>
        )
      case 'ol':
        return (
          <ol key={key} className="md-list md-ol">
            {block.items.map((tokens, iIdx) => (
              <li key={iIdx}>
                {renderTokens(tokens, docPath, resolveImageUrl, onOpenDocument, `${key}-oli-${iIdx}`)}
              </li>
            ))}
          </ol>
        )
      case 'paragraph':
        return (
          <p key={key} className="md-p">
            {renderTokens(block.tokens, docPath, resolveImageUrl, onOpenDocument, key)}
          </p>
        )
    }
  })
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
  const blocks = useMemo(() => parseMarkdown(content), [content])
  return (
    <div className="md-body">
      {renderBlocks(blocks, docPath, resolveImageUrl, onOpenDocument, 'md')}
    </div>
  )
}
