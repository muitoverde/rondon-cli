import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { devNull } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const MAX_READ_BYTES = 16384;
const MAX_LIST_ENTRIES = 120;
const IGNORED_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', '.angular', '.next']);
const BLOCKED_NAME_RE = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx)|credentials\.json|secrets?\..*)$/i;
const SECRET_CONTENT_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----|AIza[0-9A-Za-z_-]{20,}|sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{16,}|\b(?:API[_-]?KEY|SECRET|PASSWORD|PASSWD|SENHA|ACCESS[_-]?TOKEN)\s*[:=]\s*["']?[A-Za-z0-9_/+.-]{8,}/i;
const runFile = promisify(execFile);
function isInsideRoot(root, target) {
    const rel = path.relative(root, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function isBlockedRelative(rel) {
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    return parts.some((p) => IGNORED_DIRS.has(p) || BLOCKED_NAME_RE.test(p));
}
async function resolveSafePath(root, relInput) {
    const cleaned = (relInput || '.').trim() || '.';
    if (path.isAbsolute(cleaned)) {
        throw new Error('Caminho absoluto não permitido.');
    }
    const candidate = path.resolve(root, cleaned);
    if (!isInsideRoot(root, candidate)) {
        throw new Error('Caminho fora da pasta local.');
    }
    const real = await realpath(candidate);
    if (!isInsideRoot(root, real)) {
        throw new Error('Symlink fora da pasta local bloqueado.');
    }
    const rel = path.relative(root, real);
    if (rel && isBlockedRelative(rel)) {
        throw new Error('Arquivo ou diretório protegido por segurança.');
    }
    return real;
}
async function readSafeText(filename) {
    const st = await lstat(filename);
    if (!st.isFile()) {
        throw new Error('O caminho não é um arquivo.');
    }
    const file = await open(filename, 'r');
    try {
        const buffer = Buffer.alloc(MAX_READ_BYTES + 1);
        let total = 0;
        while (total < buffer.length) {
            const { bytesRead } = await file.read(buffer, total, buffer.length - total, total);
            if (!bytesRead)
                break;
            total += bytesRead;
        }
        const truncated = total > MAX_READ_BYTES;
        const slice = buffer.subarray(0, truncated ? MAX_READ_BYTES : total);
        if (slice.includes(0)) {
            throw new Error('Arquivo binário não suportado.');
        }
        const text = new TextDecoder('utf-8', { fatal: true }).decode(slice);
        if (SECRET_CONTENT_RE.test(text)) {
            throw new Error('Conteúdo bloqueado por conter credenciais.');
        }
        return truncated ? `${text}\n...(arquivo truncado em ${MAX_READ_BYTES} bytes)` : text;
    }
    finally {
        await file.close();
    }
}
export async function createLocalWorkspaceExecutor(workspace) {
    const root = await realpath(workspace);
    async function inspect(operation, args, signal) {
        try {
            signal?.throwIfAborted();
            const input = (args && typeof args === 'object' && !Array.isArray(args))
                ? args
                : {};
            if (operation === 'listar_arquivos_locais') {
                const target = await resolveSafePath(root, typeof input.path === 'string' ? input.path : '.');
                const entries = await readdir(target, { withFileTypes: true });
                const visible = entries
                    .filter((e) => !IGNORED_DIRS.has(e.name) && !BLOCKED_NAME_RE.test(e.name))
                    .slice(0, MAX_LIST_ENTRIES)
                    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
                return {
                    success: true,
                    content: visible.length ? visible.join('\n') : '(diretório vazio)',
                };
            }
            if (operation === 'ler_arquivo_local') {
                if (typeof input.path !== 'string' || !input.path.trim()) {
                    throw new Error('Informe o caminho relativo do arquivo.');
                }
                const target = await resolveSafePath(root, input.path);
                const content = await readSafeText(target);
                return { success: true, content };
            }
            if (operation === 'git_diff_local') {
                const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')));
                const res = await runFile('git', ['--no-optional-locks', 'diff', '--no-color'], {
                    cwd: root,
                    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : devNull },
                    timeout: 5000,
                    maxBuffer: MAX_READ_BYTES,
                    encoding: 'utf-8',
                    signal,
                    windowsHide: true,
                });
                const out = res.stdout || 'Nenhuma alteração local no git diff.';
                if (SECRET_CONTENT_RE.test(out)) {
                    throw new Error('Diff bloqueado por conter credenciais.');
                }
                return { success: true, content: out };
            }
            throw new Error('Operação local não suportada.');
        }
        catch (err) {
            return {
                success: false,
                content: err instanceof Error ? err.message : 'Operação bloqueada.',
            };
        }
    }
    return { id: randomUUID().replaceAll('-', ''), inspect };
}
