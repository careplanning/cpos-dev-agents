import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { expressLoginGate } from './app-kit.js';

function clean(v) {
  const t = (v ?? '').trim();
  return t === '' ? null : t;
}
export function healthAppEnv(env = process.env) {
  const v = (env.APP_ENV ?? '').trim().toLowerCase();
  if (v === 'staging' || v === 'stg') return 'staging';
  if (v === 'production' || v === 'prod') return 'production';
  return 'unknown';
}
export function healthPayload(app, env = process.env, now = new Date()) {
  return {
    status: 'ok',
    app,
    appEnv: healthAppEnv(env),
    revision: clean(env.K_REVISION),
    timestamp: now.toISOString(),
  };
}
export function buildInfo(app, env = process.env) {
  const sha = clean(env.BUILD_SHA);
  return {
    app,
    appEnv: healthAppEnv(env),
    revision: clean(env.K_REVISION),
    sha,
    shortSha: sha ? sha.slice(0, 7) : null,
    builtAt: clean(env.BUILT_AT),
  };
}

const DEFAULT_MAX_MESSAGE = 300;
export const INVALID_JSON_BODY_MESSAGE = 'invalid JSON body';
export function isBodyParseFailure(err) {
  if (err === null || typeof err !== 'object') return false;
  return err.type === 'entity.parse.failed' || err.name === 'SyntaxError' || err instanceof SyntaxError;
}
export function errorLogFields(err, maxMessage = DEFAULT_MAX_MESSAGE) {
  const isObject = err !== null && typeof err === 'object';
  const name = isObject && typeof err.name === 'string' && err.name ? err.name : isObject ? 'Error' : typeof err;
  const type = isObject && typeof err.type === 'string' ? err.type : null;
  const rawStatus = isObject
    ? typeof err.status === 'number'
      ? err.status
      : typeof err.statusCode === 'number'
        ? err.statusCode
        : null
    : null;
  const status = rawStatus !== null && Number.isInteger(rawStatus) ? rawStatus : null;
  const rawMessage = isBodyParseFailure(err)
    ? INVALID_JSON_BODY_MESSAGE
    : isObject
      ? typeof err.message === 'string'
        ? err.message
        : ''
      : err === undefined
        ? ''
        : String(err);
  const message = rawMessage.length > maxMessage ? `${rawMessage.slice(0, maxMessage)}…` : rawMessage;
  return { name, type, status, message };
}
export function formatErrorForLog(err) {
  const f = errorLogFields(err);
  const parts = [`name=${f.name}`];
  if (f.type) parts.push(`type=${f.type}`);
  if (f.status !== null) parts.push(`status=${f.status}`);
  parts.push(`message=${JSON.stringify(f.message)}`);
  return parts.join(' ');
}

/**
 * An error that carries another service's answer: the client's CposApiError, or any error with a response body.
 * Its message holds the upstream path and text (which can name a person), so it never reaches the browser.
 */
export function isUpstreamError(err) {
  if (err === null || typeof err !== 'object' || isBodyParseFailure(err)) return false;
  return err.name === 'CposApiError' || (err.body !== undefined && err.body !== null);
}

export function httpStatusOfError(err) {
  for (const v of [err?.status, err?.statusCode]) {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 400 && v <= 599) {
      // The person is signed in here. A 401 or 403 from upstream is about the app's own credentials or scope.
      return isUpstreamError(err) && (v === 401 || v === 403) ? 502 : v;
    }
  }
  return 500;
}
function hasJapanese(s) {
  return /[ぁ-んァ-ヶ一-龠]/.test(s);
}
const BY_STATUS = {
  400: 'リクエストの内容が正しくありません。入力を確認してください。',
  401: 'ログインの有効期限が切れています。もう一度サインインしてください。',
  403: 'この操作を行う権限がありません。管理者にご連絡ください。',
  404: '対象が見つかりませんでした。',
  409: '他の人が同時に更新した可能性があります。画面を開き直してからやり直してください。',
  413: 'データが大きすぎるため受け付けられませんでした。ファイルを小さくするか、分けて送信してください。',
  415: 'この形式のファイルは扱えません。',
  429: 'アクセスが集中しています。しばらく待ってからやり直してください。',
  502: 'CPOS から情報を受け取れませんでした。続くときは管理者にご連絡ください。',
  503: '一時的に利用できません。しばらく待ってからやり直してください。',
  504: '時間内に処理が終わりませんでした。件数を減らしてやり直してください。',
};
export function japaneseErrorText(err, status, rawMessage) {
  const type = err?.type;
  if (status === 413 || type === 'entity.too.large') return BY_STATUS[413];
  if (isBodyParseFailure(err)) return BY_STATUS[400];
  if (rawMessage && !isUpstreamError(err) && hasJapanese(rawMessage)) return rawMessage;
  return BY_STATUS[status] ?? 'サーバーでエラーが発生しました。管理者にご連絡ください。';
}

export const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Referrer-Policy': 'same-origin',
});
export const HSTS_HEADER_VALUE = 'max-age=31536000; includeSubDomains';
export function isHttpsRequest(req) {
  if (req.secure) return true;
  const forwarded = req.header('x-forwarded-proto') ?? '';
  return forwarded.split(',')[0]?.trim().toLowerCase() === 'https';
}
export function securityHeaders() {
  return function apply(req, res, next) {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    if (isHttpsRequest(req)) res.setHeader('Strict-Transport-Security', HSTS_HEADER_VALUE);
    next();
  };
}

export function maskPath(path) {
  const parts = (path || '/').split('/').filter(Boolean);
  const head = parts.slice(0, 3).join('/');
  return parts.length > 3 ? `/${head}/…` : `/${head}`;
}
export function noResponseWatchdog(thresholdMs = 30_000) {
  return (req, res, next) => {
    const startedAt = Date.now();
    let done = false;
    const timer = setTimeout(() => {
      if (done || res.headersSent) return;
      const route = typeof req.route?.path === 'string' ? maskPath(req.route.path) : '(経路未確定)';
      console.warn(
        `[no-response] ${req.method} ${route} ` + `${Date.now() - startedAt}ms 応答がまだ始まっていません`,
      );
    }, thresholdMs);
    timer.unref?.();
    const stop = () => {
      done = true;
      clearTimeout(timer);
    };
    res.on('finish', stop);
    res.on('close', stop);
    next();
  };
}

export const TRIGGER_SECRET_HEADER = 'x-cpos-trigger-secret';
export const TRIGGER_TASK_HEADER = 'x-cpos-trigger-task';
export const TRIGGER_TIME_HEADER = 'x-cpos-trigger-time';
export const TRIGGER_SECRET_ENV = 'CPOS_TRIGGER_SECRET';

const digest = (value) => createHash('sha256').update(value).digest();

export function verifyTriggerSecret(expected = process.env[TRIGGER_SECRET_ENV]) {
  const expectedDigest = typeof expected === 'string' && expected.trim() ? digest(expected) : null;
  return (req, res, next) => {
    const provided = req.get(TRIGGER_SECRET_HEADER);
    if (!expectedDigest || !provided || !timingSafeEqual(expectedDigest, digest(provided))) {
      return res.status(401).json({ error: '定時処理の認証情報を確認してください。' });
    }
    next();
  };
}

const patched = new WeakSet();

// Express 4 ignores a returned promise. Patch the injected peer's own routing
// layer (including routers registered before startup). Express 5 does this natively.
export function installAsyncRouteSafety(expressFn) {
  const router = expressFn.Router();
  router.use((_req, _res, next) => next());
  const layer = Object.getPrototypeOf(router.stack[0]);
  if (typeof layer.handle_request !== 'function' || patched.has(layer)) return false;

  function invoke(fn, args, next) {
    try {
      const result = fn(...args);
      if (result && typeof result.then === 'function') {
        Promise.resolve(result).catch((error) => next(error || new Error('Rejected promise')));
      }
    } catch (error) {
      next(error);
    }
  }

  layer.handle_request = function (req, res, next) {
    if (this.handle.length > 3) return next();
    invoke(this.handle, [req, res, next], next);
  };
  layer.handle_error = function (error, req, res, next) {
    if (this.handle.length !== 4) return next(error);
    invoke(this.handle, [error, req, res, next], next);
  };
  patched.add(layer);
  return true;
}

/** 待ち受けているアドレスにつながる URL。全部のアドレスで待つ (0.0.0.0・::) ときは手元の URL にする。 */
export function listeningUrl({ address, port }) {
  const host = address === '::' ? 'localhost' : address === '0.0.0.0' ? '127.0.0.1' : address.includes(':') ? `[${address}]` : address;
  return `http://${host}:${port}`;
}

export async function createApp(expressFn, options) {
  installAsyncRouteSafety(expressFn);
  const app = expressFn();
  if (options.trustProxy !== false) app.set('trust proxy', true);
  app.use(noResponseWatchdog(Number(process.env.NO_RESPONSE_WATCHDOG_MS ?? 30_000)));
  app.use(securityHeaders());

  const scheduled = Symbol('scheduled request');
  app.use(
    ['/internal/tasks', '/internal/triggers', '/api/triggers', ...(options.triggerPaths ?? [])],
    verifyTriggerSecret(options.triggerSecret),
    (req, _res, next) => {
      req[scheduled] = true;
      next();
    },
  );
  for (const middleware of options.preMiddleware ?? []) app.use(middleware);
  if (options.loginGate) {
    // The login page posts a URL-encoded form. Express 4's JSON parser would
    // otherwise leave an empty object that the login gate treats as the body.
    app.post(options.loginGate.loginPath ?? '/login', expressFn.urlencoded({ extended: false }));
  }
  app.use(expressFn.json({ limit: options.jsonLimit ?? '5mb' }));

  app.get('/api/health', (_req, res) => {
    const details = typeof options.healthDetails === 'function' ? options.healthDetails() : options.healthDetails;
    res.json({ ...details, ...healthPayload(options.name) });
  });
  if (options.loginGate) {
    const gate = expressLoginGate(options.loginGate);
    app.use((req, res, next) => (req[scheduled] ? next() : gate(req, res, next)));
    app.get('/api/build-info', (req, res) => {
      if (!req.session) return res.status(401).json({ error: 'ログインしてください。' });
      res.json(buildInfo(options.name));
    });
  }

  for (const { path, router } of options.routes ?? []) {
    const mount = path.startsWith('/') ? path : '/' + path;
    app.use(/^\/(api|internal)(\/|$)/.test(mount) ? mount : '/api' + mount, router);
  }
  if (options.staticDir) {
    app.use(expressFn.static(options.staticDir));
    app.get(/^(?!\/(api|internal)(\/|$)).*/, (_req, res) =>
      res.sendFile('index.html', { root: options.staticDir }),
    );
  }
  app.use((error, _req, res, next) => {
    const status = httpStatusOfError(error);
    // Messages, custom error names, bodies and stacks can contain request data.
    const name = error instanceof SyntaxError ? 'SyntaxError' : error instanceof TypeError ? 'TypeError' : 'Error';
    console.error(`[app-runtime] name=${name} status=${status}`);
    if (res.headersSent) return next(Object.assign(new Error('応答中に処理できなくなりました。'), { status }));
    const message = status < 500 && typeof error?.message === 'string' ? error.message : '';
    res.status(status).json({ error: japaneseErrorText(error, status, message) });
  });

  async function start() {
    const server = await new Promise((resolve, reject) => {
      const listener = createServer(app);
      listener.once('error', reject);
      listener.listen(options.port, options.host, () => {
        listener.removeListener('error', reject);
        resolve(listener);
      });
      listener.keepAliveTimeout = 620_000;
      listener.headersTimeout = 630_000;
    });
    try {
      await options.onReady?.({ baseUrl: listeningUrl(server.address()) });
      return server;
    } catch (error) {
      await new Promise((resolve) => server.close(resolve));
      throw error;
    }
  }
  return { app, start };
}
