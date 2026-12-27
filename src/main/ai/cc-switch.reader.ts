import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database as SqlJsDatabase } from 'sql.js';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  type CcSwitchAuthHeaderMode,
  type CcSwitchDetectResult,
  type CcSwitchProtocol,
  type CcSwitchProviderConfig,
  type CcSwitchProviderSummary
} from '@shared/types';
import { loadSqlJs } from '../storage/database';

export const MAX_CC_SWITCH_DB_BYTES = 100 * 1024 * 1024;
const DEFAULT_CC_SWITCH_DB_NAME = 'cc-switch.db';

const DEFAULT_BASE_URLS: Record<CcSwitchProtocol, string> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  gemini: 'https://generativelanguage.googleapis.com'
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** 主进程私有凭据类型：严禁通过 IPC 回传渲染进程或写入 app_settings */
export interface ResolvedCcSwitchRuntime {
  summary: CcSwitchProviderSummary;
  protocol: CcSwitchProtocol;
  baseUrl: string;
  apiKey: string;
  authHeaderMode: CcSwitchAuthHeaderMode;
  defaultModel: string;
}

export interface CcSwitchDailyUsageRow {
  appType: string;
  providerId: string;
  providerName: string;
  model: string;
  requestCount: number;
  successCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalCostUsd: number;
}

export interface CcSwitchDailyUsageResult {
  available: boolean;
  hasUsageTable: boolean;
  rows: CcSwitchDailyUsageRow[];
  warning?: string;
}

interface ParsedToml {
  root: Record<string, string>;
  sections: Record<string, Record<string, string>>;
}

interface ProxyConfigRow {
  app_type: string;
  proxy_enabled: number;
  listen_address: string;
  listen_port: number;
  enabled: number;
  live_takeover_active?: number;
}

interface ProviderRow {
  id: string;
  app_type: string;
  name: string;
  settings_config: string;
  category?: string | null;
  sort_index?: number | null;
  is_current?: number | boolean;
  in_failover_queue?: number | boolean;
  provider_type?: string | null;
}

export interface CcSwitchReaderOptions {
  defaultDbPath?: string;
  maxBytes?: number;
  wasmLocateFile?: (file: string) => string;
}

export function getDefaultCcSwitchDbPath(): string {
  return path.join(os.homedir(), '.cc-switch', DEFAULT_CC_SWITCH_DB_NAME);
}

export function resolveCcSwitchDbPath(
  customPath?: string,
  defaultDbPath = getDefaultCcSwitchDbPath()
): { dbPath: string; isCustomPath: boolean } {
  const trimmed = customPath?.trim();
  if (!trimmed) {
    return { dbPath: defaultDbPath, isCustomPath: false };
  }
  if (trimmed.includes('\0')) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'CC-Switch 数据库路径不能包含空字节。');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '自定义 CC-Switch 路径必须为绝对路径。');
  }
  const resolved = path.resolve(trimmed);
  const stat = fs.statSync(resolved, { throwIfNoEntry: false });
  if (stat?.isDirectory()) {
    return { dbPath: path.join(resolved, DEFAULT_CC_SWITCH_DB_NAME), isCustomPath: true };
  }
  return { dbPath: resolved, isCustomPath: true };
}

function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1);
    return inner.replace(/\\(["\\ntr])/g, (_m, ch: string) => {
      if (ch === 'n') return '\n';
      if (ch === 't') return '\t';
      if (ch === 'r') return '\r';
      return ch;
    });
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitTomlTablePath(raw: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote === '"') {
      buf += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      buf += ch;
      if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '.') {
      const seg = buf.trim();
      if (seg) {
        parts.push(parseTomlValue(seg));
      }
      buf = '';
      continue;
    }
    buf += ch;
  }

  const tail = buf.trim();
  if (tail) {
    parts.push(parseTomlValue(tail));
  }
  return parts.filter(Boolean);
}

export function parseSimpleToml(input: string): ParsedToml {
  const root: Record<string, string> = {};
  const sections: Record<string, Record<string, string>> = {};
  let currentSection: string | null = null;
  let inArrayTable = false;

  for (const rawLine of input.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (line.startsWith('[[') && line.endsWith(']]')) {
      currentSection = null;
      inArrayTable = true;
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      inArrayTable = false;
      const sectionName = splitTomlTablePath(line.slice(1, -1)).join('.');
      if (sectionName) {
        currentSection = sectionName;
        sections[currentSection] ??= {};
      } else {
        currentSection = null;
      }
      continue;
    }

    if (inArrayTable) continue;

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const rawKey = line.slice(0, eqIndex).trim();
    const key = rawKey.replace(/^["']|["']$/g, '');
    if (!key) continue;
    const value = parseTomlValue(line.slice(eqIndex + 1));

    if (currentSection) {
      sections[currentSection] ??= {};
      sections[currentSection][key] = value;
    } else {
      root[key] = value;
    }
  }

  return { root, sections };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';
}

function dedupeModels(candidates: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    const id = nonEmptyString(candidate);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function collectModelEntries(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const entry of value) {
      if (typeof entry === 'string') {
        items.push(entry);
      } else if (isPlainRecord(entry)) {
        const id =
          nonEmptyString(entry.model) ||
          nonEmptyString(entry.id) ||
          nonEmptyString(entry.name);
        if (id) items.push(id);
      }
    }
    return items;
  }
  if (isPlainRecord(value)) {
    // Real cc-switch Codex modelCatalog wraps models in { models: [{ model, displayName, ... }] }
    if (Array.isArray(value.models)) {
      return collectModelEntries(value.models);
    }
    return Object.keys(value).filter((key) => key.trim().length > 0);
  }
  return [];
}

function validateAndNormalizeHttpUrl(rawUrl: string): {
  ok: true;
  normalized: string;
  preview: string;
} | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'baseUrl 不是有效的 HTTP(S) URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `不支持的 baseUrl 协议：${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'baseUrl 不允许包含用户名或密码' };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const preview = `${parsed.origin}${cleanPath}`;
  // Preserve non-credential pathname and strip trailing slash; drop any query/hash from preview.
  return {
    ok: true,
    normalized: `${parsed.origin}${cleanPath}`,
    preview
  };
}

function isValidLoopbackProxy(
  listenAddress: unknown,
  listenPort: unknown
): { ok: true; host: string; port: number; url: string } | { ok: false; reason: string } {
  const host = nonEmptyString(listenAddress).toLowerCase();
  const normalizedHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (!LOOPBACK_HOSTS.has(normalizedHost)) {
    return { ok: false, reason: `拒绝非回环本地代理地址：${host || '(empty)'}` };
  }
  const port = Number(listenPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, reason: `本地代理端口无效：${String(listenPort)}` };
  }
  const urlHost = normalizedHost.includes(':') ? `[${normalizedHost}]` : normalizedHost;
  return { ok: true, host: urlHost, port, url: `http://${urlHost}:${port}` };
}

function queryRows<T>(db: SqlJsDatabase, sql: string, params?: (string | number | null)[]): T[] {
  const stmt = db.prepare(sql);
  try {
    if (params && params.length > 0) {
      stmt.bind(params);
    }
    const rows: T[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T);
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function getTableNames(db: SqlJsDatabase): Set<string> {
  const rows = queryRows<{ name: string }>(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  );
  return new Set(rows.map((r) => String(r.name)));
}

function toSafeSummary(runtime: ResolvedCcSwitchRuntime): CcSwitchProviderSummary {
  const s = runtime.summary;
  return {
    providerId: s.providerId,
    appType: s.appType,
    name: s.name,
    protocol: s.protocol,
    baseUrlPreview: s.baseUrlPreview,
    hasCredential: s.hasCredential,
    isCurrent: s.isCurrent,
    inFailoverQueue: s.inFailoverQueue,
    sortIndex: s.sortIndex,
    defaultModel: s.defaultModel,
    models: [...s.models],
    proxyEnabled: s.proxyEnabled,
    ...(s.proxyUrl ? { proxyUrl: s.proxyUrl } : {}),
    supported: s.supported,
    ...(s.unsupportedReason ? { unsupportedReason: s.unsupportedReason } : {})
  };
}

function inferProtocolFromApiField(apiField: string): CcSwitchProtocol {
  const lower = apiField.toLowerCase();
  if (lower.includes('anthropic')) return 'anthropic';
  if (lower.includes('gemini')) return 'gemini';
  return 'openai';
}

function defaultAuthMode(protocol: CcSwitchProtocol): CcSwitchAuthHeaderMode {
  if (protocol === 'anthropic') return 'x-api-key';
  if (protocol === 'gemini') return 'x-goog-api-key';
  return 'bearer';
}

function parseProviderRow(
  row: ProviderRow,
  proxyMap: Map<string, ProxyConfigRow>
): ResolvedCcSwitchRuntime {
  const providerId = String(row.id ?? '');
  const appType = String(row.app_type ?? '');
  const name = nonEmptyString(row.name) || providerId;
  const isCurrent = Number(row.is_current) === 1 || row.is_current === true;
  const inFailoverQueue = Number(row.in_failover_queue) === 1 || row.in_failover_queue === true;
  const sortIndex =
    row.sort_index === null || row.sort_index === undefined || !Number.isFinite(Number(row.sort_index))
      ? null
      : Number(row.sort_index);

  const proxyRow = proxyMap.get(appType);
  const proxyEnabled = Boolean(
    proxyRow && (Number(proxyRow.enabled) === 1 || Number(proxyRow.proxy_enabled) === 1)
  );
  let proxyUrl: string | undefined;
  if (proxyEnabled && proxyRow) {
    const validatedProxy = isValidLoopbackProxy(proxyRow.listen_address, proxyRow.listen_port);
    if (validatedProxy.ok) {
      proxyUrl = validatedProxy.url;
    }
  }

  const baseUnsupported = (
    protocol: CcSwitchProtocol,
    unsupportedReason: string
  ): ResolvedCcSwitchRuntime => ({
    summary: {
      providerId,
      appType,
      name,
      protocol,
      baseUrlPreview: '',
      hasCredential: false,
      isCurrent,
      inFailoverQueue,
      sortIndex,
      defaultModel: '',
      models: [],
      proxyEnabled,
      ...(proxyUrl ? { proxyUrl } : {}),
      supported: false,
      unsupportedReason
    },
    protocol,
    baseUrl: '',
    apiKey: '',
    authHeaderMode: defaultAuthMode(protocol),
    defaultModel: ''
  });

  let settings: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(String(row.settings_config ?? ''));
    if (!isPlainRecord(parsed)) {
      return baseUnsupported('openai', 'settings_config 必须为 JSON 对象');
    }
    settings = parsed;
  } catch {
    return baseUnsupported('openai', 'settings_config JSON 解析失败');
  }

  const env = isPlainRecord(settings.env) ? settings.env : {};
  const auth = isPlainRecord(settings.auth) ? settings.auth : {};
  const options = isPlainRecord(settings.options) ? settings.options : {};

  let protocol: CcSwitchProtocol;
  let rawBaseUrl = '';
  let apiKey = '';
  let authHeaderMode: CcSwitchAuthHeaderMode;
  let models: string[] = [];

  if (appType === 'claude' || appType === 'claude-desktop') {
    protocol = 'anthropic';
    rawBaseUrl = nonEmptyString(env.ANTHROPIC_BASE_URL) || DEFAULT_BASE_URLS.anthropic;
    const xApiKey = nonEmptyString(env.ANTHROPIC_API_KEY);
    const authToken = nonEmptyString(env.ANTHROPIC_AUTH_TOKEN);
    if (xApiKey) {
      apiKey = xApiKey;
      authHeaderMode = 'x-api-key';
    } else if (authToken) {
      apiKey = authToken;
      authHeaderMode = 'bearer';
    } else {
      apiKey = '';
      authHeaderMode = 'x-api-key';
    }
    models = dedupeModels([
      env.ANTHROPIC_MODEL,
      env.ANTHROPIC_DEFAULT_SONNET_MODEL,
      env.ANTHROPIC_DEFAULT_OPUS_MODEL,
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
      env.ANTHROPIC_SMALL_FAST_MODEL,
      env.ANTHROPIC_DEFAULT_FABLE_MODEL,
      settings.model
    ]);
  } else if (appType === 'codex') {
    protocol = 'openai';
    authHeaderMode = 'bearer';
    const toml = typeof settings.config === 'string' ? parseSimpleToml(settings.config) : { root: {}, sections: {} };
    const selectedProvider = nonEmptyString(toml.root.model_provider);
    let tomlBaseUrl = '';
    if (selectedProvider && toml.sections[`model_providers.${selectedProvider}`]?.base_url) {
      tomlBaseUrl = toml.sections[`model_providers.${selectedProvider}`].base_url;
    }
    if (!tomlBaseUrl && toml.root.base_url) {
      tomlBaseUrl = toml.root.base_url;
    }
    if (!tomlBaseUrl) {
      const firstProviderSection = Object.keys(toml.sections).find(
        (key) => key.startsWith('model_providers.') && nonEmptyString(toml.sections[key]?.base_url)
      );
      if (firstProviderSection) {
        tomlBaseUrl = toml.sections[firstProviderSection].base_url;
      }
    }
    rawBaseUrl = tomlBaseUrl || DEFAULT_BASE_URLS.openai;
    apiKey = nonEmptyString(auth.OPENAI_API_KEY) || nonEmptyString(env.OPENAI_API_KEY);
    models = dedupeModels([toml.root.model, ...collectModelEntries(settings.modelCatalog)]);
  } else if (appType === 'gemini') {
    protocol = 'gemini';
    authHeaderMode = 'x-goog-api-key';
    rawBaseUrl = nonEmptyString(env.GOOGLE_GEMINI_BASE_URL) || DEFAULT_BASE_URLS.gemini;
    apiKey = nonEmptyString(env.GEMINI_API_KEY);
    models = dedupeModels([env.GEMINI_MODEL]);
  } else {
    protocol = inferProtocolFromApiField(nonEmptyString(settings.api));
    authHeaderMode = defaultAuthMode(protocol);
    rawBaseUrl =
      nonEmptyString(settings.baseURL) ||
      nonEmptyString(settings.baseUrl) ||
      nonEmptyString(options.baseURL) ||
      nonEmptyString(options.baseUrl) ||
      nonEmptyString(env.OPENAI_BASE_URL) ||
      DEFAULT_BASE_URLS[protocol];
    const apiKeyEnvName = nonEmptyString(settings.apiKeyEnv);
    // Security rule: NEVER read host process.env; only look inside settings_config.env!
    const envVarKey = apiKeyEnvName ? nonEmptyString(env[apiKeyEnvName]) : '';
    apiKey =
      nonEmptyString(settings.apiKey) ||
      nonEmptyString(options.apiKey) ||
      nonEmptyString(auth.OPENAI_API_KEY) ||
      envVarKey;
    models = dedupeModels([settings.model, ...collectModelEntries(settings.models)]);
  }

  const urlCheck = validateAndNormalizeHttpUrl(rawBaseUrl);
  if (!urlCheck.ok) {
    return baseUnsupported(protocol, urlCheck.reason);
  }

  const defaultModel = models[0] ?? '';
  return {
    summary: {
      providerId,
      appType,
      name,
      protocol,
      baseUrlPreview: urlCheck.preview,
      hasCredential: apiKey.length > 0,
      isCurrent,
      inFailoverQueue,
      sortIndex,
      defaultModel,
      models,
      proxyEnabled,
      ...(proxyUrl ? { proxyUrl } : {}),
      supported: true
    },
    protocol,
    baseUrl: urlCheck.normalized,
    apiKey,
    authHeaderMode,
    defaultModel
  };
}

function compareSummaries(a: CcSwitchProviderSummary, b: CcSwitchProviderSummary): number {
  if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
  const sortA = a.sortIndex ?? Number.MAX_SAFE_INTEGER;
  const sortB = b.sortIndex ?? Number.MAX_SAFE_INTEGER;
  if (sortA !== sortB) return sortA - sortB;
  const appCmp = a.appType.localeCompare(b.appType);
  if (appCmp !== 0) return appCmp;
  return a.name.localeCompare(b.name);
}

export class CcSwitchReader {
  private readonly defaultDbPath: string;
  private readonly maxBytes: number;
  private readonly wasmLocateFile?: (file: string) => string;

  constructor(options: CcSwitchReaderOptions = {}) {
    this.defaultDbPath = options.defaultDbPath ?? getDefaultCcSwitchDbPath();
    this.maxBytes = options.maxBytes ?? MAX_CC_SWITCH_DB_BYTES;
    this.wasmLocateFile = options.wasmLocateFile;
  }

  private async withReadOnlyDb<T>(
    dbPath: string,
    fn: (db: SqlJsDatabase, tables: Set<string>) => T
  ): Promise<T> {
    const stat = await fs.promises.stat(dbPath);
    if (!stat.isFile()) {
      throw new AppError(ERROR_CODES.AI_PROVIDER_UNAVAILABLE, 'CC-Switch 数据库路径不是普通文件。');
    }
    if (stat.size > this.maxBytes) {
      throw new AppError(
        ERROR_CODES.RESPONSE_TOO_LARGE,
        `CC-Switch 数据库超过大小上限（${stat.size} > ${this.maxBytes} 字节）。`
      );
    }

    const buffer = await fs.promises.readFile(dbPath);
    const SQL = await loadSqlJs(this.wasmLocateFile);
    const db = new SQL.Database(new Uint8Array(buffer));
    try {
      const tables = getTableNames(db);
      return fn(db, tables);
    } finally {
      db.close();
    }
  }

  private loadProxyMap(db: SqlJsDatabase, tables: Set<string>): Map<string, ProxyConfigRow> {
    const map = new Map<string, ProxyConfigRow>();
    if (!tables.has('proxy_config')) return map;
    const rows = queryRows<ProxyConfigRow>(
      db,
      'SELECT app_type, proxy_enabled, listen_address, listen_port, enabled FROM proxy_config'
    );
    for (const row of rows) {
      map.set(String(row.app_type), row);
    }
    return map;
  }

  async detect(customDbPath?: string): Promise<CcSwitchDetectResult> {
    let resolved: { dbPath: string; isCustomPath: boolean };
    try {
      resolved = resolveCcSwitchDbPath(customDbPath, this.defaultDbPath);
    } catch (error) {
      return {
        available: false,
        dbPath: customDbPath?.trim() || this.defaultDbPath,
        isCustomPath: Boolean(customDbPath?.trim()),
        providers: [],
        hasUsageTable: false,
        error: formatSafeError(error)
      };
    }

    try {
      return await this.withReadOnlyDb(resolved.dbPath, (db, tables) => {
        const hasUsageTable = tables.has('usage_daily_rollups');
        if (!tables.has('providers')) {
          return {
            available: true,
            dbPath: resolved.dbPath,
            isCustomPath: resolved.isCustomPath,
            providers: [],
            hasUsageTable
          };
        }
        const proxyMap = this.loadProxyMap(db, tables);
        const rows = queryRows<ProviderRow>(
          db,
          `SELECT id, app_type, name, settings_config, sort_index, is_current, in_failover_queue
           FROM providers`
        );
        const providers = rows
          .map((row) => toSafeSummary(parseProviderRow(row, proxyMap)))
          .sort(compareSummaries);
        return {
          available: true,
          dbPath: resolved.dbPath,
          isCustomPath: resolved.isCustomPath,
          providers,
          hasUsageTable
        };
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      return {
        available: false,
        dbPath: resolved.dbPath,
        isCustomPath: resolved.isCustomPath,
        providers: [],
        hasUsageTable: false,
        error:
          code === 'ENOENT'
            ? `未找到 CC-Switch 数据库：${resolved.dbPath}`
            : `读取 CC-Switch 数据库失败：${formatSafeError(error)}`
      };
    }
  }

  async resolveRuntime(config: CcSwitchProviderConfig): Promise<ResolvedCcSwitchRuntime> {
    const appType = nonEmptyString(config.appType);
    const providerId = nonEmptyString(config.providerId);
    if (!appType || !providerId) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '请选择有效的 CC-Switch Provider（缺少 appType 或 providerId）。');
    }
    const { dbPath } = resolveCcSwitchDbPath(config.dbPath, this.defaultDbPath);

    let result: { runtime: ResolvedCcSwitchRuntime | null; proxyRow?: ProxyConfigRow };
    try {
      result = await this.withReadOnlyDb(dbPath, (db, tables) => {
        if (!tables.has('providers')) {
          return { runtime: null };
        }
        const proxyMap = this.loadProxyMap(db, tables);
        const rows = queryRows<ProviderRow>(
          db,
          `SELECT id, app_type, name, settings_config, sort_index, is_current, in_failover_queue
           FROM providers
           WHERE app_type = ? AND id = ?
           LIMIT 1`,
          [appType, providerId]
        );
        if (rows.length === 0) {
          return { runtime: null, proxyRow: proxyMap.get(appType) };
        }
        return {
          runtime: parseProviderRow(rows[0], proxyMap),
          proxyRow: proxyMap.get(appType)
        };
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        `无法读取 CC-Switch 数据库：${formatSafeError(error)}`
      );
    }

    if (!result.runtime) {
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        `未在 CC-Switch 数据库中找到 Provider：${appType}/${providerId}`
      );
    }
    if (!result.runtime.summary.supported) {
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        `该 CC-Switch Provider 暂不支持：${result.runtime.summary.unsupportedReason ?? '配置无效'}`
      );
    }

    let effectiveBaseUrl = result.runtime.baseUrl;
    if (config.useLocalProxy === true) {
      const proxyRow = result.proxyRow;
      const proxyActive = Boolean(
        proxyRow && (Number(proxyRow.enabled) === 1 || Number(proxyRow.proxy_enabled) === 1)
      );
      if (proxyActive && proxyRow) {
        const checked = isValidLoopbackProxy(proxyRow.listen_address, proxyRow.listen_port);
        if (!checked.ok) {
          throw new AppError(ERROR_CODES.SSRF_BLOCKED, checked.reason);
        }
        effectiveBaseUrl = checked.url;
      }
    }

    return {
      ...result.runtime,
      baseUrl: effectiveBaseUrl
    };
  }

  async readDailyUsage(targetDate: string, customDbPath?: string): Promise<CcSwitchDailyUsageResult> {
    let resolved: { dbPath: string; isCustomPath: boolean };
    try {
      resolved = resolveCcSwitchDbPath(customDbPath, this.defaultDbPath);
    } catch (error) {
      return {
        available: false,
        hasUsageTable: false,
        rows: [],
        warning: `CC-Switch 用量路径无效：${formatSafeError(error)}`
      };
    }

    if (!fs.existsSync(resolved.dbPath)) {
      return {
        available: false,
        hasUsageTable: false,
        rows: [],
        warning: `未找到 CC-Switch 数据库，已跳过当日用量采集`
      };
    }

    try {
      return await this.withReadOnlyDb(resolved.dbPath, (db, tables) => {
        if (!tables.has('usage_daily_rollups')) {
          return {
            available: true,
            hasUsageTable: false,
            rows: [],
            warning: 'CC-Switch 数据库中缺少 usage_daily_rollups 表，已跳过用量统计'
          };
        }

        const hasProviders = tables.has('providers');
        const sql = hasProviders
          ? `SELECT
               u.app_type,
               u.provider_id,
               COALESCE(p.name, u.provider_id) AS provider_name,
               u.model,
               SUM(u.request_count) AS request_count,
               SUM(u.success_count) AS success_count,
               SUM(u.input_tokens) AS input_tokens,
               SUM(u.output_tokens) AS output_tokens,
               SUM(u.cache_read_tokens) AS cache_read_tokens,
               SUM(u.cache_creation_tokens) AS cache_creation_tokens,
               SUM(CAST(u.total_cost_usd AS REAL)) AS total_cost_usd
             FROM usage_daily_rollups u
             LEFT JOIN providers p ON p.id = u.provider_id AND p.app_type = u.app_type
             WHERE u.date = ?
             GROUP BY u.app_type, u.provider_id, u.model
             ORDER BY total_cost_usd DESC, request_count DESC`
          : `SELECT
               u.app_type,
               u.provider_id,
               u.provider_id AS provider_name,
               u.model,
               SUM(u.request_count) AS request_count,
               SUM(u.success_count) AS success_count,
               SUM(u.input_tokens) AS input_tokens,
               SUM(u.output_tokens) AS output_tokens,
               SUM(u.cache_read_tokens) AS cache_read_tokens,
               SUM(u.cache_creation_tokens) AS cache_creation_tokens,
               SUM(CAST(u.total_cost_usd AS REAL)) AS total_cost_usd
             FROM usage_daily_rollups u
             WHERE u.date = ?
             GROUP BY u.app_type, u.provider_id, u.model
             ORDER BY total_cost_usd DESC, request_count DESC`;

        const rawRows = queryRows<Record<string, unknown>>(db, sql, [targetDate]);
        const safeNum = (v: unknown): number => {
          const n = Number(v);
          return Number.isFinite(n) ? n : 0;
        };

        const rows: CcSwitchDailyUsageRow[] = rawRows.map((row) => ({
          appType: String(row.app_type ?? ''),
          providerId: String(row.provider_id ?? ''),
          providerName: nonEmptyString(row.provider_name) || String(row.provider_id ?? ''),
          model: String(row.model ?? ''),
          requestCount: safeNum(row.request_count),
          successCount: safeNum(row.success_count),
          inputTokens: safeNum(row.input_tokens),
          outputTokens: safeNum(row.output_tokens),
          cacheReadTokens: safeNum(row.cache_read_tokens),
          cacheCreationTokens: safeNum(row.cache_creation_tokens),
          totalCostUsd: safeNum(row.total_cost_usd)
        }));

        return {
          available: true,
          hasUsageTable: true,
          rows
        };
      });
    } catch (error) {
      return {
        available: false,
        hasUsageTable: false,
        rows: [],
        warning: `读取 CC-Switch 当日用量失败：${formatSafeError(error)}`
      };
    }
  }
}
