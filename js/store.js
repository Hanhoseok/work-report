// IndexedDB 저장소. 데이터는 이 폰의 브라우저 안에만 있다.

const DB_NAME = 'work-report';
const DB_VERSION = 1;
const STORES = ['employees', 'memos', 'meta'];

/**
 * 저장 직전에 저장소의 현재 값을 확인했더니 쓸 수 없는 상태일 때 던진다.
 * code: 'conflict'(다른 곳에서 먼저 바뀜), 'memo-missing', 'employee-missing'
 */
export class StoreConflict extends Error {
  constructor(code) {
    super(code);
    this.name = 'StoreConflict';
    this.code = code;
  }
}

/**
 * 저장소를 연다. onVersionChange는 다른 탭이 DB 구조를 바꾸려 해서 연결을 닫았을 때 불린다.
 */
export function openStore({ onVersionChange } = {}) {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('employees')) {
        db.createObjectStore('employees', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('memos')) {
        db.createObjectStore('memos', { keyPath: 'id' }).createIndex('employeeId', 'employeeId');
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('다른 탭에서 앱을 사용 중입니다.'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        onVersionChange?.();
      };
      resolve(createStore(db));
    };
  });
}

function createStore(db) {
  // 트랜잭션 하나를 열어 work를 실행하고, 완료되면 work가 채운 결과를 돌려준다.
  function run(mode, work) {
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(STORES, mode);
      } catch (error) {
        reject(error);
        return;
      }
      const result = {};
      tx.oncomplete = () => resolve(result);
      // 요청 오류는 트랜잭션 중단으로 이어지므로 중단만 처리한다.
      tx.onabort = () => reject(result.error ?? tx.error ?? new Error('저장이 취소되었습니다.'));
      try {
        work(tx, result);
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // 이미 끝난 트랜잭션이면 무시한다.
        }
        reject(error);
      }
    });
  }

  // 데이터를 바꾸는 트랜잭션은 같은 트랜잭션 안에서 변경 번호를 1 올린다.
  function bumpRev(tx, result) {
    const meta = tx.objectStore('meta');
    const request = meta.get('rev');
    request.onsuccess = () => {
      result.rev = (request.result?.value ?? 0) + 1;
      meta.put({ key: 'rev', value: result.rev });
    };
  }

  async function write(work) {
    const result = await run('readwrite', (tx, out) => {
      work(tx, out);
      bumpRev(tx, out);
    });
    return result.rev;
  }

  // 트랜잭션을 되돌리고 이유를 남긴다. 이 트랜잭션에서 쓴 것은 모두 취소된다.
  function refuse(tx, out, code) {
    out.error = new StoreConflict(code);
    tx.abort();
  }

  return {
    /** 데이터와 변경 번호를 같은 시점의 것으로 읽는다. */
    async loadAll() {
      const result = await run('readonly', (tx, out) => {
        const employees = tx.objectStore('employees').getAll();
        employees.onsuccess = () => {
          out.employees = employees.result;
        };
        const memos = tx.objectStore('memos').getAll();
        memos.onsuccess = () => {
          out.memos = memos.result;
        };
        const meta = tx.objectStore('meta');
        const rev = meta.get('rev');
        rev.onsuccess = () => {
          out.rev = rev.result?.value ?? 0;
        };
        const backup = meta.get('backup');
        backup.onsuccess = () => {
          out.backup = backup.result ? { rev: backup.result.rev, at: backup.result.at } : null;
        };
      });
      return result;
    },

    /** mustExist: 이름 변경처럼 이미 있는 직원을 고칠 때. 다른 곳에서 삭제됐으면 되살리지 않는다. */
    putEmployee(employee, { mustExist = false } = {}) {
      return write((tx, out) => {
        const employees = tx.objectStore('employees');
        const current = employees.get(employee.id);
        current.onsuccess = () => {
          if (mustExist && !current.result) {
            refuse(tx, out, 'employee-missing');
            return;
          }
          employees.put(employee);
        };
      });
    },

    /** 직원과 그 직원의 메모를 한 트랜잭션에서 지운다. */
    deleteEmployee(id) {
      return write((tx) => {
        tx.objectStore('employees').delete(id);
        const memos = tx.objectStore('memos');
        const cursorRequest = memos.index('employeeId').openKeyCursor(IDBKeyRange.only(id));
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          memos.delete(cursor.primaryKey);
          cursor.continue();
        };
      });
    },

    /**
     * 메모를 저장한다. 저장소의 현재 값을 같은 트랜잭션에서 확인한다.
     * expectedUpdatedAt: 수정이면 편집을 시작할 때 본 updatedAt, 새 메모면 null.
     * 그 사이 다른 곳에서 바뀌었거나 직원이 삭제됐으면 StoreConflict로 거부한다.
     */
    putMemo(memo, { expectedUpdatedAt = null } = {}) {
      return write((tx, out) => {
        const memos = tx.objectStore('memos');
        const owner = tx.objectStore('employees').get(memo.employeeId);
        owner.onsuccess = () => {
          if (!owner.result) {
            refuse(tx, out, 'employee-missing');
            return;
          }
          const current = memos.get(memo.id);
          current.onsuccess = () => {
            const stored = current.result;
            if (expectedUpdatedAt === null ? stored : !stored) {
              refuse(tx, out, stored ? 'conflict' : 'memo-missing');
              return;
            }
            if (stored && stored.updatedAt !== expectedUpdatedAt) {
              refuse(tx, out, 'conflict');
              return;
            }
            memos.put(memo);
          };
        };
      });
    },

    deleteMemo(id) {
      return write((tx) => tx.objectStore('memos').delete(id));
    },

    /**
     * 백업을 합친다. 메모리 상태가 아니라 저장소의 현재 값을 같은 트랜잭션에서 읽어 기준으로 삼는다.
     * merge는 logic.mergeBackup과 같은 모양의 함수다.
     */
    async importBackup(backup, merge) {
      const result = await run('readwrite', (tx, out) => {
        const employeeStore = tx.objectStore('employees');
        const memoStore = tx.objectStore('memos');
        const meta = tx.objectStore('meta');
        const employees = employeeStore.getAll();
        const memos = memoStore.getAll();
        const rev = meta.get('rev');
        // 같은 트랜잭션의 요청은 순서대로 끝나므로 마지막 요청에서 모두 읽힌 상태다.
        rev.onsuccess = () => {
          let merged;
          try {
            merged = merge({ employees: employees.result, memos: memos.result }, backup);
          } catch (error) {
            out.error = error;
            tx.abort();
            return;
          }
          for (const employee of merged.putEmployees) employeeStore.put(employee);
          for (const memo of merged.putMemos) memoStore.put(memo);
          out.employees = merged.employees;
          out.memos = merged.memos;
          out.added = merged.added;
          out.updated = merged.updated;
          out.skipped = merged.skipped;
          out.rev = rev.result?.value ?? 0;
          if (merged.putEmployees.length + merged.putMemos.length > 0) {
            out.rev += 1;
            meta.put({ key: 'rev', value: out.rev });
          }
        };
      });
      return result;
    },

    /** 사용자가 보관을 확인한 백업에 담긴 변경 번호를 기록한다. 더 큰 번호가 이미 있으면 그대로 둔다. */
    async markBackup(rev, at) {
      const result = await run('readwrite', (tx, out) => {
        const meta = tx.objectStore('meta');
        const request = meta.get('backup');
        request.onsuccess = () => {
          const existing = request.result;
          if (existing && existing.rev > rev) {
            out.backup = { rev: existing.rev, at: existing.at };
            return;
          }
          out.backup = { rev, at };
          meta.put({ key: 'backup', rev, at });
        };
      });
      return result.backup;
    },
  };
}
