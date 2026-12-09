// 同居アプリ向けの fetch クライアント。事業所必須の操作は kit と同じ生成台帳から引く。
import catalog from './api.json' with { type: 'json' };

const facilityHeader = 'X-Cpos-Facility-Id';
const scopedRoutes = catalog.operations.filter(op => op.facilityRequired).map(op => ({
  method: op.method,
  queryFacility: op.params.some(p => p.name === 'facilityId' && p.in === 'query' && p.required),
  segments: op.path.split('/'),
}));

function facilityRoute(method, segments) {
  return scopedRoutes.find(route => method === route.method &&
    route.segments.length === segments.length &&
    route.segments.every((part, i) => part === segments[i] || (part.startsWith('{') && segments[i])));
}

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

async function httpError(response) {
  // サーバーの誤りには氏名・住所などの自由記述もある。本文をそのまま持ち出さない。
  let detail;
  const json = response.headers.get('content-type')?.includes('application/json');
  try {
    if (json) {
      const body = await response.json();
      detail = typeof body?.error === 'string' ? body.error : '';
    } else {
      detail = await response.text();
    }
  } catch {
    detail = '';
  }
  const lastFour = detail.match(/(?<![0-9])\d{6}(\d{4})(?![0-9])/)?.[1];
  const hint = response.status === 403 ? '利用できる権限を確認してください。' : '内容を確認して、もう一度お試しください。';
  const message = `処理できませんでした（${response.status}）。${hint}` +
    (lastFour ? ` 番号の下4桁: ${lastFour}` : '');
  return new ApiError(message, response.status, json ? { error: message } : message);
}

function target(baseUrl, path, query) {
  const pageOrigin = globalThis.location?.origin;
  const base = new URL(baseUrl, pageOrigin ?? 'http://localhost');
  const prefix = base.pathname.replace(/\/$/, '');
  const absolute = /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(path);
  const url = absolute ? new URL(path, base) : new URL(prefix + '/' + path.replace(/^\//, ''), base.origin);
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== (pageOrigin ?? base.origin) || url.username || url.password) {
    throw new ApiError('接続先を確認してください。', 0, null);
  }
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value != null) url.searchParams.append(key, String(value));
  }
  let pathname;
  try {
    pathname = decodeURI(url.pathname).replace(/\/$/, '');
  } catch {
    throw new ApiError('接続先を確認してください。', 0, null);
  }
  const apiPath = prefix && pathname.startsWith(prefix + '/') ? '/api' + pathname.slice(prefix.length) : pathname;
  const relative = !absolute && baseUrl.startsWith('/') && !baseUrl.startsWith('//');
  return { url, apiPath, relative };
}

export function createApiClient(config = {}) {
  async function send(method, path, body, options = {}, raw = false) {
    const { query, facilityId, headers: requestHeaders, ...init } = options;
    const verb = (init.method ?? method).toUpperCase();
    const { url, relative, apiPath } = target(config.baseUrl ?? '/api', path, query);
    const headers = new Headers(config.defaultHeaders);
    for (const source of [await config.getDynamicHeaders?.(), requestHeaders]) {
      new Headers(source).forEach((value, key) => headers.set(key, value));
    }
    const segments = apiPath.split('/');
    const route = facilityRoute(verb, segments);
    const pathIndex = route?.segments.indexOf('{facilityId}') ?? -1;
    // Decode the original segment once. The route matcher uses decoded path names.
    const pathFacility = pathIndex < 0 ? undefined : decodeURIComponent(url.pathname.replace(/\/$/, '').split('/').at(pathIndex - segments.length));
    const selected = (facilityId ?? headers.get(facilityHeader) ?? config.facilityId ?? pathFacility)?.trim();
    const masterList = verb === 'GET' && apiPath === '/api/platform/master-users';
    if ((route || masterList) && !selected) throw new ApiError('利用する事業所を選んでください。', 0, null);
    if (selected) {
      if ((pathFacility !== undefined && pathFacility !== selected) ||
          url.searchParams.getAll('facilityId').some(value => value !== selected)) {
        throw new ApiError('指定した事業所と選択中の事業所が違います。事業所を選び直してください。', 0, null);
      }
      headers.set(facilityHeader, selected);
      if (masterList || route?.queryFacility) url.searchParams.set('facilityId', selected);
    }
    const request = { credentials: config.credentials ?? 'include', ...init, mode: 'same-origin', method: verb, headers };
    if (!raw && body !== undefined && verb !== 'GET' && verb !== 'HEAD') {
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
      request.body = JSON.stringify(body);
    }
    const fetchImpl = config.fetchImpl ?? globalThis.fetch;
    let response;
    try {
      response = await fetchImpl(relative ? url.pathname + url.search + url.hash : url.href, request);
    } catch (error) {
      if (error?.name === 'AbortError') throw new DOMException('通信を中止しました。', 'AbortError');
      throw new ApiError('通信できませんでした。接続を確認し、もう一度お試しください。', 0, null);
    }
    if (!response.ok) throw await httpError(response);
    if (raw) return response;
    if (response.status === 204) return undefined;
    try {
      return response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
    } catch {
      throw new ApiError('応答を読み取れませんでした。もう一度お試しください。', response.status, null);
    }
  }
  return {
    get: (path, init) => send('GET', path, undefined, init),
    post: (path, body, init) => send('POST', path, body, init),
    put: (path, body, init) => send('PUT', path, body, init),
    patch: (path, body, init) => send('PATCH', path, body, init),
    delete: (path, init) => send('DELETE', path, undefined, init),
    raw: (path, init) => send('GET', path, undefined, init, true),
  };
}

export const apiRaw = createApiClient();
