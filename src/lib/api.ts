import { loadConfig } from './config.js';
import { PILOT_PROFILE_ID, type PilotExecutor } from './pilot.js';

export interface LoginResponse {
  hash_id: string;
  name: string;
  email?: string;
  role?: string;
  access_token?: string;
}

export interface SessionInfo {
  id: number;
  title: string;
  model?: string;
}

export interface HistoryItem {
  id: number;
  role: 'user' | 'assistant';
  content: string;
}

export interface ToolPackage {
  name: string;
  description: string;
  available: boolean;
  tools: { name: string; description: string; target?: string; approval_required?: boolean | null }[];
}

export interface ModelProfile {
  id: string;
  label: string;
}

export interface ObservabilityData {
  totals: {
    sessions: number;
    messages: number;
    tool_calls: number;
    feedback_positive: number;
    feedback_negative: number;
  };
  tools: {
    success_rate_pct: number;
    avg_duration_ms: number;
  };
  runtime: {
    litellm_enabled: boolean;
    llm_model: string;
    fast_model: string | null;
    embeddings_provider: string;
    reranker_enabled: boolean;
  };
}

function getHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const cfg = loadConfig();
  const base: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extra,
  };
  if (cfg.accessToken) {
    base.Authorization = `Bearer ${cfg.accessToken}`;
  }
  return base;
}

async function reqJson<T>(endpoint: string, init: RequestInit = {}): Promise<T> {
  const { apiBase } = loadConfig();
  const res = await fetch(`${apiBase}${endpoint}`, {
    ...init,
    headers: getHeaders((init.headers as Record<string, string> | undefined) || {}),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    const rawText = await res.text().catch(() => '');
    if (rawText) {
      try {
        const err = JSON.parse(rawText) as { detail?: string; message?: string };
        msg = err.detail || err.message || rawText;
      } catch {
        msg = rawText;
      }
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export async function loginCli(name: string, email: string): Promise<LoginResponse> {
  return reqJson<LoginResponse>('/login', {
    method: 'POST',
    body: JSON.stringify({ name, email }),
  });
}

export async function exchangeCliCode(code: string): Promise<LoginResponse> {
  return reqJson<LoginResponse>('/auth/cli-exchange', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function fetchModels(): Promise<string[]> {
  const data = await reqJson<{ models?: string[] }>('/models');
  return data.models || [];
}

function pilotTransport(apiBase: string): boolean {
  const url = new URL(apiBase);
  return url.protocol === 'https:' || (url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
}

export async function fetchProfiles(): Promise<ModelProfile[]> {
  const { apiBase } = loadConfig();
  if (!pilotTransport(apiBase)) return [];
  const res = await fetch(`${apiBase}/profiles`, { headers: getHeaders() });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Não foi possível consultar os perfis (HTTP ${res.status}).`);
  const data = await res.json() as { profiles: ModelProfile[] };
  return data.profiles;
}

export async function fetchSessions(hashId: string): Promise<SessionInfo[]> {
  const data = await reqJson<{ sessions?: SessionInfo[] }>(`/sessions?hash_id=${encodeURIComponent(hashId)}`);
  return data.sessions || [];
}

export async function createSession(hashId: string, workspace: string, title = 'CLI Sessão'): Promise<SessionInfo> {
  const session = await reqJson<{ session_id: number; title: string }>('/sessions', {
    method: 'POST',
    body: JSON.stringify({ hash_id: hashId, workspace, title }),
  });
  return { id: session.session_id, title: session.title };
}

export async function fetchToolPackages(profile?: string, executorId?: string, pilotSessionId?: string | null): Promise<ToolPackage[]> {
  const params = new URLSearchParams();
  if (profile === PILOT_PROFILE_ID) params.set('profile', profile);
  if (executorId) params.set('executor_id', executorId);
  if (pilotSessionId) params.set('pilot_session_id', pilotSessionId);
  const query = params.size ? `?${params}` : '';
  if (query && !pilotTransport(loadConfig().apiBase)) throw new Error('O piloto requer HTTPS ou loopback.');
  const { packages } = await reqJson<{ packages: ToolPackage[] }>(`/skills${query}`);
  return packages;
}

export async function compactSession(hashId: string, sessionId: number): Promise<{ compactado: boolean }> {
  return reqJson<{ compactado: boolean }>('/compactar', {
    method: 'POST',
    body: JSON.stringify({ hash_id: hashId, session_id: sessionId, manter_turnos: 3 }),
  });
}

export async function sendFeedback(hashId: string, messageId: number, rating: 1 | -1): Promise<void> {
  await reqJson('/feedback', {
    method: 'POST',
    body: JSON.stringify({ hash_id: hashId, message_id: messageId, rating }),
  });
}

export async function fetchObservability(): Promise<ObservabilityData> {
  return reqJson<ObservabilityData>('/observability/summary');
}

export async function fetchHistory(hashId: string, sessionId: number, limit = 40): Promise<HistoryItem[]> {
  const data = await reqJson<{ history?: HistoryItem[] }>(
    `/history?hash_id=${encodeURIComponent(hashId)}&session_id=${sessionId}&limit=${limit}`,
  );
  return data.history || [];
}

export async function downloadDistillation(format: 'openai' | 'sharegpt' = 'openai'): Promise<string> {
  const { apiBase } = loadConfig();
  const res = await fetch(`${apiBase}/distillation/export?format=${format}`, {
    headers: getHeaders(),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  return res.text();
}

export async function startCliDevice(deviceName: string, osInfo: string): Promise<{ challenge_id: string; expires_in: number }> {
  const { apiBase } = loadConfig();
  const res = await fetch(`${apiBase}/auth/cli-device/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_name: deviceName, os_info: osInfo }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as { challenge_id: string; expires_in: number };
}

export async function pollCliDevice(challengeId: string): Promise<{
  status: 'pending' | 'approved';
  access_token?: string;
  hash_id?: string;
  email?: string;
  name?: string;
  role?: string;
}> {
  const { apiBase } = loadConfig();
  const res = await fetch(`${apiBase}/auth/cli-device/${encodeURIComponent(challengeId)}/poll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as {
    status: 'pending' | 'approved';
    access_token?: string;
    hash_id?: string;
    email?: string;
    name?: string;
    role?: string;
  };
}

export async function streamChat(
  params: {
    hashId: string;
    message: string;
    workspace: string;
    model: string;
    sessionId: number | null;
    pilotSessionId?: string | null;
    executor?: PilotExecutor;
    signal?: AbortSignal;
  },
  handlers: {
    onSession?: (id: number) => void;
    onProfile?: (profile: ModelProfile, sessionId: string) => void;
    onToken: (delta: string) => void;
    onWorkspace?: (workspace: string) => void;
    onToolStart?: (name: string, args: string, runId?: string, target?: string) => void;
    onToolEnd?: (name: string, output: string, durationMs?: number, runId?: string, success?: boolean, target?: string) => void;
    onToolError?: (name: string, error: string, runId?: string) => void;
    onMessageSaved?: (messageId: number) => void;
    onUsage?: (input: number, output: number) => void;
    onError?: (err: string) => void;
  },
): Promise<void> {
  const { apiBase } = loadConfig();
  const pilot = params.model === PILOT_PROFILE_ID;
  if (pilot && !pilotTransport(apiBase)) throw new Error('O piloto requer HTTPS ou loopback.');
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
  let confirmedPilotSession: string | undefined;
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const raw = trimmed.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      try {
        const evt = JSON.parse(raw) as Record<string, unknown>;
        const runId = typeof evt.run_id === 'string' ? evt.run_id : undefined;
        const target = evt.target === 'windows' || evt.target === 'servidor' ? evt.target : undefined;
        if ((evt.type === 'session' || evt.type === 'context') && typeof evt.session_id === 'number') {
          handlers.onSession?.(evt.session_id);
          if (typeof evt.workspace === 'string') handlers.onWorkspace?.(evt.workspace);
        } else if (pilot && evt.type === 'profile' && typeof evt.pilot_session_id === 'string' &&
                   /^[a-f0-9]{32}$/.test(evt.pilot_session_id)) {
          const profile = evt.profile as ModelProfile | undefined;
          if (profile?.id === PILOT_PROFILE_ID && typeof profile.label === 'string') {
            confirmedPilotSession = evt.pilot_session_id;
            handlers.onProfile?.(profile, confirmedPilotSession);
          }
        } else if (evt.type === 'client_tool' && runId && /^[a-f0-9]{32}$/.test(runId) && params.executor) {
          const executor = params.executor;
          if (pilot && confirmedPilotSession && evt.pilot_session_id === confirmedPilotSession) {
            const sessionId = confirmedPilotSession;
            void (async () => {
              const result = await executor.inspect(evt.operation, evt.arguments, params.signal);
              await fetch(`${apiBase}/pilot/calls/${runId}/result`, {
                method: 'POST', headers, signal: params.signal,
                body: JSON.stringify({ ...result, session_id: sessionId, executor_id: executor.id }),
              });
            })().catch(() => {});
          } else if (!pilot && evt.executor_id === executor.id) {
            void (async () => {
              const result = await executor.inspect(evt.operation, evt.arguments, params.signal);
              await fetch(`${apiBase}/client-tools/${runId}/result`, {
                method: 'POST', headers, signal: params.signal,
                body: JSON.stringify({ ...result, executor_id: executor.id }),
              });
            })().catch(() => {});
          }
        } else if (evt.type === 'content' && typeof evt.data === 'string') {
          handlers.onToken(evt.data);
        } else if (evt.type === 'tool_start') {
          handlers.onToolStart?.(String(evt.name || 'tool'), String(evt.args || ''), runId, target);
        } else if (evt.type === 'tool_end') {
          handlers.onToolEnd?.(
            String(evt.name || 'tool'),
            String(evt.output || ''),
            typeof evt.duration_ms === 'number' ? evt.duration_ms : undefined,
            runId,
            evt.success !== false,
            target,
          );
        } else if (evt.type === 'tool_error') {
          handlers.onToolError?.(String(evt.name || 'tool'), String(evt.error || 'erro'), runId);
        } else if (evt.type === 'message_saved' && typeof evt.message_id === 'number') {
          handlers.onMessageSaved?.(evt.message_id);
        } else if (evt.type === 'usage') {
          handlers.onUsage?.(Number(evt.input || 0), Number(evt.output || 0));
        } else if (evt.type === 'error') {
          handlers.onError?.(String(evt.data || 'Erro desconhecido'));
        }
      } catch {
        // ignore partial chunk
      }
    }
  }
}
