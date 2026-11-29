import { loadConfig } from './config.js';
import { PILOT_PROFILE_ID } from './pilot.js';
function getHeaders(extra = {}) {
    const cfg = loadConfig();
    const base = {
        'Content-Type': 'application/json',
        ...extra,
    };
    if (cfg.accessToken) {
        base.Authorization = `Bearer ${cfg.accessToken}`;
    }
    return base;
}
async function reqJson(endpoint, init = {}) {
    const { apiBase } = loadConfig();
    const res = await fetch(`${apiBase}${endpoint}`, {
        ...init,
        headers: getHeaders(init.headers || {}),
    });
    if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        const rawText = await res.text().catch(() => '');
        if (rawText) {
            try {
                const err = JSON.parse(rawText);
                msg = err.detail || err.message || rawText;
            }
            catch {
                msg = rawText;
            }
        }
        throw new Error(msg);
    }
    return res.json();
}
export async function loginCli(name, email) {
    return reqJson('/login', {
        method: 'POST',
        body: JSON.stringify({ name, email }),
    });
}
export async function exchangeCliCode(code) {
    return reqJson('/auth/cli-exchange', {
        method: 'POST',
        body: JSON.stringify({ code }),
    });
}
export async function fetchModels() {
    const data = await reqJson('/models');
    return data.models || [];
}
function pilotTransport(apiBase) {
    const url = new URL(apiBase);
    return url.protocol === 'https:' || (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
}
export async function fetchProfiles() {
    const { apiBase } = loadConfig();
    if (!pilotTransport(apiBase))
        return [];
    const res = await fetch(`${apiBase}/profiles`, { headers: getHeaders() });
    if (res.status === 404)
        return [];
    if (!res.ok)
        throw new Error(`Não foi possível consultar os perfis (HTTP ${res.status}).`);
    const data = await res.json();
    return data.profiles;
}
export async function fetchSessions(hashId) {
    const data = await reqJson(`/sessions?hash_id=${encodeURIComponent(hashId)}`);
    return data.sessions || [];
}
export async function createSession(hashId, workspace, title = 'CLI Sessão') {
    const session = await reqJson('/sessions', {
        method: 'POST',
        body: JSON.stringify({ hash_id: hashId, workspace, title }),
    });
    return { id: session.session_id, title: session.title };
}
export async function fetchToolPackages(profile, executorId, pilotSessionId) {
    const params = new URLSearchParams();
    if (profile === PILOT_PROFILE_ID)
        params.set('profile', profile);
    if (executorId)
        params.set('executor_id', executorId);
    if (pilotSessionId)
        params.set('pilot_session_id', pilotSessionId);
    const query = params.size ? `?${params}` : '';
    if (query && !pilotTransport(loadConfig().apiBase))
        throw new Error('O piloto requer HTTPS ou loopback.');
    const { packages } = await reqJson(`/skills${query}`);
    return packages;
}
export async function compactSession(hashId, sessionId) {
    return reqJson('/compactar', {
        method: 'POST',
        body: JSON.stringify({ hash_id: hashId, session_id: sessionId, manter_turnos: 3 }),
    });
}
export async function sendFeedback(hashId, messageId, rating) {
    await reqJson('/feedback', {
        method: 'POST',
        body: JSON.stringify({ hash_id: hashId, message_id: messageId, rating }),
    });
}
export async function fetchObservability() {
    return reqJson('/observability/summary');
}
export async function fetchHistory(hashId, sessionId, limit = 40) {
    const data = await reqJson(`/history?hash_id=${encodeURIComponent(hashId)}&session_id=${sessionId}&limit=${limit}`);
    return data.history || [];
}
export async function downloadDistillation(format = 'openai') {
    const { apiBase } = loadConfig();
    const res = await fetch(`${apiBase}/distillation/export?format=${format}`, {
        headers: getHeaders(),
    });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }
    return res.text();
}
export async function startCliDevice(deviceName, osInfo) {
    const { apiBase } = loadConfig();
    const res = await fetch(`${apiBase}/auth/cli-device/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_name: deviceName, os_info: osInfo }),
    });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }
    return (await res.json());
}
export async function pollCliDevice(challengeId) {
    const { apiBase } = loadConfig();
    const res = await fetch(`${apiBase}/auth/cli-device/${encodeURIComponent(challengeId)}/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
    });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }
    return (await res.json());
}
export async function streamChat(params, handlers) {
    const { apiBase } = loadConfig();
    const pilot = params.model === PILOT_PROFILE_ID;
    if (pilot && !pilotTransport(apiBase))
        throw new Error('O piloto requer HTTPS ou loopback.');
    const headers = getHeaders();
    const res = await fetch(`${apiBase}/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            hash_id: params.hashId,
            message: params.message,
            workspace: pilot ? '' : params.workspace,
            model: params.model,
            session_id: params.sessionId,
            ...(params.executor ? { executor_id: params.executor.id } : {}),
            ...(pilot ? { pilot_session_id: params.pilotSessionId } : {}),
        }),
        signal: params.signal,
    });
    if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let confirmedPilotSession;
    let buffer = '';
    while (true) {
        const { done, value } = await reader.read();
        if (done)
            break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:'))
                continue;
            const raw = trimmed.slice(5).trim();
            if (!raw || raw === '[DONE]')
                continue;
            try {
                const evt = JSON.parse(raw);
                const runId = typeof evt.run_id === 'string' ? evt.run_id : undefined;
                const target = evt.target === 'windows' || evt.target === 'servidor' ? evt.target : undefined;
                if ((evt.type === 'session' || evt.type === 'context') && typeof evt.session_id === 'number') {
                    handlers.onSession?.(evt.session_id);
                    if (typeof evt.workspace === 'string')
                        handlers.onWorkspace?.(evt.workspace);
                }
                else if (pilot && evt.type === 'profile' && typeof evt.pilot_session_id === 'string' &&
                    /^[a-f0-9]{32}$/.test(evt.pilot_session_id)) {
                    const profile = evt.profile;
                    if (profile?.id === PILOT_PROFILE_ID && typeof profile.label === 'string') {
                        confirmedPilotSession = evt.pilot_session_id;
                        handlers.onProfile?.(profile, confirmedPilotSession);
                    }
                }
                else if (evt.type === 'client_tool' && runId && /^[a-f0-9]{32}$/.test(runId) && params.executor) {
                    const executor = params.executor;
                    if (pilot && confirmedPilotSession && evt.pilot_session_id === confirmedPilotSession) {
                        const sessionId = confirmedPilotSession;
                        void (async () => {
                            const result = await executor.inspect(evt.operation, evt.arguments, params.signal);
                            await fetch(`${apiBase}/pilot/calls/${runId}/result`, {
                                method: 'POST', headers, signal: params.signal,
                                body: JSON.stringify({ ...result, session_id: sessionId, executor_id: executor.id }),
                            });
                        })().catch(() => { });
                    }
                    else if (!pilot && evt.executor_id === executor.id) {
                        void (async () => {
                            const result = await executor.inspect(evt.operation, evt.arguments, params.signal);
                            await fetch(`${apiBase}/client-tools/${runId}/result`, {
                                method: 'POST', headers, signal: params.signal,
                                body: JSON.stringify({ ...result, executor_id: executor.id }),
                            });
                        })().catch(() => { });
                    }
                }
                else if (evt.type === 'content' && typeof evt.data === 'string') {
                    handlers.onToken(evt.data);
                }
                else if (evt.type === 'tool_start') {
                    handlers.onToolStart?.(String(evt.name || 'tool'), String(evt.args || ''), runId, target);
                }
                else if (evt.type === 'tool_end') {
                    handlers.onToolEnd?.(String(evt.name || 'tool'), String(evt.output || ''), typeof evt.duration_ms === 'number' ? evt.duration_ms : undefined, runId, evt.success !== false, target);
                }
                else if (evt.type === 'tool_error') {
                    handlers.onToolError?.(String(evt.name || 'tool'), String(evt.error || 'erro'), runId);
                }
                else if (evt.type === 'message_saved' && typeof evt.message_id === 'number') {
                    handlers.onMessageSaved?.(evt.message_id);
                }
                else if (evt.type === 'usage') {
                    handlers.onUsage?.(Number(evt.input || 0), Number(evt.output || 0));
                }
                else if (evt.type === 'error') {
                    handlers.onError?.(String(evt.data || 'Erro desconhecido'));
                }
            }
            catch {
                // ignore partial chunk
            }
        }
    }
}
