export function formatToolCatalog(packages) {
    if (!packages.length)
        return 'Nenhuma ferramenta registrada no servidor.';
    return packages.map((group) => {
        const status = group.available ? '' : ' (indisponível)';
        const tools = group.tools.map((tool) => {
            const target = tool.target === 'windows' ? 'Windows' : tool.target === 'servidor' ? 'Servidor' : '';
            const approval = tool.approval_required === undefined || tool.approval_required === null ? '' :
                tool.approval_required ? ' · aprovação necessária' : ' · somente leitura';
            return `  ${tool.name}${target ? ` · ${target}` : ''}${approval}`;
        });
        return `${group.name}${status}\n${tools.join('\n')}`;
    }).join('\n\n');
}
const ANSI = {
    reset: '\x1b[0m',
    bold: '\x1b[1m',
    dim: '\x1b[2m',
    italic: '\x1b[3m',
    green: '\x1b[32m',
    cyan: '\x1b[36m',
    yellow: '\x1b[33m',
    gray: '\x1b[90m',
};
export function splitThoughtAndAnswer(raw) {
    if (!raw)
        return { thoughts: [], answer: '' };
    const thoughts = [];
    let text = raw.replace(/```(?:xml|json)?\s*\n?<(?:thought|think)>([\s\S]*?)<\/(?:thought|think)>\s*\n?```/gi, (_, inner) => {
        const cleaned = inner.trim();
        if (cleaned)
            thoughts.push(cleaned);
        return '';
    });
    text = text.replace(/<(?:thought|think)>([\s\S]*?)<\/(?:thought|think)>/gi, (_, inner) => {
        const cleaned = inner.trim();
        if (cleaned)
            thoughts.push(cleaned);
        return '';
    });
    // Captura bloco <thought> ainda aberto durante o streaming
    const openIdx = text.search(/<(?:thought|think)>/i);
    if (openIdx !== -1) {
        const pending = text.slice(openIdx).replace(/^<(?:thought|think)>/i, '').trim();
        if (pending)
            thoughts.push(pending);
        text = text.slice(0, openIdx);
    }
    return { thoughts, answer: text.trim() };
}
function styleInline(line) {
    return line
        .replace(/`([^`]+)`/g, `${ANSI.cyan}$1${ANSI.reset}`)
        .replace(/\*\*([^*]+)\*\*/g, `${ANSI.bold}$1${ANSI.reset}`)
        .replace(/\*([^*]+)\*/g, `${ANSI.italic}$1${ANSI.reset}`);
}
function formatTable(rows) {
    const parsed = rows
        .filter((r) => !/^\s*\|?\s*[-:| ]+\s*\|?\s*$/.test(r))
        .map((r) => r
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim()));
    if (parsed.length === 0)
        return [];
    const colCount = Math.max(...parsed.map((r) => r.length));
    const widths = Array.from({ length: colCount }, (_, colIdx) => Math.max(3, ...parsed.map((r) => (r[colIdx] || '').replace(/\*\*|\*/g, '').length)));
    const out = [];
    parsed.forEach((row, rowIdx) => {
        const line = Array.from({ length: colCount }, (_, colIdx) => {
            const cell = row[colIdx] || '';
            const plainLen = cell.replace(/\*\*|\*/g, '').length;
            const pad = ' '.repeat(Math.max(0, widths[colIdx] - plainLen));
            return styleInline(cell) + pad;
        }).join(' | ');
        out.push(`  ${line}`);
        if (rowIdx === 0) {
            out.push(`  ${ANSI.gray}${widths.map((w) => '─'.repeat(w)).join('─┼─')}${ANSI.reset}`);
        }
    });
    return out;
}
export function renderTerminalMarkdown(md) {
    if (!md)
        return '';
    const lines = md.replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inCode = false;
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (line.trim().startsWith('```')) {
            inCode = !inCode;
            const lang = line.trim().slice(3).trim();
            out.push(inCode
                ? `${ANSI.gray}┌── ${lang || 'codigo'}${ANSI.reset}`
                : `${ANSI.gray}└──${ANSI.reset}`);
            i += 1;
            continue;
        }
        if (inCode) {
            out.push(`${ANSI.gray}│${ANSI.reset} ${ANSI.cyan}${line}${ANSI.reset}`);
            i += 1;
            continue;
        }
        // Markdown table block
        if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*[-:| ]+\s*\|?\s*$/.test(lines[i + 1])) {
            const tableLines = [];
            while (i < lines.length && lines[i].includes('|')) {
                tableLines.push(lines[i]);
                i += 1;
            }
            out.push(...formatTable(tableLines));
            continue;
        }
        if (/^\s*---+\s*$/.test(line)) {
            out.push(`${ANSI.gray}${'─'.repeat(60)}${ANSI.reset}`);
            i += 1;
            continue;
        }
        const heading = line.match(/^(#{1,3})\s+(.*)$/);
        if (heading) {
            out.push(`${ANSI.bold}${ANSI.green}${heading[2].trim()}${ANSI.reset}`);
            i += 1;
            continue;
        }
        const bullet = line.match(/^(\s*)[-*]\s+(.*)$/);
        if (bullet) {
            out.push(`${bullet[1]}• ${styleInline(bullet[2])}`);
            i += 1;
            continue;
        }
        out.push(styleInline(line));
        i += 1;
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
