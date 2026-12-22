// 화면과 저장소에 의존하지 않는 순수 함수 모음.

const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_AFTER_MS = 7 * DAY_MS;
const WEEKDAYS = '일월화수목금토';

export const BACKUP_APP = 'work-report';
export const BACKUP_VERSION = 1;

const pad2 = (n) => String(n).padStart(2, '0');

/** 폰의 현지 날짜를 'YYYY-MM-DD'로 돌려준다. */
export function todayLocal(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function isValidDate(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/** '2026-12-22' -> '12-22 (화)' */
export function formatDay(date) {
  const [year, month, day] = date.split('-').map(Number);
  const weekday = WEEKDAYS[new Date(year, month - 1, day).getDay()];
  return `${pad2(month)}-${pad2(day)} (${weekday})`;
}

/** '2026-12' -> '2026년 12월' */
export function monthLabel(ym) {
  const [year, month] = ym.split('-').map(Number);
  return `${year}년 ${month}월`;
}

/**
 * 검색어를 공백으로 나눈 단어 목록. 빈 단어와 (대소문자만 다른) 중복은 뺀다.
 * 단어는 입력한 그대로 둔다. 소문자로 바꾸면 'İ'처럼 글자 수가 달라지는 문자를 찾지 못한다.
 * 대소문자 무시는 정규식의 i 플래그가 맡는다.
 */
export function parseQuery(query) {
  const seen = new Set();
  const words = [];
  for (const word of String(query ?? '').split(/\s+/)) {
    const key = word.toLowerCase();
    if (!word || seen.has(key)) continue;
    seen.add(key);
    words.push(word);
  }
  return words;
}

/** 날짜 내림차순, 같은 날짜면 나중에 쓴 것이 먼저. 원본은 바꾸지 않는다. */
export function sortMemos(memos) {
  return [...memos].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return b.createdAt - a.createdAt;
  });
}

// 단어를 글자 그대로 찾는 정규식. 소문자로 바꾼 사본에서 찾으면 글자 위치가
// 원문과 어긋날 수 있어서 원문에 직접 적용한다.
function termPattern(term, flags) {
  return new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
}

export function searchMemos(memos, query, employeeId = null) {
  const terms = parseQuery(query);
  if (terms.length === 0) return [];
  const patterns = terms.map((term) => termPattern(term, 'iu'));
  const found = memos.filter(
    (memo) =>
      (employeeId === null || memo.employeeId === employeeId) &&
      patterns.every((pattern) => pattern.test(memo.text)),
  );
  return sortMemos(found);
}

/**
 * 원문에서 단어들이 일치하는 구간 [시작, 끝)을 모두 찾아, 겹치거나 맞닿은 것을 합쳐 돌려준다.
 */
export function findRanges(text, terms) {
  const ranges = [];
  for (const term of terms) {
    if (!term) continue;
    const pattern = termPattern(term, 'giu');
    let match;
    while ((match = pattern.exec(text)) !== null) {
      ranges.push([match.index, match.index + match[0].length]);
      // 겹치는 일치도 찾으려고 한 글자만 전진한다. u 정규식은 서로게이트 쌍 중간의
      // lastIndex를 쌍 앞으로 되돌리므로, 코드 단위가 아니라 코드 포인트만큼 전진해야 끝난다.
      pattern.lastIndex = match.index + (text.codePointAt(match.index) > 0xffff ? 2 : 1);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

/** 원문을 일치/불일치 조각으로 나눈다. 조각을 이으면 원문과 같다. */
export function highlightSegments(text, terms) {
  const segments = [];
  let cursor = 0;
  for (const [start, end] of findRanges(text, terms)) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), hit: false });
    segments.push({ text: text.slice(start, end), hit: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), hit: false });
  return segments;
}

const isLowSurrogate = (code) => code >= 0xdc00 && code <= 0xdfff;
const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff;

const MAX_SNIPPET_TERM = 200;

// 가장 앞에 있는 일치 하나만 찾는다. 메모 전체의 일치를 모으지 않는다.
function firstMatch(text, terms) {
  let best = null;
  for (const term of terms) {
    if (!term) continue;
    const match = termPattern(term, 'iu').exec(text);
    if (match && (best === null || match.index < best[0])) {
      best = [match.index, match.index + match[0].length];
    }
  }
  return best;
}

/** 첫 일치 주변만 잘라 한 줄로 만든 조각. 잘린 쪽에는 '…'를 붙인다. 길이는 before + after 안팎으로 제한된다. */
export function makeSnippet(text, terms, before = 20, after = 60) {
  const first = firstMatch(text, terms);
  const anchor = first ? first[0] : 0;
  const matchLength = first ? Math.min(first[1] - first[0], MAX_SNIPPET_TERM) : 0;
  let start = Math.max(0, anchor - before);
  let end = Math.min(text.length, anchor + Math.max(after, matchLength));
  // 이모지(서로게이트 쌍)를 반으로 자르지 않는다.
  if (start > 0 && isLowSurrogate(text.charCodeAt(start))) start -= 1;
  if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end += 1;

  // 공백 문자는 모두 코드 단위 하나라서 1:1로 바꾸면 길이가 유지된다.
  const line = text.slice(start, end).replace(/\s/g, ' ');
  const segments = highlightSegments(line, terms);
  if (start > 0) segments.unshift({ text: '…', hit: false });
  if (end < text.length) segments.push({ text: '…', hit: false });
  return segments;
}

/** 최신 달부터 [{ ym: '2026-12', memos: [...] }] 형태로 묶는다. */
export function groupByMonth(memos) {
  const groups = [];
  for (const memo of sortMemos(memos)) {
    const ym = memo.date.slice(0, 7);
    const last = groups[groups.length - 1];
    if (last && last.ym === ym) {
      last.memos.push(memo);
    } else {
      groups.push({ ym, memos: [memo] });
    }
  }
  return groups;
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.length > 0;
// 시각은 Date가 표현할 수 있는 범위의 정수(ms)만 받는다. 충돌 검사는 updatedAt + 1이 다른 값이라는 데
// 기대므로, 1을 더해도 그대로인 큰 수(2^53 이상)나 소수는 백업에서부터 거부한다.
const MAX_TIME = 8.64e15;
const isTime = (value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_TIME;

/** 백업 파일 내용을 검사한다. 통과하면 아는 필드만 담은 사본을 돌려준다. */
export function validateBackup(value) {
  const fail = (error) => ({ ok: false, error });
  if (!isObject(value) || value.app !== BACKUP_APP) {
    return fail('이 앱의 백업 파일이 아닙니다.');
  }
  if (value.version !== BACKUP_VERSION) {
    return fail('지원하지 않는 백업 파일 버전입니다.');
  }
  if (!isTime(value.exportedAt)) {
    return fail('백업 파일에 내보낸 시각이 없습니다.');
  }
  if (!Array.isArray(value.employees) || !Array.isArray(value.memos)) {
    return fail('백업 파일에 직원 또는 메모 목록이 없습니다.');
  }

  const employees = [];
  for (const [index, item] of value.employees.entries()) {
    if (!isObject(item) || !isText(item.id) || !isText(item.name) || !isTime(item.createdAt) || !isTime(item.updatedAt)) {
      return fail(`백업 파일의 ${index + 1}번째 직원 정보가 올바르지 않습니다.`);
    }
    employees.push({ id: item.id, name: item.name, createdAt: item.createdAt, updatedAt: item.updatedAt });
  }

  const memos = [];
  for (const [index, item] of value.memos.entries()) {
    if (
      !isObject(item) ||
      !isText(item.id) ||
      !isText(item.employeeId) ||
      !isValidDate(item.date) ||
      typeof item.text !== 'string' ||
      !isTime(item.createdAt) ||
      !isTime(item.updatedAt)
    ) {
      return fail(`백업 파일의 ${index + 1}번째 메모가 올바르지 않습니다.`);
    }
    memos.push({
      id: item.id,
      employeeId: item.employeeId,
      date: item.date,
      text: item.text,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    });
  }

  return {
    ok: true,
    data: {
      app: BACKUP_APP,
      version: BACKUP_VERSION,
      exportedAt: value.exportedAt,
      employees,
      memos,
    },
  };
}

/**
 * 현재 데이터에 백업을 합친다. 현재 데이터는 지우지 않는다.
 * 같은 id는 updatedAt이 더 큰 쪽을 남긴다. putEmployees/putMemos는 저장소에 써야 할 변경분이다.
 */
export function mergeBackup(current, incoming) {
  let added = 0;
  let updated = 0;
  let skipped = 0;

  const mergeInto = (map, puts, item) => {
    const existing = map.get(item.id);
    if (!existing) {
      added += 1;
    } else if (item.updatedAt > existing.updatedAt) {
      updated += 1;
    } else {
      return;
    }
    map.set(item.id, item);
    puts.set(item.id, item);
  };

  const employees = new Map(current.employees.map((e) => [e.id, e]));
  const putEmployees = new Map();
  for (const item of incoming.employees) mergeInto(employees, putEmployees, item);

  const memos = new Map(current.memos.map((m) => [m.id, m]));
  const putMemos = new Map();
  for (const item of incoming.memos) {
    if (!employees.has(item.employeeId)) {
      skipped += 1;
      continue;
    }
    mergeInto(memos, putMemos, item);
  }

  return {
    employees: [...employees.values()],
    memos: [...memos.values()],
    putEmployees: [...putEmployees.values()],
    putMemos: [...putMemos.values()],
    added,
    updated,
    skipped,
  };
}

/** rev는 데이터가 바뀔 때마다 오르는 변경 번호, backupRev는 보관을 확인한 백업에 담긴 번호. */
export function hasUnbackedChanges({ rev, backupRev }) {
  return rev > 0 && (backupRev == null || rev > backupRev);
}

export function needsBackupReminder({ rev, backupRev, backupAt, firstDataAt, now }) {
  if (!hasUnbackedChanges({ rev, backupRev })) return false;
  const since = backupRev == null ? firstDataAt : backupAt;
  if (since == null) return false;
  return now - since > REMINDER_AFTER_MS;
}

/** 가장 오래된 데이터의 생성 시각. 데이터가 없으면 null. */
export function oldestCreatedAt(employees, memos) {
  let oldest = null;
  for (const item of [...employees, ...memos]) {
    if (oldest === null || item.createdAt < oldest) oldest = item.createdAt;
  }
  return oldest;
}
