#!/usr/bin/env node
import { jsx as _jsx } from "react/jsx-runtime";
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { Command } from 'commander';
import { render } from 'ink';
import { App } from './components/App.js';
import { downloadDistillation, fetchObservability, fetchProfiles, fetchSessions, fetchToolPackages, loginCli, pollCliDevice, startCliDevice, streamChat } from './lib/api.js';
import { formatToolCatalog, splitThoughtAndAnswer } from './lib/format.js';
import { clearAuth, loadConfig, saveConfig } from './lib/config.js';
import { createLocalWorkspaceExecutor } from './lib/local_executor.js';
import { createPilotExecutor, PILOT_PROFILE_ID } from './lib/pilot.js';
function openBrowser(url) {
    if (process.platform === 'win32') {
        spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    }
    else if (process.platform === 'darwin') {
        spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
    else {
        spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
}
async function runBrowserCodeLogin(apiBase) {
    const deviceName = os.hostname() || 'terminal';
    const osInfo = `${os.platform()} ${os.arch()}`;
    const { challenge_id, expires_in } = await startCliDevice(deviceName, osInfo);
    const authUrl = `https://admin.muitoverde.com.br/cli-login?challenge=${encodeURIComponent(challenge_id)}`;
    console.log('Abrindo CRM Muito Verde para confirmar este terminal...');
    console.log(`Se nao abrir automaticamente, acesse:\n${authUrl}\n`);
    console.log('Aguardando aprovacao no navegador...');
    openBrowser(authUrl);
    const deadline = Date.now() + (expires_in || 300) * 1000;
    while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000));
        const res = await pollCliDevice(challenge_id);
        if (res.status === 'approved' && res.hash_id) {
            const saved = saveConfig({
                apiBase,
                accessToken: res.access_token || '',
                hashId: res.hash_id,
                email: res.email || '',
                name: res.name,
                role: res.role || 'member',
            });
            console.log(`Login concluido: ${saved.email} (perfil: ${saved.role})`);
            return;
        }
    }
    throw new Error('Tempo limite de autorizacao expirado. Execute: rondon login');
}
const program = new Command();
program
    .name('rondon')
    .description('rondon.ia — CLI Agentico Muito Verde')
    .version('1.2.0')
    .option('-p, --prompt <texto>', 'Executa uma instrucao unica em modo headless')
    .option('-m, --model <modelo>', 'Sobrescreve o motor LLM padrao')
    .option('--workspace <caminho>', 'Diretório no servidor usado pelas ferramentas')
    .option('--pilot-workspace <caminho>', 'Workspace de demonstração no PC para execução local')
    .option('--no-local', 'Desativa o acesso somente leitura aos arquivos da pasta local')
    .action(async (opts) => {
    let cfg = loadConfig();
    const workspace = opts.workspace ?? process.cwd();
    if (opts.model) {
        cfg = saveConfig({ model: opts.model, previousModel: cfg.model === PILOT_PROFILE_ID ? cfg.previousModel : cfg.model });
    }
    if (!cfg.hashId) {
        console.error('Sessao nao autenticada. Execute: rondon login');
        process.exit(1);
    }
    const executor = opts.pilotWorkspace
        ? await createPilotExecutor(opts.pilotWorkspace)
        : opts.local === false
            ? undefined
            : await createLocalWorkspaceExecutor(workspace);
    if (opts.prompt) {
        let fullRaw = '';
        await streamChat({
            hashId: cfg.hashId,
            message: opts.prompt,
            workspace,
            model: cfg.model,
            sessionId: null,
            executor,
        }, {
            onToken: (delta) => {
                fullRaw += delta;
            },
            onProfile: (profile) => process.stderr.write(`Perfil ativo · ${profile.label}\n`),
            onToolStart: (name, _args, _runId, target) => process.stderr.write(`[RUN] ${name}${target ? ` · ${target === 'windows' ? 'Windows' : 'Servidor'}` : ''}\n`),
            onToolEnd: (name, output, _duration, _runId, success, target) => {
                const label = target ? ` · ${target === 'windows' ? 'Windows' : 'Servidor'}` : '';
                process.stderr.write(success === false ? `[ERR] ${name}${label} — ${output}\n` : `[OK] ${name}${label}\n`);
            },
            onToolError: (name, error) => process.stderr.write(`[ERR] ${name} — ${error}\n`),
            onError: (err) => {
                process.stderr.write(`Erro: ${err}\n`);
                process.exitCode = 1;
            },
        });
        const { answer } = splitThoughtAndAnswer(fullRaw);
        process.stdout.write(`${answer}\n`);
        return;
    }
    render(_jsx(App, { initialConfig: cfg, workspace: workspace, executor: executor }));
});
program
    .command('login')
    .description('Autentica no Orquestrador Rondon via CRM (admin.muitoverde.com.br) ou --email')
    .option('--email <email>', 'Login direto por e-mail autorizado na allowlist')
    .option('--name <nome>', 'Nome de exibicao')
    .option('--server <url>', 'URL da API Rondon (padrao: https://rondon-orc-m66yxzdiaa-uc.a.run.app)')
    .action(async (opts) => {
    const current = loadConfig();
    const apiBase = (opts.server || current.apiBase).trim().replace(/\/+$/, '');
    if (opts.server) {
        saveConfig({ apiBase });
    }
    if (!opts.email) {
        try {
            await runBrowserCodeLogin(apiBase);
        }
        catch (err) {
            console.error(`Falha no login: ${err instanceof Error ? err.message : String(err)}`);
            process.exit(1);
        }
        return;
    }
    const name = opts.name || opts.email.split('@')[0] || 'Operador';
    try {
        const res = await loginCli(name, opts.email);
        const saved = saveConfig({
            apiBase,
            hashId: res.hash_id,
            name: res.name,
            email: res.email || opts.email,
            role: res.role || 'member',
            accessToken: res.access_token || '',
        });
        console.log(`Login concluido: ${saved.email} (perfil: ${saved.role}) em ${saved.apiBase}`);
    }
    catch (err) {
        console.error(`Falha no login: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    }
});
program
    .command('logout')
    .description('Remove as credenciais locais da sessao CLI')
    .action(() => {
    clearAuth();
    console.log('Credenciais locais removidas.');
});
program
    .command('sessions')
    .description('Lista as sessoes recentes do usuario')
    .action(async () => {
    const cfg = loadConfig();
    if (!cfg.hashId) {
        console.error('Sessao nao autenticada. Execute: rondon login');
        process.exit(1);
    }
    try {
        const list = await fetchSessions(cfg.hashId);
        if (!list.length) {
            console.log('Nenhuma sessao encontrada.');
            return;
        }
        for (const s of list.slice(0, 20)) {
            console.log(`#${s.id}\t${s.title || 'Sem titulo'}`);
        }
    }
    catch (err) {
        console.error(`Erro: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    }
});
program
    .command('tools')
    .description('Lista as ferramentas registradas no servidor Agente-MV')
    .action(async () => {
    try {
        const options = program.opts();
        const profile = options.model ?? loadConfig().model;
        const executor = profile === PILOT_PROFILE_ID && options.pilotWorkspace
            ? await createPilotExecutor(options.pilotWorkspace) : undefined;
        console.log(formatToolCatalog(await fetchToolPackages(profile, executor?.id)));
    }
    catch (err) {
        console.error(`Erro ao consultar ferramentas: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
    }
});
program
    .command('export')
    .description('Exporta dataset JSONL de destilacao do servidor')
    .option('--format <formato>', 'Formato: openai ou sharegpt', 'openai')
    .option('-o, --out <arquivo>', 'Arquivo de destino (se omitido, imprime no terminal)')
    .action(async (opts) => {
    const fmt = opts.format === 'sharegpt' ? 'sharegpt' : 'openai';
    try {
        const content = await downloadDistillation(fmt);
        if (opts.out) {
            fs.writeFileSync(opts.out, content, 'utf-8');
            console.log(`Dataset exportado para: ${opts.out}`);
        }
        else {
            process.stdout.write(content);
        }
    }
    catch (err) {
        console.error(`Erro ao exportar: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    }
});
program
    .command('status')
    .description('Consulta saude e metricas de observabilidade do servidor')
    .action(async () => {
    const cfg = loadConfig();
    try {
        if (cfg.model === PILOT_PROFILE_ID) {
            const profiles = await fetchProfiles();
            const profile = profiles.find((item) => item.id === cfg.model);
            console.log(profile ? `Perfil disponível · ${profile.label}` : 'Perfil do piloto indisponível.');
            return;
        }
        const obs = await fetchObservability();
        console.log(`Servidor: ${cfg.apiBase}`);
        console.log(`Motor: Muito Verde IA (LiteLLM=${obs.runtime.litellm_enabled})`);
        console.log(`Embeddings: ${obs.runtime.embeddings_provider} | Reranker: ${obs.runtime.reranker_enabled}`);
        console.log(`Sessoes: ${obs.totals.sessions} | Mensagens: ${obs.totals.messages}`);
        console.log(`Tools: ${obs.totals.tool_calls} chamadas (${obs.tools.success_rate_pct}% ok, ${obs.tools.avg_duration_ms} ms media)`);
    }
    catch (err) {
        console.error(`Erro ao consultar status em ${cfg.apiBase}: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    }
});
await program.parseAsync(process.argv).catch((error) => {
    console.error(error instanceof Error ? error.message : 'Falha no CLI.');
    process.exitCode = 1;
});
