import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import {
  buildInfo,
  errorLogFields,
  formatErrorForLog,
  healthPayload,
  httpStatusOfError,
  isUpstreamError,
  japaneseErrorText,
  listeningUrl,
  noResponseWatchdog,
  maskPath,
} from '@cpos/kit/express';
import { CposApiError } from '@cpos/kit/client';

test('public health contains revision only, private build info includes the SHA', () => {
  const env = {
    APP_ENV: ' Stg ',
    BUILD_SHA: ' 123456789abcdef ',
    K_REVISION: ' test-01 ',
    BUILT_AT: ' test-time ',
  };
  assert.deepEqual(healthPayload('test', env, new Date(0)), {
    status: 'ok',
    app: 'test',
    appEnv: 'staging',
    revision: 'test-01',
    timestamp: new Date(0).toISOString(),
  });
  assert.deepEqual(buildInfo('test', env), {
    app: 'test',
    appEnv: 'staging',
    sha: '123456789abcdef',
    shortSha: '1234567',
    revision: 'test-01',
    builtAt: 'test-time',
  });
  assert.equal(buildInfo('test', {}).sha, null);
  assert.equal(healthPayload('test', { APP_ENV: 'prod' }).appEnv, 'production');
});

test('body parsing errors never include a request excerpt in responses or logs', () => {
  const err = Object.assign(new SyntaxError('TEST-利用者 JSON'), {
    statusCode: 400,
    type: 'entity.parse.failed',
    body: 'TEST-本文',
  });
  assert.equal(httpStatusOfError(err), 400);
  assert.equal(httpStatusOfError({ status: 999 }), 500);
  assert.deepEqual(errorLogFields(err), {
    name: 'SyntaxError',
    type: 'entity.parse.failed',
    status: 400,
    message: 'invalid JSON body',
  });
  assert.doesNotMatch(formatErrorForLog(err), /TEST-|stack|本文/);
  assert.doesNotMatch(japaneseErrorText(err, 400, err.message), /TEST-/);
  assert.match(japaneseErrorText({}, 413, 'too large'), /大き/);
  assert.equal(japaneseErrorText({}, 409, '画面を更新してください'), '画面を更新してください');
  assert.match(errorLogFields(new Error('x'.repeat(400))).message, /^x{300}…$/u);
  assert.doesNotThrow(() => formatErrorForLog(undefined));
});

test('watchdog reports an unanswered route once and cancels on finish or close', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const warnings = t.mock.method(console, 'warn', () => {});
  for (const event of [null, 'finish', 'close', 'headersSent']) {
    const res = new EventEmitter();
    let advanced = false;
    noResponseWatchdog(30)({ method: 'GET', path: '/api/reports/pdf/mu_TEST_1' }, res, () => {
      advanced = true;
    });
    assert.ok(advanced);
    if (event === 'headersSent') res.headersSent = true;
    else if (event) res.emit(event);
    t.mock.timers.tick(60);
  }
  assert.equal(warnings.mock.callCount(), 1);
  assert.equal(maskPath('/api/reports/pdf/mu_TEST_1'), '/api/reports/pdf/…');
  assert.doesNotMatch(warnings.mock.calls[0].arguments[0], /mu_TEST_1/);
});

test('an upstream error never returns the CPOS path or text, and its 401 / 403 is not the person\'s', () => {
  const upstream = (status, error) => new CposApiError({
    status, error, message: 'TEST-本文', method: 'GET', path: '/api/master-users/mu_TEST_1', body: { error },
  });
  for (const [status, answered] of [[401, 502], [403, 502], [404, 404], [409, 409], [503, 503]]) {
    const err = upstream(status, '利用者 TEST-氏名 の答え');
    assert.equal(isUpstreamError(err), true);
    assert.equal(httpStatusOfError(err), answered);
    const text = japaneseErrorText(err, answered, err.message);
    assert.doesNotMatch(text, /TEST-|mu_TEST_1|\/api\//);
    assert.match(text, /[ぁ-ん]/);
  }
  // Another client's error that carries the response body, without the class name.
  const other = Object.assign(new Error('利用者 TEST-氏名'), { status: 403, body: { error: 'TEST' } });
  assert.equal(httpStatusOfError(other), 502);
  assert.doesNotMatch(japaneseErrorText(other, 502, other.message), /TEST-/);
  // The app's own refusal keeps its status and words.
  const own = Object.assign(new Error('この事業所の記録ではありません'), { status: 403 });
  assert.equal(isUpstreamError(own), false);
  assert.equal(httpStatusOfError(own), 403);
  assert.equal(japaneseErrorText(own, 403, own.message), 'この事業所の記録ではありません');
});

test('KIT-19: 起動の知らせの URL は、実際に待ち受けているアドレスから作る', () => {
  assert.equal(listeningUrl({ address: '192.0.2.10', port: 3000 }), 'http://192.0.2.10:3000');
  assert.equal(listeningUrl({ address: '::1', port: 3000 }), 'http://[::1]:3000');
  // 全部のアドレスで待つときは、手元からつながる URL にする。host を指定しないとき (::) は今までと同じ localhost。
  assert.equal(listeningUrl({ address: '0.0.0.0', port: 3000 }), 'http://127.0.0.1:3000');
  assert.equal(listeningUrl({ address: '::', port: 3000 }), 'http://localhost:3000');
});
