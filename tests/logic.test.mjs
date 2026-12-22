import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  todayLocal,
  isValidDate,
  formatDay,
  monthLabel,
  parseQuery,
  sortMemos,
  searchMemos,
  findRanges,
  highlightSegments,
  makeSnippet,
  groupByMonth,
  validateBackup,
  mergeBackup,
  hasUnbackedChanges,
  needsBackupReminder,
  oldestCreatedAt,
} from '../js/logic.js';

const DAY = 24 * 60 * 60 * 1000;

function memo(id, employeeId, date, text, createdAt = 1, updatedAt = createdAt) {
  return { id, employeeId, date, text, createdAt, updatedAt };
}

function employee(id, name, createdAt = 1, updatedAt = createdAt) {
  return { id, name, createdAt, updatedAt };
}

const joined = (segments) => segments.map((s) => s.text).join('');

test('todayLocal은 현지 날짜를 쓴다', () => {
  assert.equal(todayLocal(new Date(2026, 11, 22, 23, 30)), '2026-12-22');
  assert.equal(todayLocal(new Date(2026, 11, 23, 0, 30)), '2026-12-23');
  assert.equal(todayLocal(new Date(2027, 0, 5, 9, 0)), '2027-01-05');
});

test('isValidDate는 형식과 달력을 함께 검사한다', () => {
  assert.equal(isValidDate('2026-12-22'), true);
  assert.equal(isValidDate('2028-02-29'), true);
  assert.equal(isValidDate('2026-02-30'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('20261222'), false);
  assert.equal(isValidDate(''), false);
  assert.equal(isValidDate(null), false);
});

test('날짜 표시', () => {
  assert.equal(formatDay('2026-12-22'), '12-22 (화)');
  assert.equal(monthLabel('2026-12'), '2026년 12월');
  assert.equal(monthLabel('2027-01'), '2027년 1월');
});

test('parseQuery는 공백으로 나누고 중복과 빈 단어를 없앤다', () => {
  assert.deepEqual(parseQuery('  견적  발송 견적 '), ['견적', '발송']);
  assert.deepEqual(parseQuery('   '), []);
  assert.deepEqual(parseQuery(''), []);
  assert.deepEqual(parseQuery(undefined), []);
  assert.deepEqual(parseQuery('API Api'), ['API']);
  assert.deepEqual(parseQuery('İstanbul'), ['İstanbul']);
});

test('sortMemos는 날짜 내림차순, 같은 날은 나중에 쓴 것이 먼저', () => {
  const memos = [
    memo('a', 'e1', '2026-12-01', 'a', 10),
    memo('b', 'e1', '2026-12-22', 'b', 5),
    memo('c', 'e1', '2026-12-22', 'c', 9),
  ];
  assert.deepEqual(sortMemos(memos).map((m) => m.id), ['c', 'b', 'a']);
  assert.deepEqual(memos.map((m) => m.id), ['a', 'b', 'c']);
});

test('searchMemos는 모든 단어가 들어간 메모만 찾는다', () => {
  const memos = [
    memo('a', 'e1', '2026-12-01', '견적서 작성 후 발송 완료'),
    memo('b', 'e1', '2026-12-05', '견적서 작성 중'),
    memo('c', 'e2', '2026-12-10', '거래처 견적 발송'),
    memo('d', 'e2', '2026-12-11', 'api 수정'),
  ];
  assert.deepEqual(searchMemos(memos, '견적 발송').map((m) => m.id), ['c', 'a']);
  assert.deepEqual(searchMemos(memos, '견적').map((m) => m.id), ['c', 'b', 'a']);
  assert.deepEqual(searchMemos(memos, '견적', 'e1').map((m) => m.id), ['b', 'a']);
  assert.deepEqual(searchMemos(memos, 'API').map((m) => m.id), ['d']);
  assert.deepEqual(searchMemos(memos, ''), []);
  assert.deepEqual(searchMemos(memos, '   '), []);
  assert.deepEqual(searchMemos(memos, '없는말'), []);
});

test('searchMemos는 정규식 특수문자를 글자 그대로 찾는다', () => {
  const memos = [
    memo('a', 'e1', '2026-12-01', '(주)한빛 미팅'),
    memo('b', 'e1', '2026-12-02', '[긴급] 서버 점검'),
    memo('c', 'e1', '2026-12-03', '파일 a.b 전달'),
    memo('d', 'e1', '2026-12-04', '행사 1+1? 확인'),
    memo('e', 'e1', '2026-12-05', '파일 axb 전달'),
  ];
  assert.deepEqual(searchMemos(memos, '(주)').map((m) => m.id), ['a']);
  assert.deepEqual(searchMemos(memos, '[긴급]').map((m) => m.id), ['b']);
  assert.deepEqual(searchMemos(memos, 'a.b').map((m) => m.id), ['c']);
  assert.deepEqual(searchMemos(memos, '1+1?').map((m) => m.id), ['d']);
  assert.deepEqual(searchMemos(memos, '\\').map((m) => m.id), []);
});

test('소문자로 바꾸면 길이가 달라지는 글자도 찾는다', () => {
  const memos = [memo('a', 'e1', '2026-12-01', 'İstanbul 출장 보고')];
  assert.deepEqual(searchMemos(memos, 'İstanbul').map((m) => m.id), ['a']);
  assert.deepEqual(highlightSegments('İstanbul 출장', parseQuery('İstanbul'))[0], { text: 'İstanbul', hit: true });
});

test('findRanges는 겹치는 일치를 합친다', () => {
  assert.deepEqual(findRanges('abcd', ['abc', 'bcd']), [[0, 4]]);
  assert.deepEqual(findRanges('aaa', ['aa']), [[0, 3]]);
  assert.deepEqual(findRanges('가나 가나', ['가나']), [[0, 2], [3, 5]]);
  assert.deepEqual(findRanges('가나다', []), []);
  assert.deepEqual(findRanges('가나다', ['라']), []);
});

test('findRanges는 이모지에서도 끝난다', () => {
  assert.deepEqual(findRanges('😀😀😀', ['😀😀']), [[0, 6]]);
  assert.deepEqual(findRanges('보고😀끝', ['😀']), [[2, 4]]);
});

test('highlightSegments는 원문을 순서대로 조각낸다', () => {
  assert.deepEqual(highlightSegments('견적서 발송', ['견적']), [
    { text: '견적', hit: true },
    { text: '서 발송', hit: false },
  ]);
  assert.deepEqual(highlightSegments('abcd', ['abc', 'bcd']), [{ text: 'abcd', hit: true }]);
  assert.deepEqual(highlightSegments('aaa', ['aa']), [{ text: 'aaa', hit: true }]);
  assert.deepEqual(highlightSegments('API 수정', ['api']), [
    { text: 'API', hit: true },
    { text: ' 수정', hit: false },
  ]);
  assert.deepEqual(highlightSegments('그대로', []), [{ text: '그대로', hit: false }]);
  assert.deepEqual(highlightSegments('', ['a']), []);
  const text = '오전 견적 발송, 오후 견적 수정 (주)한빛';
  assert.equal(joined(highlightSegments(text, ['견적', '(주)'])), text);
});

test('makeSnippet은 첫 일치 주변만 잘라낸다', () => {
  const text = `${'가'.repeat(100)}\n견적서 발송\n${'나'.repeat(200)}`;
  const segments = makeSnippet(text, ['견적']);
  const out = joined(segments);
  assert.ok(out.startsWith('…'));
  assert.ok(out.endsWith('…'));
  assert.ok(!out.includes('\n'));
  assert.ok(out.length < 100);
  assert.deepEqual(segments.filter((s) => s.hit).map((s) => s.text), ['견적']);

  const repeated = joined(makeSnippet('a'.repeat(10000), ['a']));
  assert.ok(repeated.length <= 82, `길이 ${repeated.length}`);
  const longTerm = joined(makeSnippet(`앞${'가'.repeat(5000)}뒤`, ['가'.repeat(5000)]));
  assert.ok(longTerm.length <= 222, `길이 ${longTerm.length}`);

  const short = makeSnippet('견적서 발송', ['발송']);
  assert.equal(joined(short), '견적서 발송');
  assert.deepEqual(short.filter((s) => s.hit).map((s) => s.text), ['발송']);
});

test('groupByMonth는 최신 달부터 묶는다', () => {
  const memos = [
    memo('a', 'e1', '2026-10-30', 'a'),
    memo('b', 'e1', '2026-12-22', 'b'),
    memo('c', 'e1', '2026-11-03', 'c'),
    memo('d', 'e1', '2026-12-01', 'd'),
  ];
  const groups = groupByMonth(memos);
  assert.deepEqual(groups.map((g) => g.ym), ['2026-12', '2026-11', '2026-10']);
  assert.deepEqual(groups[0].memos.map((m) => m.id), ['b', 'd']);
  assert.deepEqual(groupByMonth([]), []);
});

test('validateBackup은 정상 파일을 통과시킨다', () => {
  const backup = {
    app: 'work-report',
    version: 1,
    exportedAt: 123,
    employees: [employee('e1', '김철수', 1, 2)],
    memos: [memo('m1', 'e1', '2026-12-22', '보고', 3, 4)],
  };
  const result = validateBackup(backup);
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.employees, backup.employees);
  assert.deepEqual(result.data.memos, backup.memos);
});

test('validateBackup은 형식이 다른 파일을 거부한다', () => {
  const good = () => ({
    app: 'work-report',
    version: 1,
    exportedAt: 123,
    employees: [employee('e1', '김철수')],
    memos: [memo('m1', 'e1', '2026-12-22', '보고')],
  });
  const bad = [
    null,
    [],
    'text',
    { ...good(), app: 'other' },
    { ...good(), version: 2 },
    { ...good(), exportedAt: undefined },
    { ...good(), exportedAt: '2026-12-22' },
    { ...good(), employees: undefined },
    { ...good(), memos: {} },
    { ...good(), employees: [{ id: '', name: '김', createdAt: 1, updatedAt: 1 }] },
    { ...good(), employees: [{ id: 'e1', name: '', createdAt: 1, updatedAt: 1 }] },
    { ...good(), employees: [{ id: 'e1', name: '김', createdAt: 'x', updatedAt: 1 }] },
    { ...good(), memos: [memo('m1', 'e1', '2026/12/22', '보고')] },
    { ...good(), memos: [{ ...memo('m1', 'e1', '2026-12-22', '보고'), text: 5 }] },
    { ...good(), memos: [{ ...memo('m1', 'e1', '2026-12-22', '보고'), employeeId: null }] },
    { ...good(), memos: [null] },
    { ...good(), memos: [memo('m1', 'e1', '2026-12-22', '보고', 1, 9007199254740992)] },
    { ...good(), memos: [memo('m1', 'e1', '2026-12-22', '보고', 1, 1.5)] },
    { ...good(), memos: [memo('m1', 'e1', '2026-12-22', '보고', -1, 1)] },
    { ...good(), employees: [employee('e1', '김철수', 1, Infinity)] },
  ];
  for (const item of bad) {
    const result = validateBackup(item);
    assert.equal(result.ok, false, JSON.stringify(item));
    assert.equal(typeof result.error, 'string');
    assert.ok(result.error.length > 0);
  }
});

test('mergeBackup은 추가하고, 더 최근 것만 덮어쓰고, 아무것도 지우지 않는다', () => {
  const current = {
    employees: [employee('e1', '김철수', 1, 10), employee('e2', '이영희', 1, 10)],
    memos: [
      memo('m1', 'e1', '2026-12-01', '현재가 최신', 1, 30),
      memo('m2', 'e1', '2026-12-02', '현재가 오래됨', 1, 5),
      memo('m3', 'e2', '2026-12-03', '백업에 없음', 1, 5),
    ],
  };
  const incoming = {
    employees: [employee('e1', '김철수(개명)', 1, 20), employee('e3', '박민수', 2, 2)],
    memos: [
      memo('m1', 'e1', '2026-12-01', '백업이 오래됨', 1, 20),
      memo('m2', 'e1', '2026-12-02', '백업이 최신', 1, 9),
      memo('m4', 'e3', '2026-12-04', '새 메모', 4, 4),
      memo('m5', 'ghost', '2026-12-05', '직원 없음', 5, 5),
    ],
  };
  const result = mergeBackup(current, incoming);

  assert.equal(result.added, 2);
  assert.equal(result.updated, 2);
  assert.equal(result.skipped, 1);

  const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
  const employees = byId(result.employees);
  const memos = byId(result.memos);
  assert.equal(employees.e1.name, '김철수(개명)');
  assert.equal(employees.e2.name, '이영희');
  assert.equal(employees.e3.name, '박민수');
  assert.equal(memos.m1.text, '현재가 최신');
  assert.equal(memos.m2.text, '백업이 최신');
  assert.equal(memos.m3.text, '백업에 없음');
  assert.equal(memos.m4.text, '새 메모');
  assert.equal(memos.m5, undefined);
  assert.ok(result.employees.length >= current.employees.length);
  assert.ok(result.memos.length >= current.memos.length);

  assert.deepEqual(result.putEmployees.map((e) => e.id).sort(), ['e1', 'e3']);
  assert.deepEqual(result.putMemos.map((m) => m.id).sort(), ['m2', 'm4']);
});

test('mergeBackup에 바뀐 것이 없으면 쓸 것도 없다', () => {
  const data = {
    employees: [employee('e1', '김철수')],
    memos: [memo('m1', 'e1', '2026-12-01', '보고')],
  };
  const result = mergeBackup(data, structuredClone(data));
  assert.equal(result.added + result.updated + result.skipped, 0);
  assert.deepEqual(result.putEmployees, []);
  assert.deepEqual(result.putMemos, []);
});

test('hasUnbackedChanges는 변경 번호를 비교한다', () => {
  assert.equal(hasUnbackedChanges({ rev: 0, backupRev: null }), false);
  assert.equal(hasUnbackedChanges({ rev: 3, backupRev: null }), true);
  assert.equal(hasUnbackedChanges({ rev: 5, backupRev: 3 }), true);
  assert.equal(hasUnbackedChanges({ rev: 3, backupRev: 3 }), false);
});

test('needsBackupReminder', () => {
  const now = 100 * DAY;
  const base = { rev: 5, backupRev: 3, backupAt: null, firstDataAt: null, now };
  assert.equal(needsBackupReminder({ ...base, rev: 0, backupRev: null }), false);
  assert.equal(needsBackupReminder({ ...base, backupAt: now - 10 * DAY }), true);
  assert.equal(needsBackupReminder({ ...base, backupAt: now - 3 * DAY }), false);
  assert.equal(needsBackupReminder({ ...base, rev: 3, backupAt: now - 10 * DAY }), false);
  assert.equal(needsBackupReminder({ ...base, backupRev: null, firstDataAt: now - 8 * DAY }), true);
  assert.equal(needsBackupReminder({ ...base, backupRev: null, firstDataAt: now - 6 * DAY }), false);
  assert.equal(needsBackupReminder({ ...base, backupRev: null }), false);
});

test('oldestCreatedAt', () => {
  assert.equal(oldestCreatedAt([], []), null);
  assert.equal(
    oldestCreatedAt([employee('e1', '김', 50)], [memo('m1', 'e1', '2026-12-01', 'a', 70)]),
    50,
  );
});
