import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const declarations = readFileSync(new URL('../client.d.ts', import.meta.url), 'utf8');
const { operations } = JSON.parse(readFileSync(new URL('../../spec/cpos-live-evidence.json', import.meta.url), 'utf8'));
const userKeys = operations.get_api_platform_master_users.keys;
const historyKeys = operations.get_api_platform_master_users_insuredNumber.itemKeys.careLevelHistory;

function fieldsOf(source, name) {
  const uncommented = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const body = uncommented.match(new RegExp('^export interface ' + name + ' \\{([\\s\\S]*?)^\\}', 'm'));
  assert.ok(body, name + ' の宣言がありません');
  return new Map([...body[1].matchAll(/^\s*(\w+)(\?)?:/gm)].map(([, field, optional]) => [field, Boolean(optional)]));
}

function absentFromEvidence(fields, keys) {
  return [...fields.keys()].filter(field => !keys.includes(field));
}

test('MasterUser の既存項目と任意の追加項目を参照できる', () => {
  const fields = fieldsOf(declarations, 'MasterUser');
  const existing = ['masterUserId', 'insuredNumber', 'name', 'furigana', 'birthDate', 'careLevel', 'isActive', 'status', 'facilityIds'];
  const added = ['gender', 'postalCode', 'address', 'phone', 'insurerNumber', 'certificationStartDate', 'certificationEndDate',
    'careLevelHistory', 'primaryDoctorName', 'primaryDoctorPhone', 'primaryDoctorOrg', 'careManagerName', 'careManagerOrg',
    'extras', 'organizationId', 'createdAt', 'updatedAt'];
  for (const field of existing) assert.ok(fields.has(field), field);
  for (const field of added) assert.equal(fields.get(field), true, field);
});

test('MasterUser は検証済みの項目名を使う', () => {
  // facilityIds は以前から公開している互換項目で、一覧応答の記録には含まれない。
  assert.deepEqual(absentFromEvidence(fieldsOf(declarations, 'MasterUser'), userKeys), ['facilityIds']);
});

test('CareLevelPeriod は検証済みの履歴項目と一致する', () => {
  const fields = fieldsOf(declarations, 'CareLevelPeriod');
  assert.deepEqual([...fields.keys()].sort(), [...historyKeys].sort());
  assert.deepEqual([...fields].filter(([, optional]) => !optional).map(([field]) => field).sort(), ['careLevel', 'validFrom']);
});

test('記録にない項目を検出する', () => {
  const sample = 'export interface MasterUser {\n  name: string;\n  TEST_notInEvidence?: string;\n}';
  assert.deepEqual(absentFromEvidence(fieldsOf(sample, 'MasterUser'), userKeys), ['TEST_notInEvidence']);
});
