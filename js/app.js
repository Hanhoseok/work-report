import {
  BACKUP_APP,
  BACKUP_VERSION,
  todayLocal,
  isValidDate,
  formatDay,
  monthLabel,
  parseQuery,
  searchMemos,
  highlightSegments,
  makeSnippet,
  groupByMonth,
  validateBackup,
  mergeBackup,
  hasUnbackedChanges,
  needsBackupReminder,
  oldestCreatedAt,
} from './logic.js';
import { openStore } from './store.js';

const SIDEBAR_KEY = 'wr.sidebarHidden';
const SELECTED_KEY = 'wr.selectedEmployee';
const RESULT_PAGE = 100;
// 엉뚱한 큰 파일(동영상 등)을 통째로 읽지 않기 위한 상한. 글자만 담는 백업이 닿을 수 없는 크기로 둔다.
const MAX_IMPORT_BYTES = 512 * 1024 * 1024;
const WRITE_ERROR = '저장하지 못했습니다. 폰의 저장 공간을 확인한 뒤 다시 시도하세요.';

const $ = (id) => document.getElementById(id);

const state = {
  employees: [],
  memos: [],
  rev: 0,
  backup: null,
  selectedId: null,
  sidebarHidden: false,
  monthOpen: new Map(),
  search: { query: '', employeeId: '', shown: RESULT_PAGE },
  focus: null, // { memoId, terms }: 검색 결과에서 연 메모
  scrollToMemoId: null,
};

let store = null;

// 저장·삭제·가져오기는 한 번에 하나만 실행한다. 저장을 두 번 눌러도 한 번만 저장된다.
let busy = false;
async function exclusive(task) {
  if (busy) return;
  busy = true;
  try {
    await task();
  } finally {
    busy = false;
  }
}

// 다른 화면(탭)에서 바뀐 내용과 어긋났을 때, 열려 있는 입력 화면을 닫은 뒤 저장소를 다시 읽는다.
let stale = false;
async function refreshFromStore() {
  if (!store || anyDialogOpen()) return;
  try {
    const snapshot = await store.loadAll();
    if (anyDialogOpen()) return;
    stale = false;
    applySnapshot(snapshot);
    render();
  } catch {
    // 다음에 화면으로 돌아올 때 다시 시도한다.
  }
}

function conflictMessage(error, fallback) {
  switch (error?.code) {
    case 'conflict':
      return '다른 화면에서 이 메모를 먼저 고쳤습니다. 입력한 내용을 복사해 두고, 닫은 뒤 다시 열어 수정하세요.';
    case 'memo-missing':
      return '다른 화면에서 이 메모를 삭제했습니다. 입력한 내용을 복사해 두고, 닫은 뒤 새 메모로 저장하세요.';
    case 'employee-missing':
      return '다른 화면에서 이 직원을 삭제했습니다. 입력한 내용을 복사해 두고 닫으세요.';
    default:
      return fallback;
  }
}

// ---------- 작은 도구 ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('data-') || key.startsWith('aria-')) node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children);
  return node;
}

function readSetting(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 설정을 기억하지 못해도 앱은 동작한다.
  }
}

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

let toastTimer = 0;
function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 2600);
}

function setMessage(node, message) {
  node.textContent = message ?? '';
  node.hidden = !message;
}

function confirmDialog({ message, okLabel = '확인', danger = false }) {
  const dialog = $('dlgConfirm');
  $('confirmMessage').textContent = message;
  const ok = $('btnConfirmOk');
  ok.textContent = okLabel;
  ok.classList.toggle('btn-danger', danger);
  ok.classList.toggle('btn-primary', !danger);
  settleConfirm(false);
  return new Promise((resolve) => {
    pendingConfirm = resolve;
    dialog.showModal();
  });
}

// 버튼을 누른 그 자리에서 답을 확정한다. 대화상자의 close 이벤트는 늦게 올 수 있어서,
// 그것을 기다리면 그 사이에 연 다른 화면을 뒤늦게 닫아 버릴 수 있다.
let pendingConfirm = null;
function settleConfirm(answer) {
  const resolve = pendingConfirm;
  pendingConfirm = null;
  if ($('dlgConfirm').open) $('dlgConfirm').close();
  resolve?.(answer);
}

function anyDialogOpen() {
  return document.querySelector('dialog[open]') !== null;
}

function selectedEmployee() {
  return state.employees.find((e) => e.id === state.selectedId) ?? null;
}

function employeeName(id) {
  return state.employees.find((e) => e.id === id)?.name ?? '';
}

// ---------- 상태 ----------

function applySnapshot(snapshot) {
  state.employees = [...snapshot.employees].sort((a, b) => a.createdAt - b.createdAt);
  state.memos = snapshot.memos;
  state.rev = snapshot.rev;
  if (snapshot.backup !== undefined) state.backup = snapshot.backup;
  if (!selectedEmployee()) {
    state.selectedId = state.employees[0]?.id ?? null;
    state.monthOpen.clear();
    state.focus = null;
  }
}

function selectEmployee(id) {
  if (state.selectedId !== id) {
    state.selectedId = id;
    state.monthOpen.clear();
    state.focus = null;
    $('main').scrollTop = 0;
  }
  writeSetting(SELECTED_KEY, id ?? '');
}

function setSidebarHidden(hidden) {
  state.sidebarHidden = hidden;
  writeSetting(SIDEBAR_KEY, hidden ? '1' : '0');
  renderChrome();
}

// ---------- 그리기 ----------

function render() {
  renderChrome();
  renderSidebar();
  renderMain();
}

function renderChrome() {
  document.body.classList.toggle('sidebar-hidden', state.sidebarHidden);
  const toggle = $('btnSidebar');
  toggle.setAttribute('aria-expanded', String(!state.sidebarHidden));
  toggle.setAttribute('aria-label', state.sidebarHidden ? '직원 목록 보이기' : '직원 목록 숨기기');
  $('banner').hidden = !needsBackupReminder({
    rev: state.rev,
    backupRev: state.backup?.rev ?? null,
    backupAt: state.backup?.at ?? null,
    firstDataAt: oldestCreatedAt(state.employees, state.memos),
    now: Date.now(),
  });
}

function renderSidebar() {
  const counts = new Map();
  for (const memo of state.memos) {
    counts.set(memo.employeeId, (counts.get(memo.employeeId) ?? 0) + 1);
  }
  const items = state.employees.map((employee) =>
    el(
      'li',
      {},
      el(
        'button',
        {
          type: 'button',
          class: 'tab',
          'data-employee': employee.id,
          'aria-current': employee.id === state.selectedId ? 'true' : undefined,
        },
        el('span', { class: 'tab-name', text: employee.name }),
        el('span', { class: 'tab-count', text: String(counts.get(employee.id) ?? 0) }),
      ),
    ),
  );
  $('employeeList').replaceChildren(...items);
}

function renderMain() {
  const main = $('main');
  const employee = selectedEmployee();

  if (!employee) {
    main.replaceChildren(
      el(
        'div',
        { class: 'empty empty-page' },
        el('p', { text: '직원을 추가하면 직원별 폴더가 생깁니다.' }),
        el('button', { type: 'button', class: 'btn btn-primary', 'data-action': 'add-employee', text: '직원 추가' }),
      ),
    );
    return;
  }

  const memos = state.memos.filter((memo) => memo.employeeId === employee.id);
  const head = el(
    'header',
    { class: 'page-head' },
    el(
      'div',
      { class: 'page-who' },
      el('h2', { class: 'page-name', text: employee.name }),
      el('button', { type: 'button', class: 'link-btn', 'data-action': 'edit-employee', text: '이름 변경' }),
    ),
    el('button', { type: 'button', class: 'btn btn-primary', 'data-action': 'add-memo', text: '메모 쓰기' }),
  );

  if (memos.length === 0) {
    main.replaceChildren(
      head,
      el('p', { class: 'empty', text: '아직 메모가 없습니다. 메모 쓰기를 눌러 카카오톡 보고를 붙여넣으세요.' }),
    );
    return;
  }

  let scrollTarget = null;
  const sections = groupByMonth(memos).map((group, index) => {
    const open = state.monthOpen.has(group.ym) ? state.monthOpen.get(group.ym) : index === 0;
    const section = el(
      'section',
      { class: 'month' },
      el(
        'h3',
        { class: 'month-head' },
        el(
          'button',
          { type: 'button', class: 'month-toggle', 'data-month': group.ym, 'aria-expanded': String(open) },
          el('span', { text: monthLabel(group.ym) }),
          el('span', { class: 'month-count', text: `${group.memos.length}개` }),
        ),
      ),
    );
    if (open) {
      const list = el('ol', { class: 'entries' });
      for (const memo of group.memos) {
        const entry = renderEntry(memo);
        if (memo.id === state.scrollToMemoId) scrollTarget = entry;
        list.append(entry);
      }
      section.append(list);
    }
    return section;
  });

  main.replaceChildren(head, ...sections);

  state.scrollToMemoId = null;
  if (scrollTarget) {
    scrollTarget.classList.add('entry-flash');
    scrollTarget.scrollIntoView({ block: 'center' });
  }
}

function renderEntry(memo) {
  const [, month, day] = memo.date.split('-');
  const label = formatDay(memo.date);
  const weekday = label.slice(label.indexOf('(') + 1, -1);
  const text = el('div', { class: 'entry-text' });
  if (state.focus?.memoId === memo.id) {
    appendSegments(text, highlightSegments(memo.text, state.focus.terms));
  } else {
    text.textContent = memo.text;
  }
  return el(
    'li',
    { class: 'entry' },
    // 연도는 바로 위 월 제목에 있으므로 칩에는 월·일·요일만 적는다. data-dow는 주말 색에 쓴다.
    el('time', {
      class: 'entry-date',
      dateTime: memo.date,
      'data-dow': String('일월화수목금토'.indexOf(weekday)),
      text: `${Number(month)}월 ${Number(day)}일 ${weekday}요일`,
    }),
    el(
      'div',
      { class: 'entry-body' },
      text,
      el('button', { type: 'button', class: 'link-btn', 'data-memo': memo.id, text: '수정' }),
    ),
  );
}

function appendSegments(parent, segments) {
  for (const segment of segments) {
    parent.append(segment.hit ? el('mark', { text: segment.text }) : document.createTextNode(segment.text));
  }
}

// ---------- 직원 ----------

let editingEmployee = null;
let nameSession = 0; // 직원 창을 열 때마다 바뀐다. 늦게 끝난 저장이 나중에 연 창을 건드리지 않게 한다.

function closeNameDialog(session) {
  if (session === nameSession && $('dlgName').open) $('dlgName').close();
}

function openNameDialog(employee = null) {
  nameSession += 1;
  editingEmployee = employee;
  $('nameTitle').textContent = employee ? '직원 이름 변경' : '직원 추가';
  $('nameInput').value = employee?.name ?? '';
  $('btnEmployeeDelete').hidden = !employee;
  setMessage($('nameError'), null);
  $('dlgName').showModal();
  $('nameInput').focus();
}

async function saveEmployee() {
  const name = $('nameInput').value.trim();
  if (!name) {
    setMessage($('nameError'), '이름을 입력하세요.');
    return;
  }
  const taken = state.employees.some((e) => e.name === name && e.id !== editingEmployee?.id);
  if (taken) {
    setMessage($('nameError'), '같은 이름의 직원이 이미 있습니다.');
    return;
  }
  const session = nameSession;
  const previous = editingEmployee;
  const now = Date.now();
  // updatedAt은 반드시 커진다. 시계가 같은 값을 주거나 뒤로 가도 수정본이 구분된다.
  const employee = previous
    ? { ...previous, name, updatedAt: Math.max(now, previous.updatedAt + 1) }
    : { id: newId(), name, createdAt: now, updatedAt: now };
  try {
    state.rev = await store.putEmployee(employee, { mustExist: previous !== null });
  } catch (error) {
    if (session !== nameSession) return;
    stale = stale || error?.code !== undefined;
    setMessage($('nameError'), error?.code === 'employee-missing' ? '다른 화면에서 이 직원을 삭제했습니다. 닫아 주세요.' : WRITE_ERROR);
    return;
  }
  if (previous) {
    state.employees = state.employees.map((e) => (e.id === employee.id ? employee : e));
  } else {
    state.employees = [...state.employees, employee];
    selectEmployee(employee.id);
  }
  closeNameDialog(session);
  render();
}

async function deleteEmployee() {
  const employee = editingEmployee;
  if (!employee) return;
  const count = state.memos.filter((memo) => memo.employeeId === employee.id).length;
  const confirmed = await confirmDialog({
    message: `${employee.name} 직원과 메모 ${count}개를 삭제합니다. 되돌릴 수 없습니다.`,
    okLabel: '삭제',
    danger: true,
  });
  if (!confirmed || editingEmployee !== employee) return;
  const session = nameSession;
  try {
    state.rev = await store.deleteEmployee(employee.id);
  } catch {
    if (session === nameSession) setMessage($('nameError'), '삭제하지 못했습니다. 다시 시도하세요.');
    return;
  }
  state.employees = state.employees.filter((e) => e.id !== employee.id);
  state.memos = state.memos.filter((memo) => memo.employeeId !== employee.id);
  if (state.selectedId === employee.id) selectEmployee(state.employees[0]?.id ?? null);
  closeNameDialog(session);
  render();
  toast('삭제했습니다');
}

// ---------- 메모 ----------

let editingMemo = null; // { memo: 기존 메모 또는 null, employeeId, date, text }

function openMemoDialog(memo = null) {
  const employee = memo ? state.employees.find((e) => e.id === memo.employeeId) : selectedEmployee();
  if (!employee) return;
  editingMemo = {
    memo,
    employeeId: employee.id,
    date: memo?.date ?? todayLocal(),
    text: memo?.text ?? '',
  };
  $('memoTitle').textContent = `${employee.name} ${memo ? '메모 수정' : '메모 쓰기'}`;
  $('memoDate').value = editingMemo.date;
  $('memoText').value = editingMemo.text;
  $('btnMemoDelete').hidden = !memo;
  setMessage($('memoError'), null);
  $('dlgMemo').showModal();
}

function memoDialogChanged() {
  return (
    editingMemo !== null &&
    ($('memoDate').value !== editingMemo.date || $('memoText').value !== editingMemo.text)
  );
}

// 저장·삭제가 끝났을 때, 그 작업을 시작한 편집 창이 아직 그대로일 때만 닫는다.
function finishMemoDialog(session) {
  if (editingMemo !== session) return;
  editingMemo = null;
  $('dlgMemo').close();
}

// 저장하는 동안에는 입력을 잠근다. 저장할 내용은 이미 읽었으므로, 그 뒤에 친 글자는 저장되지 않은 채
// 창이 닫혀 사라지기 때문이다.
function setMemoSaving(saving) {
  $('btnMemoSave').textContent = saving ? '저장 중' : '저장';
  for (const id of ['btnMemoSave', 'btnMemoClose', 'btnMemoDelete', 'btnPaste', 'memoDate', 'memoText']) {
    $(id).disabled = saving;
  }
}

async function closeMemoDialog() {
  if (busy) return; // 저장하는 동안에는 닫지 않는다.
  const session = editingMemo;
  if (memoDialogChanged()) {
    const discard = await confirmDialog({ message: '작성 중인 내용을 버릴까요?', okLabel: '버리기', danger: true });
    if (!discard || editingMemo !== session) return;
  }
  editingMemo = null;
  $('dlgMemo').close();
  if (stale) await refreshFromStore();
}

async function saveMemo() {
  if (!editingMemo) return;
  const date = $('memoDate').value;
  const text = $('memoText').value.replace(/\r\n?/g, '\n').trim();
  if (!isValidDate(date)) {
    setMessage($('memoError'), '날짜를 선택하세요.');
    return;
  }
  if (!text) {
    setMessage($('memoError'), '보고 내용을 붙여넣거나 입력하세요.');
    return;
  }
  const session = editingMemo;
  const now = Date.now();
  const previous = session.memo;
  // updatedAt은 반드시 커진다. 저장소는 편집을 시작할 때 본 updatedAt과 현재 값을 비교해 충돌을 잡으므로,
  // 시계가 같은 값을 주거나 뒤로 가도 다른 화면의 오래된 편집본이 통과하지 못한다.
  const memo = previous
    ? { ...previous, date, text, updatedAt: Math.max(now, previous.updatedAt + 1) }
    : { id: newId(), employeeId: session.employeeId, date, text, createdAt: now, updatedAt: now };
  setMemoSaving(true);
  try {
    state.rev = await store.putMemo(memo, { expectedUpdatedAt: previous?.updatedAt ?? null });
  } catch (error) {
    stale = stale || error?.code !== undefined;
    if (editingMemo === session) setMessage($('memoError'), conflictMessage(error, WRITE_ERROR));
    return;
  } finally {
    setMemoSaving(false);
  }
  state.memos = previous ? state.memos.map((m) => (m.id === memo.id ? memo : m)) : [...state.memos, memo];
  state.monthOpen.set(date.slice(0, 7), true);
  state.scrollToMemoId = memo.id;
  finishMemoDialog(session);
  render();
  toast('저장했습니다');
}

async function deleteMemo() {
  const session = editingMemo;
  const memo = session?.memo;
  if (!memo) return;
  const confirmed = await confirmDialog({
    message: `${memo.date} 메모를 삭제합니다. 되돌릴 수 없습니다.`,
    okLabel: '삭제',
    danger: true,
  });
  if (!confirmed || editingMemo !== session) return;
  try {
    state.rev = await store.deleteMemo(memo.id);
  } catch {
    if (editingMemo === session) setMessage($('memoError'), '삭제하지 못했습니다. 다시 시도하세요.');
    return;
  }
  state.memos = state.memos.filter((m) => m.id !== memo.id);
  finishMemoDialog(session);
  render();
  toast('삭제했습니다');
}

async function pasteFromClipboard() {
  const field = $('memoText');
  const session = editingMemo;
  try {
    const text = await navigator.clipboard.readText();
    // 클립보드를 읽는 사이 저장을 시작했거나 다른 메모 창으로 바뀌었으면 넣지 않는다.
    if (busy || editingMemo !== session) return;
    if (!text) {
      setMessage($('memoError'), '클립보드가 비어 있습니다. 카카오톡에서 메시지를 먼저 복사하세요.');
      return;
    }
    field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
    setMessage($('memoError'), null);
  } catch {
    if (busy || editingMemo !== session) return;
    setMessage($('memoError'), '붙여넣기 버튼을 쓸 수 없습니다. 입력칸을 길게 눌러 붙여넣으세요.');
    field.focus();
  }
}

// ---------- 검색 ----------

function openSearch() {
  const scope = $('searchScope');
  const options = [el('option', { value: '', text: '전체 직원' })];
  for (const employee of state.employees) {
    options.push(el('option', { value: employee.id, text: employee.name }));
  }
  scope.replaceChildren(...options);
  if (!state.employees.some((e) => e.id === state.search.employeeId)) state.search.employeeId = '';
  scope.value = state.search.employeeId;
  $('searchInput').value = state.search.query;
  renderSearch();
  $('dlgSearch').showModal();
  $('searchInput').focus();
}

function renderSearch() {
  const terms = parseQuery(state.search.query);
  const count = $('searchCount');
  const empty = $('searchEmpty');
  const list = $('searchResults');
  const more = $('btnSearchMore');

  if (terms.length === 0) {
    count.hidden = true;
    more.hidden = true;
    list.replaceChildren();
    setMessage(empty, '검색어를 입력하면 그 말이 들어간 메모를 날짜와 함께 보여줍니다.');
    return;
  }

  const results = searchMemos(state.memos, state.search.query, state.search.employeeId || null);
  count.textContent = `검색 결과(${results.length})`;
  count.hidden = false;
  setMessage(empty, results.length === 0 ? '이 검색어가 들어간 메모가 없습니다.' : null);

  const items = results.slice(0, state.search.shown).map((memo) => {
    const snippet = el('span', { class: 'result-snippet' });
    appendSegments(snippet, makeSnippet(memo.text, terms));
    return el(
      'li',
      {},
      el(
        'button',
        { type: 'button', class: 'result', 'data-memo': memo.id },
        el(
          'span',
          { class: 'result-meta' },
          el('span', { class: 'result-name', text: employeeName(memo.employeeId) }),
          el('span', { class: 'result-date', text: `${memo.date.slice(0, 4)}-${formatDay(memo.date)}` }),
        ),
        snippet,
      ),
    );
  });
  list.replaceChildren(...items);
  more.hidden = results.length <= state.search.shown;
}

let searchTimer = 0;
function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.search.query = $('searchInput').value;
    state.search.shown = RESULT_PAGE;
    renderSearch();
  }, 150);
}

function openSearchResult(memoId) {
  const memo = state.memos.find((m) => m.id === memoId);
  if (!memo) return;
  $('dlgSearch').close();
  selectEmployee(memo.employeeId);
  state.focus = { memoId, terms: parseQuery(state.search.query) };
  state.monthOpen.set(memo.date.slice(0, 7), true);
  state.scrollToMemoId = memoId;
  render();
}

// ---------- 백업 ----------

let preparedBackup = null; // { file, rev }
let keptRev = null; // 실제로 보내거나 저장한 파일에 담긴 변경 번호

function backupStatusText() {
  if (!state.backup) return '아직 백업한 적이 없습니다.';
  const last = `마지막 백업: ${todayLocal(new Date(state.backup.at))}.`;
  const pending = hasUnbackedChanges({ rev: state.rev, backupRev: state.backup.rev });
  return `${last} ${pending ? '그 뒤에 바뀐 내용이 있습니다.' : '모든 내용이 백업되어 있습니다.'}`;
}

function showBackupStep(step) {
  $('backupStepExport').hidden = step !== 'export';
  $('backupStepKeep').hidden = step !== 'keep';
}

async function openBackup() {
  preparedBackup = null;
  keptRev = null;
  showBackupStep('export');
  setMessage($('backupMessage'), null);
  $('backupStatus').textContent = backupStatusText();
  $('backupSummary').textContent = '';
  $('btnBackupShare').hidden = true;
  $('btnBackupDownload').disabled = true;
  $('dlgBackup').showModal();
  await prepareBackup();
}

// 백업 파일은 저장소에서 새로 읽어 만든다. 데이터와 변경 번호를 같은 트랜잭션에서 읽으므로
// 이 파일에 무엇까지 담겼는지 정확히 안다.
async function prepareBackup() {
  try {
    const snapshot = await store.loadAll();
    applySnapshot(snapshot);
    render();
    const payload = {
      app: BACKUP_APP,
      version: BACKUP_VERSION,
      exportedAt: Date.now(),
      employees: snapshot.employees,
      memos: snapshot.memos,
    };
    const file = new File([JSON.stringify(payload)], `업무보고-백업-${todayLocal()}.json`, {
      type: 'application/json',
    });
    preparedBackup = { file, rev: snapshot.rev };
    $('backupStatus').textContent = backupStatusText();
    $('backupSummary').textContent = `직원 ${snapshot.employees.length}명, 메모 ${snapshot.memos.length}개를 파일 하나로 내보냅니다.`;
    $('btnBackupDownload').disabled = false;
    $('btnBackupShare').hidden = !canShareFile(file);
  } catch {
    preparedBackup = null;
    setMessage($('backupMessage'), '백업 파일을 만들지 못했습니다. 앱을 다시 열어 시도하세요.');
  }
}

function canShareFile(file) {
  try {
    return typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

// 보관 확인 단계는 방금 내보낸 그 파일의 변경 번호에 묶는다. 그 뒤에 preparedBackup이
// 새 파일로 바뀌어도 내보낸 파일에 없는 변경을 백업한 것으로 기록하지 않는다.
function askIfKept(exported) {
  keptRev = exported.rev;
  setMessage($('backupMessage'), null);
  showBackupStep('keep');
}

async function shareBackup() {
  const exported = preparedBackup;
  if (busy || !exported) return;
  try {
    await navigator.share({ files: [exported.file], title: exported.file.name });
  } catch (error) {
    if (error?.name !== 'AbortError') {
      setMessage($('backupMessage'), '보내지 못했습니다. 백업 파일 저장을 사용하세요.');
    }
    return;
  }
  askIfKept(exported);
}

function downloadBackup() {
  const exported = preparedBackup;
  if (busy || !exported) return;
  const url = URL.createObjectURL(exported.file);
  const link = el('a', { href: url, download: exported.file.name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  askIfKept(exported);
}

// 앱은 파일이 실제로 보관됐는지 알 수 없다. 사용자가 확인했을 때만 백업으로 기록한다.
async function confirmBackupKept() {
  if (keptRev === null) return;
  try {
    await store.markBackup(keptRev, Date.now());
    applySnapshot(await store.loadAll());
  } catch {
    setMessage($('backupMessage'), '백업 기록을 저장하지 못했습니다. 다시 시도하세요.');
    return;
  }
  keptRev = null;
  render();
  $('dlgBackup').close();
  toast('백업을 기록했습니다');
}

async function importBackupFile(file) {
  const message = $('backupMessage');
  // 가져오는 동안에는 이전 파일을 내보낼 수 없게 한다. 끝나면 prepareBackup이 새 파일로 다시 연다.
  $('btnBackupDownload').disabled = true;
  $('btnBackupShare').hidden = true;
  try {
    await importBackupData(file, message);
  } finally {
    await prepareBackup();
  }
}

async function importBackupData(file, message) {
  if (file.size > MAX_IMPORT_BYTES) {
    setMessage(message, '파일이 너무 큽니다. 이 앱의 백업 파일이 맞는지 확인하세요.');
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    setMessage(message, '파일을 읽지 못했습니다. 이 앱의 백업 파일이 맞는지 확인하세요.');
    return;
  }
  const checked = validateBackup(parsed);
  if (!checked.ok) {
    setMessage(message, checked.error);
    return;
  }
  let result;
  try {
    result = await store.importBackup(checked.data, mergeBackup);
  } catch {
    setMessage(message, '가져오지 못했습니다. 기존 메모는 그대로입니다.');
    return;
  }
  applySnapshot({ employees: result.employees, memos: result.memos, rev: result.rev });
  render();
  const skipped = result.skipped ? `, 건너뜀 ${result.skipped}개` : '';
  setMessage(message, `가져왔습니다. 추가 ${result.added}개, 갱신 ${result.updated}개${skipped}.`);
}

// ---------- 시작 ----------

function showFatal(message) {
  $('fatalMessage').textContent = message;
  $('fatal').hidden = false;
  $('app').hidden = true;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
}

function bindEvents() {
  $('btnSidebar').addEventListener('click', () => setSidebarHidden(!state.sidebarHidden));
  $('btnSearch').addEventListener('click', openSearch);
  $('btnBackup').addEventListener('click', openBackup);
  $('btnBannerBackup').addEventListener('click', openBackup);
  $('btnAddEmployee').addEventListener('click', () => openNameDialog());
  $('btnReload').addEventListener('click', () => location.reload());

  $('employeeList').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-employee]');
    if (!tab) return;
    selectEmployee(tab.dataset.employee);
    render();
  });

  $('main').addEventListener('click', (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.action === 'add-employee') openNameDialog();
    else if (target.dataset.action === 'edit-employee') openNameDialog(selectedEmployee());
    else if (target.dataset.action === 'add-memo') openMemoDialog();
    else if (target.dataset.month) {
      const open = target.getAttribute('aria-expanded') === 'true';
      state.monthOpen.set(target.dataset.month, !open);
      renderMain();
    } else if (target.dataset.memo) {
      const memo = state.memos.find((m) => m.id === target.dataset.memo);
      if (memo) openMemoDialog(memo);
    }
  });

  // 직원
  $('nameForm').addEventListener('submit', (event) => {
    event.preventDefault();
    exclusive(saveEmployee);
  });
  $('btnNameCancel').addEventListener('click', () => {
    if (!busy) $('dlgName').close();
  });
  $('dlgName').addEventListener('cancel', (event) => {
    if (busy) event.preventDefault(); // 저장하는 동안에는 뒤로 가기로 닫지 않는다.
  });
  $('btnEmployeeDelete').addEventListener('click', () => exclusive(deleteEmployee));
  $('dlgName').addEventListener('close', () => {
    if (stale) refreshFromStore();
  });

  // 메모
  $('memoForm').addEventListener('submit', (event) => {
    event.preventDefault();
    exclusive(saveMemo);
  });
  $('btnMemoClose').addEventListener('click', closeMemoDialog);
  $('btnMemoDelete').addEventListener('click', () => exclusive(deleteMemo));
  $('btnPaste').addEventListener('click', pasteFromClipboard);
  $('dlgMemo').addEventListener('cancel', (event) => {
    // 뒤로 가기·Esc로 닫을 때도 작성 중인 내용을 확인한다.
    event.preventDefault();
    closeMemoDialog();
  });

  // 검색
  $('btnSearchClose').addEventListener('click', () => $('dlgSearch').close());
  $('searchInput').addEventListener('input', onSearchInput);
  $('searchScope').addEventListener('change', () => {
    state.search.employeeId = $('searchScope').value;
    state.search.shown = RESULT_PAGE;
    renderSearch();
  });
  $('searchResults').addEventListener('click', (event) => {
    const result = event.target.closest('[data-memo]');
    if (result) openSearchResult(result.dataset.memo);
  });
  $('btnSearchMore').addEventListener('click', () => {
    state.search.shown += RESULT_PAGE;
    renderSearch();
  });

  // 백업
  $('btnBackupClose').addEventListener('click', () => $('dlgBackup').close());
  $('btnBackupShare').addEventListener('click', shareBackup);
  $('btnBackupDownload').addEventListener('click', downloadBackup);
  $('btnBackupKept').addEventListener('click', () => exclusive(confirmBackupKept));
  $('btnBackupNotYet').addEventListener('click', () => showBackupStep('export'));
  $('btnBackupImport').addEventListener('click', () => $('backupFile').click());
  $('backupFile').addEventListener('change', async () => {
    const [file] = $('backupFile').files;
    $('backupFile').value = '';
    if (file) await exclusive(() => importBackupFile(file));
  });

  // 확인
  $('btnConfirmOk').addEventListener('click', () => settleConfirm(true));
  $('btnConfirmCancel').addEventListener('click', () => settleConfirm(false));
  // 뒤로 가기·Esc로 닫으면 취소로 본다.
  $('dlgConfirm').addEventListener('cancel', () => settleConfirm(false));

  // 다른 탭에서 바뀐 내용을 다시 읽는다. 무언가 입력 중일 때는 건드리지 않는다.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshFromStore();
  });
}

async function init() {
  state.sidebarHidden = readSetting(SIDEBAR_KEY) === '1';
  bindEvents();

  try {
    store = await openStore({
      onVersionChange: () => showFatal('앱이 새 버전으로 바뀌었습니다. 다시 열어 주세요.'),
    });
    const snapshot = await store.loadAll();
    state.selectedId = readSetting(SELECTED_KEY) || null;
    applySnapshot(snapshot);
  } catch {
    showFatal('이 브라우저에서 저장소를 열 수 없습니다. 시크릿 모드에서는 사용할 수 없습니다.');
    return;
  }
  render();

  // 브라우저가 저장 공간이 부족할 때 이 앱의 데이터를 지우지 않도록 요청한다.
  navigator.storage?.persist?.().catch(() => {});

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
