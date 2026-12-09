import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, apiRaw, createApiClient } from '@cpos/kit/browser';

function recorder(answer = () => Response.json({ ok: true }), config = {}) {
  const calls = [];
  const client = createApiClient({
    ...config,
    fetchImpl: async (url, init) => {
      calls.push([url, init]);
      return answer();
    },
  });
  return { client, calls };
}

test('shim methods send same-origin requests with JSON, query and caller headers', async () => {
  assert.equal(typeof apiRaw.raw, 'function');
  const { client, calls } = recorder(undefined, {
    defaultHeaders: { 'x-base': 'ok', 'x-test': 'default' },
    getDynamicHeaders: async () => ({ 'x-test': 'dynamic' }),
  });
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const write = ['post', 'put', 'patch'].includes(method);
    const init = { query: { text: 'a b', unused: null, count: 0, flag: false }, headers: new Headers({ 'x-test': 'request' }) };
    const result = write ? await client[method]('/test?old=1', { value: 0 }, init) : await client[method]('/test?old=1', init);
    assert.deepEqual(result, { ok: true });
    const [url, options] = calls.at(-1);
    assert.equal(url, '/api/test?old=1&text=a+b&count=0&flag=false');
    assert.equal(options.method, method.toUpperCase());
    assert.equal(options.credentials, 'include');
    assert.equal(new Headers(options.headers).get('x-test'), 'request');
    assert.equal(new Headers(options.headers).get('x-base'), 'ok');
    assert.equal(new Headers(options.headers).get('content-type'), write ? 'application/json' : null);
    assert.equal(options.body, write ? '{"value":0}' : undefined);
    assert.equal('query' in options, false);
  }
});

test('the shim text/204/raw results and raw body are preserved', async () => {
  assert.equal(await recorder(() => new Response('done')).client.get('/test'), 'done');
  assert.equal(await recorder(() => new Response(null, { status: 204 })).client.delete('/test'), undefined);
  const response = new Response('raw');
  const { client, calls } = recorder(() => response, { baseUrl: '/gateway/' });
  assert.equal(await client.raw('test', { method: 'POST', body: 'input' }), response);
  assert.equal(calls[0][0], '/gateway/test');
  assert.equal(calls[0][1].body, 'input');
});

test('facility-bound requests stop before fetch, including raw and parameterized paths', async () => {
  for (const config of [{}, { baseUrl: '/proxy/api' }]) {
    const { client, calls } = recorder(undefined, config);
    await assert.rejects(client.get('/care-management/v2/capabilities'), /事業所/);
    await assert.rejects(client.get('/care-management/v2/persons/mu_TEST_1/assessment?month=1'), /事業所/);
    await assert.rejects(client.raw('/care-management/v2/intake-contexts', { method: 'POST' }), /事業所/);
    assert.equal(calls.length, 0);
  }
});

test('the chosen facility is sent in the header for parsed and raw calls', async () => {
  const { client, calls } = recorder(undefined, { facilityId: 'fac_TEST_default' });
  await client.get('/care-management/v2/capabilities');
  await client.raw('/care-management/v2/capabilities', { facilityId: 'fac_TEST_other' });
  assert.deepEqual(calls.map(([, init]) => new Headers(init.headers).get('x-cpos-facility-id')), ['fac_TEST_default', 'fac_TEST_other']);
  const withHeader = recorder(undefined, { getDynamicHeaders: () => ({ 'x-cpos-facility-id': 'fac_TEST_header' }) });
  await withHeader.client.get('/care-management/v2/capabilities');
  assert.equal(withHeader.calls.length, 1);
  await assert.rejects(withHeader.client.get('/care-management/v2/capabilities?facilityId=fac_TEST_other'), /事業所/);
  assert.equal(withHeader.calls.length, 1);
});

test('HTTP errors never expose arbitrary error text or a full insured number', async () => {
  const number = '99' + '1234' + '5678';
  const detail = 'TEST-利用者 ' + number + ' test@example.com';
  for (const raw of [false, true]) {
    const { client } = recorder(() => Response.json({ error: detail, nested: { internal: detail } }, { status: 422 }));
    await assert.rejects(raw ? client.raw('/test') : client.get('/test'), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 422);
      const exposed = [err.message, JSON.stringify(err.body), err.stack].join(' ');
      for (const privateText of [number, 'TEST-利用者', 'test@example.com']) assert.ok(!exposed.includes(privateText));
      assert.match(err.message, /5678/);
      return true;
    });
  }
  const { client } = recorder(() => new Response(detail, { status: 500 }));
  await assert.rejects(client.raw('/test'), (err) => err instanceof ApiError && !JSON.stringify(err).includes('TEST-利用者'));
});

test('credentials and selected facility stay on the configured origin', async () => {
  const { client, calls } = recorder(undefined, { baseUrl: 'https://example.test/api' });
  await client.get('https://example.test/api/test', { mode: 'cors' });
  assert.equal(calls[0][1].mode, 'same-origin');
  assert.equal(calls[0][1].redirect ?? 'follow', 'follow');
  for (const path of ['https://other.example.test/api/test', '//other.example.test/api/test']) {
    await assert.rejects(client.get(path), /接続先/);
  }
  assert.equal(calls.length, 1);
});

test('master users and every operation requiring a facility query send one selected facility', async () => {
  const { default: catalog } = await import('../api.json', { with: { type: 'json' } });
  const routes = catalog.operations.filter(op =>
    op.params.some(param => param.name === 'facilityId' && param.in === 'query' && param.required));
  assert.ok(routes.length > 0);
  const { client, calls } = recorder(undefined, { facilityId: 'fac_TEST_A' });
  for (const op of [...routes, { method: 'GET', path: '/api/platform/master-users' }]) {
    const path = op.path.slice(4).replace(/\{[^}]+\}/g, 'mu_TEST_1');
    await client.raw(path, { method: op.method });
    const [url, init] = calls.at(-1);
    assert.deepEqual(new URL(url, 'http://localhost').searchParams.getAll('facilityId'), ['fac_TEST_A'], op.path);
    assert.equal(init.headers.get('x-cpos-facility-id'), 'fac_TEST_A');
  }
  const before = calls.length;
  for (const query of ['?facilityId=fac_TEST_B', '?facilityId=fac_TEST_A&facilityId=fac_TEST_B']) {
    await assert.rejects(client.get('/platform/master-users' + query), /事業所/);
  }
  assert.equal(calls.length, before);
  await client.get('/platform/master-users', { query: { facilityId: 'fac_TEST_A' } });
  assert.deepEqual(new URL(calls.at(-1)[0], 'http://localhost').searchParams.getAll('facilityId'), ['fac_TEST_A']);
});

test('facility in the path provides the selection and must match any explicit selection', async () => {
  const { client, calls } = recorder();
  await client.get('/auth-users/by-facility/fac_TEST_A');
  assert.equal(calls[0][1].headers.get('x-cpos-facility-id'), 'fac_TEST_A');
  await assert.rejects(client.get('/auth-users/by-facility/fac_TEST_A', { facilityId: 'fac_TEST_B' }), /事業所/);
  assert.equal(calls.length, 1);
});

test('malformed path encoding gives an actionable ApiError before fetch', async () => {
  const { client, calls } = recorder();
  await assert.rejects(client.get('/test/%E0%A4%A'), error => error instanceof ApiError && /接続先/.test(error.message));
  assert.equal(calls.length, 0);
});
