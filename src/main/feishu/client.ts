import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AppError,
  ERROR_CODES as E,
  isSecureLink,
  sanitizeSensitiveText,
  type FeishuWorkspaceConfig
} from '@shared/types';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_FEISHU_CONFIG,
  DEFAULT_FEISHU_WORKSPACE_CONFIG
} from '@shared/constants/defaults';
import type { SettingsRepository, SecretStore } from '../storage';
import {
  safeFetchJson,
  type FetchLike,
  type DnsLookupFn
} from '../collectors/external/http-safety';

export function assertSafeFeishuToken(value: unknown, fieldName = 'ID') {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value))
    throw new AppError(E.INVALID_INPUT, '无效的飞书 ' + fieldName);
  return encodeURIComponent(value);
}
export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function resolveFeishuAuthContext(
  repo: SettingsRepository,
  override?: Partial<FeishuWorkspaceConfig>
): FeishuWorkspaceConfig {
  const c = {
    ...DEFAULT_FEISHU_WORKSPACE_CONFIG,
    ...repo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).feishuBase,
    ...override
  };
  if (c.credentialSource === 'reuse_collector') {
    const { authMode, baseUrl, appId, appSecretRef, userTokenRef } = {
      ...DEFAULT_FEISHU_CONFIG,
      ...repo.getSection('collectors.config', DEFAULT_APP_SETTINGS['collectors.config']).feishu
    };
    if (authMode !== 'app_credentials' && authMode !== 'user_token')
      throw new AppError(
        E.FEISHU_AUTH_FAILED,
        '飞书采集器仅群机器人或免应用模式无法读写文档，请配置应用凭据、用户 Token 或独立凭据'
      );
    Object.assign(c, { authMode, baseUrl, appId: appId ?? '', appSecretRef, userTokenRef });
  }
  if (!isSecureLink(c.baseUrl) || /[?#]/.test(c.baseUrl))
    throw new AppError(E.INVALID_INPUT, '飞书地址必须为 HTTPS 且不能包含凭据或参数');
  c.baseUrl = c.baseUrl.replace(/\/+$/, '');
  return c;
}
interface Options {
  fetchImpl?: FetchLike;
  dnsLookup?: DnsLookupFn;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
}
type Cached = { token: string; expires: number };
type Envelope<T> = {
  code?: number;
  data?: T;
  tenant_access_token?: string;
  expire?: number;
  error?: { permission_violations?: Array<{ subject?: string; scope?: string }> };
};
export class FeishuApiClient {
  constructor(
    readonly config: FeishuWorkspaceConfig,
    private store: Pick<SecretStore, 'getSecret'>,
    private opts: Options = {},
    private cache = new Map<string, Cached>()
  ) {}
  get domain() {
    return new URL(this.config.baseUrl).hostname === 'open.larksuite.com'
      ? 'https://larksuite.com'
      : 'https://feishu.cn';
  }
  private async send<T>(
    method: string,
    path: string,
    body?: unknown,
    token?: string,
    signal = this.opts.signal
  ): Promise<Envelope<T>> {
    if (!isSecureLink(this.config.baseUrl) || !path.startsWith('/open-apis/'))
      throw new AppError(E.INVALID_INPUT, '非法飞书 API 地址');
    for (let i = 0; ; i++) {
      signal?.throwIfAborted();
      const r = await safeFetchJson<Envelope<T>>(this.config.baseUrl + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        allowHttp: false,
        maxRedirects: 0,
        maxBytes: 5 * 1024 * 1024,
        timeoutMs: this.config.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
        dnsLookup: this.opts.dnsLookup,
        signal
      }).catch(() => {
        signal?.throwIfAborted();
        throw new AppError(E.FEISHU_API_ERROR, '飞书请求失败，请检查网络与服务地址');
      });
      const code = r.data?.code ?? -1;
      if (r.ok && code === 0 && r.data) return r.data;
      if (i < 2 && (r.status === 429 || code === 99991400)) {
        const retry = r.headers.get('retry-after');
        const ms = retry
          ? Number.isFinite(+retry)
            ? +retry * 1000
            : Date.parse(retry) - (this.opts.now ?? Date.now)()
          : NaN;
        const wait = Number.isFinite(ms) ? Math.max(0, Math.min(5000, ms)) : [600, 1500][i];
        if (this.opts.sleep) await this.opts.sleep(wait, signal);
        else await delay(wait, undefined, { signal });
        continue;
      }
      if (r.status === 401 || [99991661, 99991663, 99991664, 99991668, 99991671].includes(code))
        throw new AppError(E.FEISHU_AUTH_FAILED, '飞书认证失败，请检查凭据');
      if (r.status === 403 || code === 99991672) {
        const violations = r.data?.error?.permission_violations;
        const missingScopes = Array.isArray(violations)
          ? violations
              .map((x) => x?.subject || x?.scope || '')
              .filter((x) => /^[\w.:_-]{1,128}$/.test(x))
          : [];
        throw new AppError(E.FEISHU_PERMISSION_DENIED, '飞书权限不足，请检查应用权限和协作者设置', {
          missingScopes
        });
      }
      if (r.status === 404 || [1770002, 1254040, 1254041, 131005].includes(code))
        throw new AppError(E.NOT_FOUND, '飞书资源不存在');
      if (r.status === 409 || code === 1770021)
        throw new AppError(E.FEISHU_DOC_CONFLICT, '文档版本冲突，请刷新');
      throw new AppError(
        token ? E.FEISHU_API_ERROR : E.FEISHU_AUTH_FAILED,
        sanitizeSensitiveText(
          '飞书请求失败 HTTP ' + r.status + ' / ' + (Number.isInteger(code) ? code : '响应无效')
        )
      );
    }
  }
  async access(signal = this.opts.signal) {
    const c = this.config,
      user = c.authMode === 'user_token';
    const secret = await this.store.getSecret(user ? c.userTokenRef : c.appSecretRef);
    if (!secret || (!user && !c.appId.trim()))
      throw new AppError(E.FEISHU_AUTH_FAILED, '请先配置飞书凭据');
    if (user) return { token: secret, key: '' };
    const key = [c.baseUrl, c.appId, hash(secret)].join('|');
    const now = (this.opts.now ?? Date.now)(),
      cached = this.cache.get(key);
    if (cached && cached.expires > now + 120000) return { token: cached.token, key };
    const res = await this.send(
      'POST',
      '/open-apis/auth/v3/tenant_access_token/internal',
      { app_id: c.appId, app_secret: secret },
      undefined,
      signal
    );
    const token = res.tenant_access_token;
    if (!token) throw new AppError(E.FEISHU_AUTH_FAILED, '获取飞书访问令牌失败');
    this.cache.clear();
    this.cache.set(key, { token, expires: now + (res.expire ?? 7200) * 1000 });
    return { token, key };
  }
  async request<T = unknown>(
    method: string,
    path: string,
    options: { body?: unknown; signal?: AbortSignal } = {}
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const { token, key } = await this.access(options.signal);
      try {
        return (await this.send<T>(method, path, options.body, token, options.signal)).data as T;
      } catch (e) {
        if (!(e instanceof AppError) || e.code !== E.FEISHU_AUTH_FAILED || !key) throw e;
        this.cache.delete(key);
        if (attempt) throw e;
      }
    }
  }
}
export class SerialQueue {
  private entries = new Map<string, Promise<void>>();
  async run<T>(key: string, operation: () => Promise<T>) {
    const result = (this.entries.get(key) ?? Promise.resolve()).then(operation);
    const tail = result.then(
      () => {},
      () => {}
    );
    this.entries.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.entries.get(key) === tail) this.entries.delete(key);
    }
  }
}
