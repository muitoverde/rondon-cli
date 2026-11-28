import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { spawnSync } from 'node:child_process';
import { useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import Spinner from 'ink-spinner';
import TextInput from 'ink-text-input';
import { compactSession, createSession, fetchHistory, fetchModels, fetchObservability, fetchProfiles, fetchSessions, fetchToolPackages, sendFeedback, streamChat, } from '../lib/api.js';
import { clearAuth, saveConfig } from '../lib/config.js';
import { formatToolCatalog, renderTerminalMarkdown, splitThoughtAndAnswer } from '../lib/format.js';
import { PILOT_PROFILE_ID } from '../lib/pilot.js';
function copyToClipboard(text) {
    try {
        if (process.platform === 'win32') {
            const res = spawnSync('clip', [], { input: text, encoding: 'utf-8' });
            return res.status === 0;
        }
        if (process.platform === 'darwin') {
            const res = spawnSync('pbcopy', [], { input: text, encoding: 'utf-8' });
            return res.status === 0;
        }
        const res = spawnSync('xclip', ['-selection', 'clipboard'], { input: text, encoding: 'utf-8' });
        return res.status === 0;
    }
    catch {
        return false;
    }
}
export function App({ initialConfig, workspace, executor }) {
    const { exit } = useApp();
    const [cfg, setCfg] = useState(initialConfig);
    const [sessionId, setSessionId] = useState(null);
    const [pilotSessionId, setPilotSessionId] = useState(null);
    const [confirmedProfile, setConfirmedProfile] = useState(null);
    const [serverWorkspace, setServerWorkspace] = useState(null);
    const [showThoughts, setShowThoughts] = useState(false);
    const [turns, setTurns] = useState([
        {
            role: 'system',
            content: 'Conectado ao Agente Muito Verde. Digite /help para comandos ou Esc para cancelar resposta.',
        },
    ]);
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [tokensIn, setTokensIn] = useState(0);
    const [tokensOut, setTokensOut] = useState(0);
    const abortRef = useRef(null);
    useInput((_ch, key) => {
        if (key.escape && busy && abortRef.current) {
            abortRef.current.abort();
        }
    });
    function appendSystem(content) {
        setTurns((prev) => [...prev, { role: 'system', content }]);
    }
    function resetSession() {
        setSessionId(null);
        setPilotSessionId(null);
        setConfirmedProfile(null);
        setServerWorkspace(null);
    }
    function finishTool(result) {
        setTurns((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last?.role === 'assistant') {
                const tools = [...(last.tools || [])];
                const index = tools.findIndex((tool) => tool.status === 'running' && (result.runId ? tool.runId === result.runId : tool.name === result.name));
                if (index >= 0)
                    tools[index] = { ...tools[index], ...result };
                else
                    tools.push(result);
                copy[copy.length - 1] = { ...last, tools };
            }
            return copy;
        });
    }
    async function handleSlashCommand(raw) {
        const parts = raw.trim().split(/\s+/);
        const cmd = parts[0].toLowerCase();
        const arg = parts.slice(1).join(' ').trim();
        if (cmd === '/exit' || cmd === '/quit') {
            exit();
            return;
        }
        if (cmd === '/help') {
            appendSystem([
                'Comandos disponiveis:',
                '  /new            Cria uma nova sessao limpa',
                '  /sessions       Lista sessoes recentes',
                '  /load <id>      Carrega uma sessao anterior',
                '  /compact        Compacta a sessao atual',
                '  /copy           Copia a ultima resposta para a area de transferencia',
                '  /clear          Limpa a tela mantendo a sessao',
                '  /thought        Exibe ou oculta blocos de raciocinio',
                '  /obs            Exibe resumo de observabilidade',
                '  /tools          Lista ferramentas registradas no servidor',
                '  /good | /bad    Avalia a ultima resposta (destilacao)',
                '  /model [perfil] Lista os perfis ou seleciona para uma nova sessão',
                '  /model anterior Retorna ao modelo anterior',
                '  /server <url>   Altera a URL do servidor Agente-MV',
                '  /logout         Limpa credenciais locais',
                '  /exit           Encerra o CLI',
            ].join('\n'));
            return;
        }
        if (cmd === '/clear') {
            setTurns([{ role: 'system', content: 'Tela limpa. Sessao preservada.' }]);
            return;
        }
        if (cmd === '/thought') {
            setShowThoughts((v) => {
                const next = !v;
                appendSystem(next ? 'Blocos de raciocinio visiveis.' : 'Blocos de raciocinio ocultos.');
                return next;
            });
            return;
        }
        if (cmd === '/copy') {
            const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant' && t.content);
            if (!lastAssistant) {
                appendSystem('Nenhuma resposta encontrada para copiar.');
                return;
            }
            const { answer } = splitThoughtAndAnswer(lastAssistant.content);
            const ok = copyToClipboard(answer || lastAssistant.content);
            appendSystem(ok ? 'Resposta copiada para a area de transferencia.' : 'Falha ao copiar para a area de transferencia.');
            return;
        }
        if (cmd === '/logout') {
            clearAuth();
            appendSystem('Credenciais removidas. Execute "muitoverde login" para entrar novamente.');
            exit();
            return;
        }
        if (cmd === '/server') {
            if (!arg) {
                appendSystem(`Servidor atual: ${cfg.apiBase}`);
                return;
            }
            const next = saveConfig({ apiBase: arg });
            setCfg(next);
            resetSession();
            appendSystem(`Servidor atualizado para: ${next.apiBase}`);
            return;
        }
        if (cmd === '/new') {
            if (cfg.model === PILOT_PROFILE_ID) {
                resetSession();
                setTurns([{ role: 'system', content: 'Nova sessão do piloto. Envie uma mensagem para iniciá-la.' }]);
                return;
            }
            const created = await createSession(cfg.hashId, workspace, 'CLI Sessao');
            setSessionId(created.id);
            setTurns([{ role: 'system', content: `Nova sessao iniciada (#${created.id}).` }]);
            return;
        }
        if (cmd === '/sessions') {
            const list = await fetchSessions(cfg.hashId);
            if (!list.length) {
                appendSystem('Nenhuma sessao encontrada.');
                return;
            }
            appendSystem(list
                .slice(0, 10)
                .map((s) => `#${s.id} - ${s.title || 'Sem titulo'} (use /load ${s.id})`)
                .join('\n'));
            return;
        }
        if (cmd === '/load') {
            if (cfg.model === PILOT_PROFILE_ID) {
                appendSystem('As sessões do piloto são temporárias. Use /model anterior para carregar o histórico anterior.');
                return;
            }
            const targetId = Number(arg);
            if (!targetId || Number.isNaN(targetId)) {
                appendSystem('Uso: /load <id_da_sessao>');
                return;
            }
            const hist = await fetchHistory(cfg.hashId, targetId);
            setSessionId(targetId);
            setTurns(hist.length
                ? hist.map((h) => ({ role: h.role, content: h.content, messageId: h.id }))
                : [{ role: 'system', content: `Sessao #${targetId} carregada (sem mensagens).` }]);
            return;
        }
        if (cmd === '/model') {
            if (arg.toLowerCase() === 'anterior') {
                const next = saveConfig({ model: cfg.previousModel || 'qwen3' });
                setCfg(next);
                resetSession();
                appendSystem('Modelo anterior selecionado para uma nova sessão.');
                return;
            }
            const profiles = await fetchProfiles();
            if (!arg) {
                if (profiles.length) {
                    const selection = confirmedProfile ? `Perfil ativo · ${confirmedProfile}\n` : '';
                    appendSystem(selection + profiles.map((profile) => `${profile.label} · /model ${profile.id}`).join('\n'));
                }
                else if (cfg.model === PILOT_PROFILE_ID) {
                    setConfirmedProfile(null);
                    appendSystem('Perfil indisponível neste servidor. Use /model anterior para voltar.');
                }
                else {
                    appendSystem(`Modelos disponíveis · ${(await fetchModels()).join(', ') || '-'}`);
                }
                return;
            }
            const chosen = profiles.find((profile) => profile.id === arg || profile.label.toLowerCase() === arg.toLowerCase());
            if (!chosen && (profiles.length || arg.toLowerCase() === PILOT_PROFILE_ID || arg.toLowerCase() === 'muito verde 0.1')) {
                appendSystem('Perfil indisponível neste servidor. Consulte /model.');
                return;
            }
            const next = saveConfig({
                model: chosen?.id ?? arg,
                previousModel: cfg.model === PILOT_PROFILE_ID ? cfg.previousModel : cfg.model,
            });
            setCfg(next);
            resetSession();
            appendSystem(chosen ? `Perfil selecionado · ${chosen.label}. Envie uma mensagem para ativá-lo.` : 'Modelo selecionado para uma nova sessão.');
            return;
        }
        if (cmd === '/compact') {
            if (!sessionId) {
                appendSystem('Nenhuma sessao ativa para compactar.');
                return;
            }
            const res = await compactSession(cfg.hashId, sessionId);
            appendSystem(res.compactado ? 'Sessao compactada com sucesso.' : 'Historico curto; nao compactado.');
            return;
        }
        if (cmd === '/obs') {
            if (cfg.model === PILOT_PROFILE_ID) {
                appendSystem(confirmedProfile ? `Perfil ativo · ${confirmedProfile}` : 'Perfil do piloto aguardando confirmação.');
                return;
            }
            const obs = await fetchObservability();
            appendSystem(`Motor: Muito Verde IA (LiteLLM=${obs.runtime.litellm_enabled}) | Sessoes: ${obs.totals.sessions} | Tools: ${obs.totals.tool_calls} (${obs.tools.success_rate_pct}% ok, ${obs.tools.avg_duration_ms} ms)`);
            return;
        }
        if (cmd === '/tools') {
            appendSystem(formatToolCatalog(await fetchToolPackages(cfg.model, cfg.model === PILOT_PROFILE_ID ? executor?.id : undefined, pilotSessionId)));
            return;
        }
        if (cmd === '/good' || cmd === '/bad') {
            const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant' && t.messageId);
            if (!lastAssistant?.messageId) {
                appendSystem('Nenhuma resposta salva encontrada para avaliar.');
                return;
            }
            const rating = cmd === '/good' ? 1 : -1;
            await sendFeedback(cfg.hashId, lastAssistant.messageId, rating);
            appendSystem(`Feedback (${rating > 0 ? '+1' : '-1'}) registrado na mensagem #${lastAssistant.messageId}.`);
            return;
        }
        appendSystem(`Comando desconhecido: ${cmd}. Use /help.`);
    }
    async function handleSubmit(value) {
        const prompt = value.trim();
        if (!prompt || busy)
            return;
        setInput('');
        if (prompt.startsWith('/')) {
            try {
                await handleSlashCommand(prompt);
            }
            catch (err) {
                appendSystem(`Erro: ${err instanceof Error ? err.message : String(err)}`);
            }
            return;
        }
        setTurns((prev) => [...prev, { role: 'user', content: prompt }, { role: 'assistant', content: '', tools: [] }]);
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy(true);
        try {
            await streamChat({
                hashId: cfg.hashId,
                message: prompt,
                workspace,
                model: cfg.model,
                sessionId,
                pilotSessionId,
                executor,
                signal: controller.signal,
            }, {
                onSession: (id) => setSessionId(id),
                onProfile: (profile, id) => {
                    setConfirmedProfile(profile.label);
                    setPilotSessionId(id);
                },
                onWorkspace: (directory) => setServerWorkspace(directory),
                onToken: (delta) => {
                    setTurns((prev) => {
                        const copy = [...prev];
                        const last = copy[copy.length - 1];
                        if (last?.role === 'assistant') {
                            copy[copy.length - 1] = { ...last, content: last.content + delta };
                        }
                        return copy;
                    });
                },
                onToolStart: (name, args, runId, target) => {
                    setTurns((prev) => {
                        const copy = [...prev];
                        const last = copy[copy.length - 1];
                        if (last?.role === 'assistant') {
                            const tools = [...(last.tools || []), { name, args, runId, target, status: 'running' }];
                            copy[copy.length - 1] = { ...last, tools };
                        }
                        return copy;
                    });
                },
                onToolEnd: (name, output, durationMs, runId, success, target) => {
                    finishTool({ name, output, durationMs, runId, target, status: success === false ? 'error' : 'done' });
                },
                onToolError: (name, error, runId) => {
                    finishTool({ name, output: error, runId, status: 'error' });
                },
                onMessageSaved: (messageId) => {
                    setTurns((prev) => {
                        const copy = [...prev];
                        const last = copy[copy.length - 1];
                        if (last?.role === 'assistant') {
                            copy[copy.length - 1] = { ...last, messageId };
                        }
                        return copy;
                    });
                },
                onUsage: (i, o) => {
                    setTokensIn((prev) => prev + i);
                    setTokensOut((prev) => prev + o);
                },
                onError: (err) => {
                    if (cfg.model === PILOT_PROFILE_ID)
                        setConfirmedProfile(null);
                    appendSystem(`Erro no agente: ${err}`);
                },
            });
        }
        catch (err) {
            if (cfg.model === PILOT_PROFILE_ID) {
                setConfirmedProfile(null);
                if (err instanceof Error && err.message.startsWith('HTTP 404'))
                    setPilotSessionId(null);
            }
            if (err.name !== 'AbortError') {
                appendSystem(`Falha: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        finally {
            if (cfg.model === PILOT_PROFILE_ID) {
                const output = controller.signal.aborted ? 'Turno cancelado.' : 'Turno encerrado antes do resultado da ferramenta.';
                setTurns((prev) => {
                    let index = prev.length - 1;
                    while (index >= 0 && prev[index].role !== 'assistant')
                        index--;
                    const turn = prev[index];
                    if (!turn?.tools?.some((tool) => tool.status === 'running'))
                        return prev;
                    const next = [...prev];
                    next[index] = { ...turn, tools: turn.tools.map((tool) => tool.status === 'running' ? { ...tool, output, status: 'error' } : tool) };
                    return next;
                });
            }
            abortRef.current = null;
            setBusy(false);
        }
    }
    return (_jsxs(Box, { flexDirection: "column", padding: 1, children: [_jsxs(Box, { borderStyle: "round", borderColor: "green", paddingX: 1, flexDirection: "column", children: [_jsx(Text, { bold: true, color: "green", children: "Muito Verde CLI" }), confirmedProfile && _jsxs(Text, { bold: true, children: ["Perfil ativo \u00B7 ", confirmedProfile] }), cfg.model === PILOT_PROFILE_ID && !confirmedProfile && _jsx(Text, { children: "Perfil do piloto aguardando confirma\u00E7\u00E3o" }), cfg.model !== PILOT_PROFILE_ID && (_jsxs(Text, { children: ["Sess\u00E3o ", sessionId ?? 'nova', " \u00B7 Tokens ", tokensIn, "/", tokensOut] })), cfg.model !== PILOT_PROFILE_ID && (_jsxs(Text, { children: [serverWorkspace ? 'Diretório no servidor' : 'Diretório solicitado', " ", serverWorkspace ?? workspace] }))] }), _jsx(Box, { flexDirection: "column", marginY: 1, gap: 1, children: turns.slice(-16).map((t, idx) => {
                    if (t.role === 'system') {
                        return (_jsx(Box, { children: _jsxs(Text, { dimColor: true, children: ["[SISTEMA] ", t.content] }) }, idx));
                    }
                    if (t.role === 'user') {
                        return (_jsx(Box, { children: _jsxs(Text, { children: [_jsxs(Text, { bold: true, color: "cyan", children: [cfg.name || 'Operador', ":", ' '] }), t.content] }) }, idx));
                    }
                    const { thoughts, answer } = splitThoughtAndAnswer(t.content);
                    const renderedAnswer = renderTerminalMarkdown(answer);
                    const isStreamingThis = busy && idx === turns.length - 1;
                    return (_jsxs(Box, { flexDirection: "column", children: [_jsx(Text, { bold: true, color: "green", children: "Agente Muito Verde:" }), (t.tools || []).map((tool, toolIdx) => (_jsxs(Box, { marginLeft: 2, flexDirection: "column", children: [_jsxs(Text, { color: tool.status === 'error' ? 'red' : tool.status === 'running' ? 'yellow' : 'green', children: ["[", tool.status === 'running' ? 'RUN' : tool.status === 'error' ? 'ERR' : 'OK', "] ", tool.name, tool.target && ` · ${tool.target === 'windows' ? 'Windows' : 'Servidor'}`, tool.durationMs !== undefined ? ` (${tool.durationMs} ms)` : ''] }), tool.output && (_jsxs(Text, { dimColor: true, children: ['  ', tool.output.replace(/\s+/g, ' ').slice(0, 140)] }))] }, toolIdx))), showThoughts &&
                                thoughts.map((th, thIdx) => (_jsx(Box, { marginLeft: 2, children: _jsxs(Text, { dimColor: true, children: ["[raciocinio] ", th] }) }, thIdx))), _jsx(Text, { children: renderedAnswer || (isStreamingThis ? 'Processando...' : '') })] }, idx));
                }) }), _jsx(Box, { borderStyle: "single", borderColor: busy ? 'yellow' : 'gray', paddingX: 1, children: busy ? (_jsxs(Text, { color: "yellow", children: [_jsx(Spinner, { type: "dots" }), " Gerando resposta (Esc para cancelar)..."] })) : (_jsxs(Box, { children: [_jsxs(Text, { bold: true, color: "green", children: [">", ' '] }), _jsx(TextInput, { value: input, onChange: setInput, onSubmit: (v) => void handleSubmit(v), placeholder: "Digite sua instrucao ou /help..." })] })) })] }));
}
