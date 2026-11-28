import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface CliConfig {
  apiBase: string;
  accessToken: string;
  hashId: string;
  email: string;
  name: string;
  role: string;
  model: string;
  previousModel?: string;
}

const CONFIG_DIR = path.join(os.homedir(), '.rondon-ia');
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

const LEGACY_LOCAL_RE = /^https?:\/\/(10\.|192\.168\.|127\.0\.0\.1|localhost|rondon\.muitoverde\.com\.br)/i;

const DEFAULT_CONFIG: CliConfig = {
  apiBase: (process.env.AGENTE_API_URL || 'https://rondon-orc-m66yxzdiaa-uc.a.run.app').replace(/\/+$/, ''),
  accessToken: '',
  hashId: '',
  email: '',
  name: '',
  role: 'member',
  model: 'qwen3',
};

export function loadConfig(): CliConfig {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) as Partial<CliConfig>;
      const rawBase = raw.apiBase && !LEGACY_LOCAL_RE.test(raw.apiBase) ? raw.apiBase : DEFAULT_CONFIG.apiBase;
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        apiBase: (process.env.AGENTE_API_URL || rawBase).replace(/\/+$/, ''),
      };
    }
  } catch {
    // fallback to defaults
  }
  return { ...DEFAULT_CONFIG };
}

export function saveConfig(partial: Partial<CliConfig>): CliConfig {
  const next: CliConfig = { ...loadConfig(), ...partial };
  next.apiBase = next.apiBase.trim().replace(/\/+$/, '');
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

export function clearAuth(): CliConfig {
  return saveConfig({
    accessToken: '',
    hashId: '',
    email: '',
    name: '',
    role: 'member',
  });
}
