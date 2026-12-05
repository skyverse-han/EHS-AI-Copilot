import { translate } from '@/i18n/translate';
import React, { useMemo } from 'react';

interface ReportRendererProps {
  content: string;
}

const ReportRenderer: React.FC<ReportRendererProps> = ({ content }) => {
  const rendered = useMemo(() => renderReport(content), [content]);

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-[900px] mx-auto py-8 px-6">
        <div className="report-document bg-bg-card rounded-2xl border border-border shadow-lg overflow-hidden">
          {/* Report header accent bar */}
          <div className="h-1" style={{ background: 'var(--brand-gradient)' }} />
          <div className="p-8 md:p-10">
            {rendered}
          </div>
          {/* Report footer */}
          <div className="border-t border-border/50 px-8 py-4 bg-bg-darkest/30">
            <div className="flex items-center justify-between text-xs text-text-muted">
              <span>{translate("ComplianceVault 合规管理系统")}</span>
              <span>{translate("本报告仅供内部参考")}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// ── Inline text rendering (bold, code, links) ──

const renderInline = (text: string): React.ReactNode[] => {
  const parts: React.ReactNode[] = [];
  // Match **bold**, `code`, and plain text
  const regex = /(\*\*(.+?)\*\*|`(.+?)`)/g;
  let lastIdx = 0;
  let match;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push(text.slice(lastIdx, match.index));
    }
    if (match[2]) {
      parts.push(
        <strong key={key++} className="font-semibold text-text-heading">{match[2]}</strong>
      );
    } else if (match[3]) {
      parts.push(
        <code key={key++} className="px-1.5 py-0.5 rounded bg-bg-active text-accent-primary text-xs font-mono">{match[3]}</code>
      );
    }
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }

  return parts.length > 0 ? parts : [text];
};

// ── Section number detection ──

const SECTION_NUMBERS: Record<string, string> = {
  '一': '01',
  '二': '02',
  '三': '03',
  '四': '04',
  '五': '05',
  '六': '06',
  '七': '07',
  '八': '08',
  '九': '09',
  '十': '10',
};

const getSectionNumber = (title: string): string | null => {
  // Match patterns like "一、" or "（一）"
  const match = title.match(/^([一二三四五六七八九十]+)[、．.]/);
  if (match) return SECTION_NUMBERS[match[1]] || null;
  return null;
};

// ── Main report renderer ──

const renderReport = (md: string): React.ReactNode[] => {
  const lines = md.split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  // Skip YAML frontmatter
  if (lines[0]?.startsWith('---')) {
    i = 1;
    while (i < lines.length && !lines[i].startsWith('---')) i++;
    i++;
  }

  while (i < lines.length) {
    const line = lines[i];

    // ── Table ──
    if (line.startsWith('|') && line.includes('|')) {
      const tableRows: string[][] = [];
      while (i < lines.length && lines[i].startsWith('|') && lines[i].includes('|')) {
        const cells = lines[i]
          .split('|')
          .filter(c => c.trim() !== '')
          .map(c => c.trim());
        // Skip separator row
        if (!cells.every(c => /^[-:]+$/.test(c))) {
          tableRows.push(cells);
        }
        i++;
      }
      if (tableRows.length > 0) {
        elements.push(
          <div key={key++} className="my-5 rounded-xl border border-border/60 overflow-hidden">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr>
                  {tableRows[0].map((cell, ci) => (
                    <th
                      key={ci}
                      className="px-4 py-3 text-left font-semibold text-text-heading bg-bg-darkest/60 text-xs uppercase tracking-wider border-b border-border"
                    >
                      {renderInline(cell)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tableRows.slice(1).map((row, ri) => (
                  <tr
                    key={ri}
                    className={`border-b border-border/30 transition-colors ${
                      ri % 2 === 0 ? 'bg-bg-card' : 'bg-bg-darkest/20'
                    } hover:bg-bg-hover/40`}
                  >
                    {row.map((cell, ci) => (
                      <td key={ci} className="px-4 py-2.5 text-text-primary text-sm">
                        {renderInline(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      continue;
    }

    // ── H1 — Report title ──
    if (line.startsWith('# ')) {
      const title = line.slice(2);
      elements.push(
        <div key={key++} className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-text-heading tracking-tight leading-relaxed">
            {renderInline(title)}
          </h1>
          <div className="mt-3 mx-auto w-16 h-0.5 rounded-full" style={{ background: 'var(--brand-gradient)' }} />
        </div>
      );
      i++;
      continue;
    }

    // ── H2 — Section heading ──
    if (line.startsWith('## ')) {
      const title = line.slice(3);
      const sectionNum = getSectionNumber(title);
      elements.push(
        <div key={key++} className="mt-10 mb-4 flex items-center gap-3">
          {sectionNum && (
            <span
              className="flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold text-white"
              style={{ background: 'var(--brand-gradient)' }}
            >
              {sectionNum}
            </span>
          )}
          <h2 className="text-base font-semibold text-text-heading tracking-tight flex-1">
            {renderInline(title.replace(/^[一二三四五六七八九十]+[、．.]\s*/, ''))}
          </h2>
          <div className="flex-1 h-px bg-border/50" />
        </div>
      );
      i++;
      continue;
    }

    // ── H3 — Sub-section ──
    if (line.startsWith('### ')) {
      const title = line.slice(4);
      elements.push(
        <h3 key={key++} className="text-sm font-semibold text-text-heading mt-6 mb-3 pb-1.5 border-b border-border/40">
          {renderInline(title)}
        </h3>
      );
      i++;
      continue;
    }

    // ── Horizontal rule ──
    if (line === '---') {
      elements.push(
        <hr key={key++} className="my-8 border-0 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
      );
      i++;
      continue;
    }

    // ── Blockquote ──
    if (line.startsWith('> ')) {
      elements.push(
        <blockquote
          key={key++}
          className="my-3 pl-4 py-2 border-l-3 border-accent-primary/60 bg-accent-primary/5 rounded-r-lg text-sm text-text-secondary italic"
        >
          {renderInline(line.slice(2))}
        </blockquote>
      );
      i++;
      continue;
    }

    // ── Checkbox ──
    if (line.startsWith('- [ ] ') || line.startsWith('- [x] ')) {
      const checked = line.startsWith('- [x] ');
      elements.push(
        <div key={key++} className="flex items-start gap-2.5 text-sm text-text-primary my-1.5 pl-1">
          <span className={`flex-shrink-0 mt-0.5 w-4 h-4 rounded border-2 flex items-center justify-center text-xs ${
            checked
              ? 'bg-success border-success text-white'
              : 'border-border text-transparent'
          }`}>
            {checked && '✓'}
          </span>
          <span className={checked ? 'line-through text-text-muted' : ''}>
            {renderInline(line.slice(6))}
          </span>
        </div>
      );
      i++;
      continue;
    }

    // ── Unordered list ──
    if (line.match(/^\s*-\s/)) {
      const indent = line.match(/^(\s*)/)?.[1]?.length || 0;
      const ml = indent > 0 ? 'ml-8' : 'ml-4';
      elements.push(
        <div key={key++} className={`text-sm text-text-primary my-1 ${ml} flex items-start gap-2`}>
          <span className="flex-shrink-0 mt-1.5 w-1.5 h-1.5 rounded-full bg-accent-primary/60" />
          <span>{renderInline(line.replace(/^\s*-\s*/, ''))}</span>
        </div>
      );
      i++;
      continue;
    }

    // ── Ordered list ──
    const olMatch = line.match(/^(\d+)\.\s+(.+)/);
    if (olMatch) {
      elements.push(
        <div key={key++} className="text-sm text-text-primary my-1.5 ml-4 flex items-start gap-2.5">
          <span className="flex-shrink-0 mt-0.5 w-5 h-5 rounded-full bg-accent-primary/10 text-accent-primary text-xs font-semibold flex items-center justify-center">
            {olMatch[1]}
          </span>
          <span className="flex-1">{renderInline(olMatch[2])}</span>
        </div>
      );
      i++;
      continue;
    }

    // ── Empty line ──
    if (line.trim() === '') {
      elements.push(<div key={key++} className="h-2" />);
      i++;
      continue;
    }

    // ── Paragraph ──
    elements.push(
      <p key={key++} className="text-sm text-text-primary leading-relaxed my-2">
        {renderInline(line)}
      </p>
    );
    i++;
  }

  return elements;
};

export default ReportRenderer;
