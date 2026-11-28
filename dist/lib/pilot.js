import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { devNull } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
export const PILOT_PROFILE_ID = 'muito-verde-0.1';
const MAX_OUTPUT = 8192;
const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:mv[_-]pilot[_-]secret|sk-[a-z0-9_-]{10,}|gh[pousr]_[a-z0-9]{10,}|bearer\s+[a-z0-9._~-]{8,}|[\w.-]+:\/\/[^\s/@:]+:[^\s/@]+@)|\b(?:api[_-]?key|password|passwd|senha|access[_-]?token|client[_-]?secret|secret)\s*["']?\s*[:=]\s*["']?\S/i;
const runFile = promisify(execFile);
function samePath(a, b) {
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function safePath(name) {
    return !SECRET.test(name) && name.split('/').every((part) => /^[a-z0-9_][a-z0-9_.-]{0,79}$/i.test(part) && !part.endsWith('.') &&
        !/^(?:node_modules|credentials|secrets|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
async function filePath(root, relative) {
    const candidate = path.join(root, relative);
    if (!samePath(await realpath(candidate), candidate) || !(await lstat(candidate)).isFile()) {
        throw new Error('Arquivo fora do workspace.');
    }
    return candidate;
}
async function readBounded(filename) {
    const file = await open(filename, 'r');
    try {
        const buffer = Buffer.alloc(MAX_OUTPUT + 1);
        let total = 0;
        while (total < buffer.length) {
            const { bytesRead } = await file.read(buffer, total, buffer.length - total, total);
            if (!bytesRead)
                break;
            total += bytesRead;
        }
        if (total > MAX_OUTPUT)
            throw new Error('Arquivo acima do limite.');
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, total));
    }
    finally {
        await file.close();
    }
}
export async function createPilotExecutor(workspace) {
    const root = await realpath(workspace);
    const manifest = JSON.parse(await readBounded(await filePath(root, '.mv-pilot.json')));
    if (manifest?.purpose !== 'synthetic-pilot' || !Array.isArray(manifest?.files) ||
        manifest.files.length < 1 || manifest.files.length > 40 ||
        !manifest.files.every((name) => typeof name === 'string' && safePath(name))) {
        throw new Error('Workspace de demonstração inválido.');
    }
    const files = [...new Set(manifest.files)].sort();
    async function inspect(operation, args, signal) {
        try {
            signal?.throwIfAborted();
            if (!args || typeof args !== 'object' || Array.isArray(args))
                throw new Error('Argumentos inválidos.');
            const input = args;
            let content;
            if (operation === 'listar_arquivos' && !Object.keys(input).length) {
                const available = await Promise.all(files.map(async (name) => {
                    try {
                        await filePath(root, name);
                        return name;
                    }
                    catch {
                        return null;
                    }
                }));
                content = available.filter(Boolean).join('\n') || 'Nenhum arquivo de demonstração disponível.';
            }
            else if (operation === 'ler_arquivo' && Object.keys(input).length === 1 &&
                typeof input.path === 'string' && files.includes(input.path)) {
                content = await readBounded(await filePath(root, input.path));
            }
            else if (operation === 'git_diff' && !Object.keys(input).length) {
                const gitDirectory = path.join(root, '.git');
                if (!samePath(await realpath(gitDirectory), gitDirectory) || !(await lstat(gitDirectory)).isDirectory()) {
                    throw new Error('O workspace deve ter seu próprio repositório Git.');
                }
                for (const file of files) {
                    await filePath(root, file).catch((error) => {
                        if (error.code !== 'ENOENT')
                            throw error;
                    });
                }
                const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
                const result = await runFile('git', [
                    '--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=',
                    '--git-dir=.git', '--work-tree=.', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', 'HEAD', '--', ...files,
                ], {
                    cwd: root, env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : devNull },
                    timeout: 5000, maxBuffer: MAX_OUTPUT, encoding: 'buffer', signal, windowsHide: true,
                });
                content = new TextDecoder('utf-8', { fatal: true }).decode(result.stdout) ||
                    'Nenhuma alteração nos arquivos de demonstração.';
            }
            else {
                throw new Error('Operação indisponível.');
            }
            if (SECRET.test(content) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(content)) {
                throw new Error('Conteúdo bloqueado.');
            }
            return { success: true, content };
        }
        catch {
            return { success: false, content: 'Operação indisponível no workspace de demonstração.' };
        }
    }
    return { id: randomUUID().replaceAll('-', ''), inspect };
}
