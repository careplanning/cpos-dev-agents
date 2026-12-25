// KIT 模擬サーバが本物の CPOS より緩くないこと (KIT-13)。
// 本物の答えは CPOS の staging (8f0de5a、KIT-16 の分は d06a14b52) の AppData と /api/auth/me の実装を読んで写した。本物で確かめた形ではないので、
// spec/cpos-live-evidence.json の fromCode に「コードから」と書いてある。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeCpos, DEFAULT_SEED_PATH } from '../fake/server.js';

const APP = 'demo';
const RES = 'notes';

function fakeWithTokens() {
  const seed = JSON.parse(readFileSync(DEFAULT_SEED_PATH, 'utf8'));
  seed.appTokens.push(
    { token: 'cpos_app_sakura_rwd', scopes: [`app-data:${APP}:read`, `app-data:${APP}:write`, `app-data:${APP}:delete`], allowedFacilityIds: ['fac_sakura'] },
    { token: 'cpos_app_org_rw', scopes: [`app-data:${APP}:read`, `app-data:${APP}:write`], allowedFacilityIds: null },
    { token: 'cpos_app_org_w', scopes: [`app-data:${APP}:write`], allowedFacilityIds: null }
  );
  return createFakeCpos({ seed, scopes: ['*'] });
}

async function call(fake, method, path, { token = 'cpos_app_admin', facilityId, body, cookie } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token && !cookie) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  if (facilityId) headers['x-cpos-facility-id'] = facilityId;
  const r = await fake.fetch(`${fake.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const base = `/api/app-data/${APP}/${RES}`;

async function momijiRecord(fake) {
  const r = await call(fake, 'POST', base, { facilityId: 'fac_momiji', body: { facilityId: 'fac_momiji', data: { text: 'momiji' } } });
  assert.equal(r.status, 201);
  return r.body;
}

test('事業所を限ったトークンは、別の事業所の記録を PUT できない (本物は 404)', async () => {
  const fake = fakeWithTokens();
  const rec = await momijiRecord(fake);
  const r = await call(fake, 'PUT', `${base}/${rec.id}`, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_sakura', body: { data: { text: 'x' } } });
  assert.equal(r.status, 404);
  assert.equal(fake.state.appData.get(`${APP}/${RES}`).get(rec.id).data.text, 'momiji', '中身は変わらない');
});

test('事業所を限ったトークンは、別の事業所の記録を DELETE できない (本物は 404)', async () => {
  const fake = fakeWithTokens();
  const rec = await momijiRecord(fake);
  const r = await call(fake, 'DELETE', `${base}/${rec.id}`, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_sakura' });
  assert.equal(r.status, 404);
  assert.ok(fake.state.appData.get(`${APP}/${RES}`).has(rec.id), '消えていない');
});

test('事業所を限ったトークンは、事業所の無い (組織の) 記録も読み書きできない (本物の厳格版)', async () => {
  const fake = fakeWithTokens();
  const org = await call(fake, 'POST', base, { body: { data: { text: 'org' } } });
  assert.equal(org.status, 201);
  for (const [m, body] of [['GET'], ['PUT', { data: { text: 'x' } }], ['DELETE']]) {
    const r = await call(fake, m, `${base}/${org.body.id}`, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_sakura', body });
    assert.equal(r.status, 404, m);
  }
});

test('事業所を限ったトークンは、body の facilityId で別の事業所に作れない (本物は 403)', async () => {
  const fake = fakeWithTokens();
  const r = await call(fake, 'POST', base, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_sakura', body: { facilityId: 'fac_momiji', data: { text: 'x' } } });
  assert.equal(r.status, 403);
  assert.deepEqual(r.body.allowedFacilityIds, ['fac_sakura']);
  assert.match(r.body.error, /この事業所の記録は、このトークンでは作れません/);
  assert.equal(fake.state.appData.get(`${APP}/${RES}`)?.size ?? 0, 0, '作られていない');
  const ok = await call(fake, 'POST', base, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_sakura', body: { facilityId: 'fac_sakura', data: { text: 'y' } } });
  assert.equal(ok.status, 201, '自分の事業所には作れる');
});

test('許可された事業所の職員 (Cookie) は、別の事業所の記録を書き換え・削除できない', async () => {
  const fake = fakeWithTokens();
  const rec = await momijiRecord(fake);
  const cookie = 'cpos_session=acc_staff';
  assert.equal((await call(fake, 'PUT', `${base}/${rec.id}`, { cookie, body: { data: { text: 'x' } } })).status, 404);
  assert.equal((await call(fake, 'DELETE', `${base}/${rec.id}`, { cookie })).status, 404);
  assert.equal((await call(fake, 'POST', base, { cookie, body: { facilityId: 'fac_momiji', data: { text: 'x' } } })).status, 403);
});

test('DELETE には app-data:<appId>:delete が要る (write では消せない。本物と同じ)', async () => {
  const fake = fakeWithTokens();
  const rec = await momijiRecord(fake);
  const r = await call(fake, 'DELETE', `${base}/${rec.id}`, { token: 'cpos_app_org_rw' });
  assert.equal(r.status, 403);
  assert.equal(r.body.requiredScope, `app-data:${APP}:delete`);
  assert.ok(fake.state.appData.get(`${APP}/${RES}`).has(rec.id), '消えていない');
  // 本物は先に read を見る (読めない記録の有無を漏らさない)
  const w = await call(fake, 'DELETE', `${base}/${rec.id}`, { token: 'cpos_app_org_w' });
  assert.equal(w.status, 403);
  assert.equal(w.body.requiredScope, `app-data:${APP}:read`);
  const ok = await call(fake, 'DELETE', `${base}/${rec.id}`, { token: 'cpos_app_admin' });
  assert.equal(ok.status, 204);
});

test('PUT の expectedUpdatedAt が古ければ 409 stale_record (本物と同じ楽観ロック)', async () => {
  const fake = fakeWithTokens();
  const rec = await momijiRecord(fake);
  const first = await call(fake, 'PUT', `${base}/${rec.id}`, { body: { data: { text: 'A' }, expectedUpdatedAt: rec.updatedAt } });
  assert.equal(first.status, 200);
  assert.ok(Date.parse(first.body.updatedAt) > Date.parse(rec.updatedAt), 'updatedAt は必ず進む');
  assert.equal(first.body.expectedUpdatedAt, undefined, '前提条件は保存しない');
  const stale = await call(fake, 'PUT', `${base}/${rec.id}`, { body: { data: { text: 'B' }, expectedUpdatedAt: rec.updatedAt } });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'stale_record');
  assert.equal(stale.body.current.data.text, 'A', '読める actor には今の記録を返す');
  assert.equal(fake.state.appData.get(`${APP}/${RES}`).get(rec.id).data.text, 'A', '書いていない');
  // write だけの actor には current を返さない
  const wOnly = await call(fake, 'PUT', `${base}/${rec.id}`, { token: 'cpos_app_org_w', body: { data: { text: 'C' }, expectedUpdatedAt: rec.updatedAt } });
  assert.equal(wOnly.status, 409);
  assert.equal(wOnly.body.current, null);
  // 付けなければ今までどおり上書き
  assert.equal((await call(fake, 'PUT', `${base}/${rec.id}`, { body: { data: { text: 'D' } } })).status, 200);
});

test('PUT の expectedUpdatedAt: 日時でなければ 400、消えた記録なら 409 (current: null)', async () => {
  const fake = fakeWithTokens();
  const rec = await momijiRecord(fake);
  const bad = await call(fake, 'PUT', `${base}/${rec.id}`, { body: { data: { text: 'x' }, expectedUpdatedAt: 'きのう' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'invalid_expected_updated_at');
  const gone = await call(fake, 'PUT', `${base}/no-such-id`, { body: { data: { text: 'x' }, expectedUpdatedAt: rec.updatedAt } });
  assert.equal(gone.status, 409);
  assert.equal(gone.body.code, 'stale_record');
  assert.equal(gone.body.current, null);
  assert.equal((await call(fake, 'PUT', `${base}/no-such-id`, { body: { data: { text: 'x' } } })).status, 404, '付けなければ 404');
});

test('/api/auth/me の facilityScope.mode は本物と同じ all / list (limited は返さない)', async () => {
  const fake = fakeWithTokens();
  const staff = await call(fake, 'GET', '/api/auth/me', { cookie: 'cpos_session=acc_staff' });
  assert.equal(staff.status, 200);
  assert.deepEqual(staff.body.facilityScope, { mode: 'list', allowedFacilityIds: ['fac_sakura'], managerFacilityIds: [] });
  const none = await call(fake, 'GET', '/api/auth/me', { cookie: 'cpos_session=acc_none' });
  assert.equal(none.body.facilityScope.mode, 'list');
  assert.deepEqual(none.body.facilityScope.allowedFacilityIds, []);
  const admin = await call(fake, 'GET', '/api/auth/me', { cookie: 'cpos_session=acc_admin' });
  assert.deepEqual(admin.body.facilityScope, { mode: 'all', allowedFacilityIds: null, managerFacilityIds: null });
});

test('事業所を限ったトークンは、facilityId を空文字や配列にしても事業所なしで作れない (本物は 403)', async () => {
  const fake = fakeWithTokens();
  for (const facilityId of ['', ['fac_momiji']]) {
    const r = await call(fake, 'POST', base, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_sakura', body: { facilityId, data: { text: 'x' } } });
    assert.equal(r.status, 403, JSON.stringify(facilityId));
  }
  assert.equal(fake.state.appData.get(`${APP}/${RES}`)?.size ?? 0, 0);
});

test('職員 (Cookie) は他の事業所の利用者の記録を読める (組織内の閲覧。本物の既定) が、利用者の無い記録は読めない', async () => {
  const fake = fakeWithTokens();
  const withPerson = await call(fake, 'POST', base, { facilityId: 'fac_momiji', body: { facilityId: 'fac_momiji', insuredNumber: '0000000001', data: { t: 1 } } });
  const noPerson = await momijiRecord(fake);
  const cookie = 'cpos_session=acc_staff';
  assert.equal((await call(fake, 'GET', `${base}/${withPerson.body.id}`, { cookie })).status, 200);
  assert.equal((await call(fake, 'GET', `${base}/${noPerson.id}`, { cookie })).status, 404);
  const list = await call(fake, 'GET', base, { cookie });
  assert.deepEqual(list.body.map((r) => r.id), [withPerson.body.id]);
  // 書き換えは所属の事業所だけ (読めても 404)
  assert.equal((await call(fake, 'PUT', `${base}/${withPerson.body.id}`, { cookie, body: { data: { t: 2 } } })).status, 404);
});

test('PUT で記録を移す先も同じ境界で確かめる (事業所なし・外の事業所へは 403)', async () => {
  const fake = fakeWithTokens();
  const own = await call(fake, 'POST', base, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_sakura', body: { facilityId: 'fac_sakura', data: { t: 1 } } });
  for (const facilityId of ['', null, 'fac_momiji']) {
    const r = await call(fake, 'PUT', `${base}/${own.body.id}`, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_sakura', body: { facilityId, data: { t: 2 } } });
    assert.equal(r.status, 403, String(facilityId));
  }
  const staffRec = await call(fake, 'POST', base, { cookie: 'cpos_session=acc_staff', body: { facilityId: 'fac_sakura', data: { t: 1 } } });
  assert.equal((await call(fake, 'PUT', `${base}/${staffRec.body.id}`, { cookie: 'cpos_session=acc_staff', body: { facilityId: 'fac_momiji', data: { t: 2 } } })).status, 403);
});

test('職員 (staff) の Cookie では削除できない (本物は admin・manager だけ)', async () => {
  const fake = fakeWithTokens();
  const rec = await call(fake, 'POST', base, { cookie: 'cpos_session=acc_staff', body: { facilityId: 'fac_sakura', data: { t: 1 } } });
  assert.equal(rec.status, 201);
  const r = await call(fake, 'DELETE', `${base}/${rec.body.id}`, { cookie: 'cpos_session=acc_staff' });
  assert.equal(r.status, 403);
  assert.equal((await call(fake, 'DELETE', `${base}/${rec.body.id}`, { cookie: 'cpos_session=acc_admin' })).status, 204);
});

// ---- KIT-15: manager と事業所のヘッダ ----
function fakeWithManager() {
  const seed = JSON.parse(readFileSync(DEFAULT_SEED_PATH, 'utf8'));
  seed.accounts.push({ id: 'acc_mgr', email: 'manager@example.test', name: 'TEST-管理職', role: 'manager', allowedFacilityIds: ['fac_sakura'] });
  return createFakeCpos({ seed, scopes: ['*'] });
}

test('manager (全社の管理職) は所属の外の事業所にも作り・変え・消せる (本物は読みも書きも組織全体)', async () => {
  const fake = fakeWithManager();
  const cookie = 'cpos_session=acc_mgr';
  const created = await call(fake, 'POST', base, { cookie, body: { facilityId: 'fac_momiji', data: { t: 1 } } });
  assert.equal(created.status, 201);
  const rec = await momijiRecord(fake);
  assert.equal((await call(fake, 'PUT', `${base}/${rec.id}`, { cookie, body: { data: { t: 2 } } })).status, 200);
  assert.equal((await call(fake, 'PUT', `${base}/${rec.id}`, { cookie, body: { facilityId: 'fac_momiji', data: { t: 3 } } })).status, 200);
  assert.equal((await call(fake, 'DELETE', `${base}/${rec.id}`, { cookie })).status, 204);
  // 知らない事業所は manager でも 404
  assert.equal((await call(fake, 'GET', base, { cookie, facilityId: 'fac_unknown' })).status, 404);
});

test('職員 (Cookie) が事業所のヘッダで他の事業所を指して読むと 200 (利用者の付いた記録だけ)。書くのは 403 のまま', async () => {
  const fake = fakeWithTokens();
  const withPerson = await call(fake, 'POST', base, { facilityId: 'fac_momiji', body: { facilityId: 'fac_momiji', insuredNumber: '0000000001', data: { t: 1 } } });
  await momijiRecord(fake);   // 利用者の無い記録 (見えない)
  const cookie = 'cpos_session=acc_staff';
  const list = await call(fake, 'GET', base, { cookie, facilityId: 'fac_momiji' });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((r) => r.id), [withPerson.body.id]);
  assert.equal((await call(fake, 'GET', `${base}/${withPerson.body.id}`, { cookie, facilityId: 'fac_momiji' })).status, 200);
  assert.equal((await call(fake, 'POST', base, { cookie, facilityId: 'fac_momiji', body: { data: { t: 2 } } })).status, 403);
  // 事業所を限ったトークンは、今までどおりヘッダで外の事業所を指すと 403
  assert.equal((await call(fake, 'GET', base, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_momiji' })).status, 403);
});

test('admin 以外の Cookie (manager・職員) は、知らない事業所に作る・移すと 404 (本物は存在しない事業所を 404)', async () => {
  const fake = fakeWithManager();
  for (const cookie of ['cpos_session=acc_mgr', 'cpos_session=acc_staff']) {
    assert.equal((await call(fake, 'POST', base, { cookie, body: { facilityId: 'fac_unknown', data: { t: 1 } } })).status, 404, cookie);
    const own = await call(fake, 'POST', base, { cookie, body: { facilityId: 'fac_sakura', data: { t: 1 } } });
    assert.equal(own.status, 201, cookie);
    assert.equal((await call(fake, 'PUT', `${base}/${own.body.id}`, { cookie, body: { facilityId: 'fac_unknown', data: { t: 2 } } })).status, 404, cookie);
    assert.equal(fake.state.appData.get(`${APP}/${RES}`).get(own.body.id).facilityId, 'fac_sakura', '移っていない');
  }
});

// ---- KIT-16: 1 件の口は要求の事業所を見ない・事業所の指定なしの 400 は無い・writeRoles ----
/** OAuth で本人の個人アクセストークンを取る (模擬サーバの同意画面を通す)。 */
async function personalToken(fake, accountId) {
  const redirectUri = 'http://127.0.0.1:3000/oauth/callback';
  const verifier = 'v'.repeat(43);
  const reg = await call(fake, 'POST', '/oauth/register', { body: { client_name: 't', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] } });
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, redirect_uri: redirectUri, state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', scope: `app-data:${APP}:*` });
  const page = await (await fake.fetch(`${fake.baseUrl}/oauth/authorize?${q}`)).text();
  const as = page.match(new RegExp(`href="([^"]*/oauth/authorize/as/${accountId}[^"]*)"`))[1].replace(/&amp;/g, '&');
  const code = new URL((await fake.fetch(`${fake.baseUrl}${as}`, { redirect: 'manual' })).headers.get('location')).searchParams.get('code');
  const r = await fake.fetch(`${fake.baseUrl}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: reg.body.client_id, code_verifier: verifier }).toString() });
  return (await r.json()).access_token;
}

test('1 件の GET・PUT・DELETE は要求の事業所 (ヘッダ・?facilityId=) を見ない。鍵の範囲と記録の事業所だけで決まる (本物は 200)', async () => {
  const fake = fakeWithTokens();
  const rec = await momijiRecord(fake);
  const org = await call(fake, 'POST', base, { body: { data: { text: 'org' } } });
  for (const r of [rec, org.body]) {
    const got = await call(fake, 'GET', `${base}/${r.id}`, { facilityId: 'fac_sakura' });
    assert.equal(got.status, 200, '別の事業所をヘッダで指しても返る');
    assert.equal(got.body.facilityId, r.facilityId, '記録の事業所が返る (今の事業所と照らすのはアプリ)');
    assert.equal((await call(fake, 'GET', `${base}/${r.id}?facilityId=fac_sakura`)).status, 200, '?facilityId= も見ない');
    assert.equal((await call(fake, 'GET', `${base}/${r.id}`, { cookie: 'cpos_session=acc_admin', facilityId: 'fac_sakura' })).status, 200, 'admin の Cookie も同じ');
  }
  // 事業所の無い記録は職員の Cookie でも読める (範囲を限ったトークンだけが 404)
  assert.equal((await call(fake, 'GET', `${base}/${org.body.id}`, { cookie: 'cpos_session=acc_staff', facilityId: 'fac_sakura' })).status, 200);
  assert.equal((await call(fake, 'GET', `${base}/${org.body.id}`, { token: 'cpos_app_sakura_rwd' })).status, 404);
  // 一覧は今までどおりヘッダで絞る
  assert.deepEqual((await call(fake, 'GET', base, { facilityId: 'fac_sakura' })).body, []);
  const put = await call(fake, 'PUT', `${base}/${rec.id}`, { facilityId: 'fac_sakura', body: { data: { text: 'x' } } });
  assert.equal(put.status, 200);
  assert.equal(put.body.facilityId, 'fac_momiji', 'ヘッダの事業所へは移らない');
  // 範囲を限ったトークンも、ヘッダが外の事業所でも、自分の事業所の記録なら読み・書き・消せる
  const own = await call(fake, 'POST', base, { body: { facilityId: 'fac_sakura', data: { text: 'own' } } });
  for (const [m, body, status] of [['GET', undefined, 200], ['PUT', { data: { text: 'y' } }, 200], ['DELETE', undefined, 204]]) {
    assert.equal((await call(fake, m, `${base}/${own.body.id}`, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_momiji', body })).status, status, m);
  }
  // 外の事業所の記録は、ヘッダをその事業所にしても 404 のまま
  assert.equal((await call(fake, 'GET', `${base}/${rec.id}`, { token: 'cpos_app_sakura_rwd', facilityId: 'fac_momiji' })).status, 404);
});

test('事業所を限ったトークンは、AppData ではヘッダが無くても使える (本物に 400 facility-id-required は無い)', async () => {
  const fake = fakeWithTokens();
  const token = 'cpos_app_sakura_rwd';
  await momijiRecord(fake);
  await call(fake, 'POST', base, { body: { data: { text: 'org' } } });
  const made = await call(fake, 'POST', base, { token, body: { facilityId: 'fac_sakura', data: { text: 'own' } } });
  assert.equal(made.status, 201, '本文の facilityId で作れる');
  const list = await call(fake, 'GET', base, { token });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((r) => r.id), [made.body.id], '許可された事業所の分だけ (外の事業所・事業所なしは出ない)');
  assert.equal((await call(fake, 'GET', `${base}/${made.body.id}`, { token })).status, 200);
  assert.equal((await call(fake, 'PUT', `${base}/${made.body.id}`, { token, body: { data: { text: 'z' } } })).status, 200);
  assert.equal((await call(fake, 'DELETE', `${base}/${made.body.id}`, { token })).status, 204);
  // 作る事業所がどこにも無ければ 403 (400 ではない)
  const none = await call(fake, 'POST', base, { token, body: { data: { text: 'x' } } });
  assert.equal(none.status, 403);
  assert.match(none.body.error, /事業所が決まっていないため、この記録は作れません/);
  // 作るときは、ヘッダではなく作る記録の事業所で決まる
  assert.equal((await call(fake, 'POST', base, { token, facilityId: 'fac_momiji', body: { facilityId: 'fac_sakura', data: { text: 'b' } } })).status, 201);
  assert.equal((await call(fake, 'POST', base, { token, facilityId: 'fac_momiji', body: { data: { text: 'b' } } })).status, 403);
  // 一覧で外の事業所を指すのは 403 のまま
  assert.equal((await call(fake, 'GET', base, { token, facilityId: 'fac_momiji' })).status, 403);
});

test('所属の事業所の無い本人のトークンは AppData に通さない (本物は 403 facility-membership-required。組織全体とは読まない)', async () => {
  const fake = fakeWithTokens();
  const rec = await momijiRecord(fake);
  const token = await personalToken(fake, 'acc_none');
  for (const [m, path, body] of [['GET', base], ['GET', `${base}/${rec.id}`], ['POST', base, { facilityId: 'fac_momiji', data: { t: 1 } }], ['PUT', `${base}/${rec.id}`, { data: { t: 1 } }], ['DELETE', `${base}/${rec.id}`]]) {
    const r = await call(fake, m, path, { token, body });
    assert.equal(r.status, 403, `${m} ${path}`);
    assert.equal(r.body.reasonCode, 'facility-membership-required');
  }
});

function withManifest(resources, run) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kit-write-roles-'));
    try {
      const manifest = join(dir, 'cpos.manifest.json');
      writeFileSync(manifest, JSON.stringify({ appId: APP, name: 't', url: 'https://demo.example', apiTokenScopes: ['*'], resources }));
      const seed = JSON.parse(readFileSync(DEFAULT_SEED_PATH, 'utf8'));
      seed.accounts.push({ id: 'acc_mgr', email: 'manager@example.test', name: 'TEST-管理職', role: 'manager', allowedFacilityIds: ['fac_sakura'] });
      await run(createFakeCpos({ seed, manifest, scopes: ['*'] }));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}
const RESTRICTED = 'この記録は、管理者がアプリの画面から保存するものです。ここからは作成・変更・削除できません。内容を変える必要があるときは、事業所の管理者に頼んでください。';

test('writeRoles の宣言のある resource への POST・PUT・DELETE は、宣言に入る人だけ (本物と同じ 403 app_data_write_restricted)', withManifest([
  { name: 'both', writeRoles: ['app-token', 'admin'] }, { name: 'server-only', writeRoles: ['app-token'] }, { name: 'admin-only', writeRoles: ['admin'] }, { name: 'notes' }
], async (fake) => {
  const appToken = { token: 'cpos_app_x' };
  const admin = { cookie: 'cpos_session=acc_admin' };
  const adminPat = { token: await personalToken(fake, 'acc_admin') };
  const refusedAlways = [{ cookie: 'cpos_session=acc_mgr' }, { cookie: 'cpos_session=acc_staff' }, { token: await personalToken(fake, 'acc_staff') }, { token: 'cpos_pat_unknown_person' }];
  const cases = [['both', [appToken, admin, adminPat], []], ['server-only', [appToken], [admin, adminPat]], ['admin-only', [admin, adminPat], [appToken]]];
  for (const [resource, may, mayNot] of cases) {
    const path = `/api/app-data/${APP}/${resource}`;
    for (const who of may) {
      const made = await call(fake, 'POST', path, { ...who, body: { facilityId: 'fac_sakura', data: { t: 1 } } });
      assert.equal(made.status, 201, `${resource} ${JSON.stringify(who)}`);
      assert.equal((await call(fake, 'PUT', `${path}/${made.body.id}`, { ...who, body: { data: { t: 2 } } })).status, 200);
      assert.equal((await call(fake, 'DELETE', `${path}/${made.body.id}`, who)).status, 204);
    }
    const kept = (await call(fake, 'POST', path, { ...may[0], body: { facilityId: 'fac_sakura', data: { t: 1 } } })).body;
    for (const who of [...mayNot, ...refusedAlways]) {
      for (const [m, p, body] of [['POST', path, { facilityId: 'fac_sakura', data: { t: 9 } }], ['PUT', `${path}/${kept.id}`, { data: { t: 9 } }], ['DELETE', `${path}/${kept.id}`]]) {
        const r = await call(fake, m, p, { ...who, body });
        assert.equal(r.status, 403, `${resource} ${m} ${JSON.stringify(who)}`);
        assert.equal(r.body.code, 'app_data_write_restricted');
        assert.equal(r.body.error, RESTRICTED);
        // App Token での書き方は、宣言に app-token が入っているときだけ勧める (admin だけなら App Token でも 403)
        assert.equal(r.body.hint.includes('App Token で書きます'), resource !== 'admin-only');
        assert.equal(r.body.hint.includes('App Token でも書けません'), resource === 'admin-only');
      }
      assert.equal((await call(fake, 'GET', `${path}/${kept.id}`, who)).status, 200, '読むのは今までどおり');
    }
    assert.deepEqual([...fake.state.appData.get(`${APP}/${resource}`).values()].map((r) => r.data), [{ t: 1 }], '何も書かれていない');
    // 記録の有無も本文の形も見る前に断る (有無を漏らさない)
    const staff = refusedAlways[1];
    assert.equal((await call(fake, 'DELETE', `${path}/no-such-id`, staff)).body.code, 'app_data_write_restricted');
    assert.equal((await call(fake, 'PUT', `${path}/${kept.id}`, { ...staff, body: { expectedUpdatedAt: 'きのう' } })).body.code, 'app_data_write_restricted');
    assert.equal((await call(fake, 'POST', path, { ...staff, body: {} })).body.code, 'app_data_write_restricted');
  }
  // 宣言の無い resource と、別の appId の同じ名前の resource は今までどおり職員も書ける
  for (const path of [`/api/app-data/${APP}/notes`, '/api/app-data/other-app/both']) {
    assert.equal((await call(fake, 'POST', path, { ...refusedAlways[1], body: { facilityId: 'fac_sakura', data: { t: 1 } } })).status, 201, path);
  }
}));

test('writeRoles: 同じ名前の宣言が複数あれば全部に入る人だけ、読めない宣言は職員が書けない方に倒す (本物と同じ)', withManifest([
  { name: 'twice', writeRoles: ['app-token', 'admin'] }, { name: 'twice', writeRoles: ['admin'] }, { name: 'broken', writeRoles: 'admin' }, { name: 'empty', writeRoles: [] }
], async (fake) => {
  const post = (resource, who) => call(fake, 'POST', `/api/app-data/${APP}/${resource}`, { ...who, body: { facilityId: 'fac_sakura', data: { t: 1 } } });
  assert.equal((await post('twice', { token: 'cpos_app_x' })).status, 403);
  assert.equal((await post('twice', { cookie: 'cpos_session=acc_admin' })).status, 201);
  for (const resource of ['broken', 'empty']) {
    assert.equal((await post(resource, { cookie: 'cpos_session=acc_staff' })).status, 403, resource);
    assert.equal((await post(resource, { token: 'cpos_app_x' })).status, 201, resource);
    assert.equal((await post(resource, { cookie: 'cpos_session=acc_admin' })).status, 201, resource);
  }
}));
