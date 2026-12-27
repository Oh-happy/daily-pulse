/** Renderer-only URL completion. The main process independently validates every URL. */
export function normalizeUserUrl(raw: string): string {
  const value = raw.trim();
  if (!value || value.length > 4096 || /[\s\x00-\x1f\x7f-\x9f]/.test(value)) {
    throw new Error('请输入有效的 HTTP(S) 网页地址。');
  }
  const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`);
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) {
    throw new Error('阅读空间仅支持 HTTP/HTTPS 地址。');
  }
  return url.href;
}
