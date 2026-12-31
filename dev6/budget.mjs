import { DatabaseSync } from 'node:sqlite';
import { isOpenRouterGeneration, openRouterBudgetCents } from './openrouter-receipt.mjs';

const validAmount = value => Number.isSafeInteger(value) && value >= 0;
const validProject = value => typeof value === 'string' && /^[a-z0-9_-]{1,48}$/.test(value);

export function openBudget(file, limits, now = Date.now) {
  const { task, daily, monthly, projects, currency, unit } = limits;

  if (![task, daily, monthly].every(validAmount) ||
    task > daily || daily > monthly ||
    !((currency === undefined && unit === undefined) ||
      (currency === 'USD' && unit === 'cent') ||
      (currency === 'RUB' && unit === 'kopeck')))
    throw Error('INVALID_LIMITS');
  const projectLimits = new Map();
  if (projects !== undefined) {
    if (projects === null || typeof projects !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(projects)))
      throw Error('INVALID_LIMITS');
    for (const [project, limit] of Object.entries(projects)) {
      if (!validProject(project) || !validAmount(limit) || limit > monthly)
        throw Error('INVALID_LIMITS');
      projectLimits.set(project, limit);
    }
  }

  const db = new DatabaseSync(file);

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  try {
    db.exec('PRAGMA busy_timeout = 5000');
    transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS reservations (
        id TEXT PRIMARY KEY, amount INTEGER NOT NULL, day TEXT NOT NULL,
        month TEXT NOT NULL, status TEXT NOT NULL, project TEXT, actual INTEGER
      )`);
      const columns = db.prepare('PRAGMA table_info(reservations)').all();
      if (!columns.some(column => column.name === 'project'))
        db.exec('ALTER TABLE reservations ADD COLUMN project TEXT');
      if (!columns.some(column => column.name === 'actual'))
        db.exec('ALTER TABLE reservations ADD COLUMN actual INTEGER');
      db.exec(`CREATE TABLE IF NOT EXISTS attempt_plans (
        id TEXT PRIMARY KEY REFERENCES reservations(id), max_attempts INTEGER NOT NULL,
        used_attempts INTEGER
      );
      CREATE TABLE IF NOT EXISTS attempt_receipts (
        id TEXT NOT NULL REFERENCES attempt_plans(id), number INTEGER NOT NULL,
        reference TEXT UNIQUE, actual INTEGER,
        PRIMARY KEY (id, number)
      );
      CREATE TABLE IF NOT EXISTS openrouter_generations (
        job TEXT NOT NULL, number INTEGER NOT NULL, id TEXT NOT NULL UNIQUE, model TEXT NOT NULL,
        reported_usd TEXT,
        PRIMARY KEY (job, number),
        FOREIGN KEY (job, number) REFERENCES attempt_receipts(id, number)
      );`);
      const generationColumns = db.prepare('PRAGMA table_info(openrouter_generations)').all();
      if (!generationColumns.some(column => column.name === 'reported_usd'))
        db.exec('ALTER TABLE openrouter_generations ADD COLUMN reported_usd TEXT');
      db.exec(`CREATE TABLE IF NOT EXISTS budget_currency (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        currency TEXT NOT NULL, unit TEXT NOT NULL
      )`);
      const recorded = db.prepare('SELECT currency,unit FROM budget_currency WHERE singleton=1').get();
      if (recorded && currency !== undefined &&
          (recorded.currency !== currency || recorded.unit !== unit))
        throw Error('BUDGET_CURRENCY_MISMATCH');
      if (!recorded && currency !== undefined &&
          db.prepare('SELECT COUNT(*) AS count FROM reservations').get().count === 0)
        db.prepare('INSERT INTO budget_currency VALUES (1,?,?)').run(currency,unit);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const find = db.prepare('SELECT amount, actual, status FROM reservations WHERE id=?');
  const budgetCurrency = db.prepare('SELECT currency,unit FROM budget_currency WHERE singleton=1').get();
  // Pending project reservations and explicitly uncertain charges count across period boundaries.
  const pending = "status='uncertain' OR (project IS NOT NULL AND status='reserved')";
  const total = `SELECT COALESCE(SUM(COALESCE(actual,MAX(amount,COALESCE((
    SELECT SUM(r.actual) FROM attempt_receipts r WHERE r.id=reservations.id
  ),0)))),0) AS total FROM reservations`;
  const perDay = db.prepare(`${total} WHERE day=? OR ${pending}`);
  const perMonth = db.prepare(`${total} WHERE month=? OR ${pending}`);
  const perProject = db.prepare(`${total} WHERE project=? AND (month=? OR ${pending})`);
  for (const query of [perDay, perMonth, perProject]) query.setReadBigInts(true);
  const insert = db.prepare(`INSERT INTO reservations (id,amount,day,month,status,project)
    VALUES (?,?,?,?,'reserved',?)`);
  const uncertain = db.prepare(`UPDATE reservations SET status='uncertain'
    WHERE id=? AND status IN ('reserved','uncertain')`);
  const settled = db.prepare("UPDATE reservations SET status='settled',actual=? WHERE id=?");
  const plan = db.prepare('SELECT max_attempts,used_attempts FROM attempt_plans WHERE id=?');
  const insertPlan = db.prepare('INSERT INTO attempt_plans (id,max_attempts) VALUES (?,?)');
  const closePlan = db.prepare('UPDATE attempt_plans SET used_attempts=? WHERE id=?');
  const findReceipt = db.prepare('SELECT reference,actual FROM attempt_receipts WHERE id=? AND number=?');
  const findGeneration = db.prepare('SELECT id,model,reported_usd FROM openrouter_generations WHERE job=? AND number=?');
  const bindGeneration = db.prepare(`INSERT INTO openrouter_generations (job,number,id,model)
    VALUES (?,?,?,?) ON CONFLICT DO NOTHING`);
  const writeReportedUsd = db.prepare('UPDATE openrouter_generations SET reported_usd=? WHERE job=? AND number=?');
  const pendingAttempts = db.prepare(`SELECT a.id AS job,a.number,r.project,g.id AS generationId,g.model
    FROM attempt_receipts a JOIN reservations r ON r.id=a.id
    LEFT JOIN openrouter_generations g ON g.job=a.id AND g.number=a.number
    WHERE a.actual IS NULL AND (a.id,a.number) > (?,?)
    ORDER BY a.id,a.number LIMIT ?`);
  const findReference = db.prepare('SELECT 1 FROM attempt_receipts WHERE reference=?');
  const startAttempt = db.prepare('INSERT INTO attempt_receipts (id,number) VALUES (?,?)');
  const writeReceipt = db.prepare('UPDATE attempt_receipts SET reference=?,actual=? WHERE id=? AND number=?');
  const receiptTotals = db.prepare(`SELECT COUNT(*) AS count, COUNT(actual) AS confirmed,
    COALESCE(SUM(actual),0) AS total FROM attempt_receipts WHERE id=?`);
  receiptTotals.setReadBigInts(true);

  function reserve(id, amount, project = null, maxAttempts = null) {
    if (typeof id !== 'string' || !id || !validAmount(amount) || amount > task ||
      (project !== null && !projectLimits.has(project)) ||
      (projects !== undefined && project === null && amount > 0)) return false;

    return transaction(() => {
      if (find.get(id)) return false;
      const day = new Date(now()).toISOString().slice(0, 10);
      const month = day.slice(0, 7);
      const requested = BigInt(amount);
      if (perDay.get(day).total + requested > BigInt(daily) ||
          perMonth.get(month).total + requested > BigInt(monthly) ||
          (project !== null && perProject.get(project, month).total + requested >
            BigInt(projectLimits.get(project)))) return false;

      insert.run(id, amount, day, month, project);
      if (maxAttempts !== null) insertPlan.run(id, maxAttempts);
      return true;
    });
  }

  function settle(id, actual) {
    if (typeof id !== 'string' || !id || !validAmount(actual)) return null;
    return transaction(() => {
      const record = find.get(id);
      if (!record || plan.get(id) || (record.status === 'settled' && record.actual !== actual)) return null;
      if (record.status !== 'settled') settled.run(actual, id);
      return { reserved: record.amount, actual, overrun: actual > record.amount };
    });
  }

  return {
    currency: budgetCurrency?.currency ?? null,
    unit: budgetCurrency?.unit ?? null,
    reserve(id, amount, project) { return reserve(id, amount, project); },
    reserveForAttempts(id, amount, project, maxAttempts) {
      return (project === null || validProject(project)) && validAmount(maxAttempts) && maxAttempts > 0 &&
        reserve(id, amount, project, maxAttempts);
    },
    beginAttempt(id, number) {
      if (typeof id !== 'string' || !validAmount(number) || number < 1) return false;
      return transaction(() => {
        const scope = plan.get(id);
        if (!scope || scope.used_attempts !== null || number > scope.max_attempts ||
            receiptTotals.get(id).count !== BigInt(number - 1)) return false;
        startAttempt.run(id, number);
        return true;
      });
    },
    bindOpenRouterGeneration(job, number, generation) {
      if (typeof job !== 'string' || !validAmount(number) || number < 1 ||
          !isOpenRouterGeneration(generation)) return false;
      return transaction(() => {
        const previous = findGeneration.get(job,number);
        if (previous) return previous.id === generation.id && previous.model === generation.model;
        const attempt = findReceipt.get(job,number);
        if (!attempt || attempt.reference !== null || findReference.get(`openrouter:${generation.id}`)) return false;
        return bindGeneration.run(job,number,generation.id,generation.model).changes === 1;
      });
    },
    openRouterGeneration(job, number) {
      if (typeof job !== 'string' || !validAmount(number) || number < 1) return null;
      const generation = findGeneration.get(job,number);
      return generation ? {id:generation.id,model:generation.model} : null;
    },
    openRouterReceipt(job, number) {
      if (typeof job !== 'string' || !validAmount(number) || number < 1) return null;
      const generation = findGeneration.get(job,number);
      if (generation?.reported_usd == null) return null;
      return {reference:`openrouter:${generation.id}`, currency:'USD',unit:'cent',
        reportedUsd:generation.reported_usd,budgetChargeCents:findReceipt.get(job,number).actual};
    },
    listUnsettledAttempts({after,limit=100} = {}) {
      if (!validAmount(limit) || limit < 1 || limit > 100 ||
          (after !== undefined && (typeof after?.job !== 'string' || !after.job ||
            !validAmount(after.number) || after.number < 1))) throw Error('INVALID_ATTEMPT_PAGE');
      return pendingAttempts.all(after?.job ?? '',after?.number ?? 0,limit).map(row=>({
        ...row, status:row.generationId ? 'awaiting_receipt' : 'awaiting_generation'
      }));
    },
    recordAttempt(id, number, reference, actual, reportedUsd = null) {
      if (typeof id !== 'string' || !validAmount(number) || number < 1 ||
          typeof reference !== 'string' || !/^[a-zA-Z0-9._:/-]{1,160}$/.test(reference) ||
          !validAmount(actual)) return false;
      return transaction(() => {
        const scope = plan.get(id);
        if (!scope || number > scope.max_attempts) return false;
        const previous = findReceipt.get(id, number);
        if (!previous) return false;
        const generation = findGeneration.get(id,number);
        if (generation) {
          if (budgetCurrency?.currency !== 'USD' || budgetCurrency.unit !== 'cent' ||
              reference !== `openrouter:${generation.id}` || openRouterBudgetCents(reportedUsd) !== actual ||
              (generation.reported_usd !== null && generation.reported_usd !== reportedUsd)) return false;
        } else if (reference.startsWith('openrouter:') || reportedUsd !== null) return false;
        if (previous.reference !== null) {
          if (previous.reference !== reference || previous.actual !== actual) return false;
        } else {
          if (scope.used_attempts !== null || findReference.get(reference) ||
              receiptTotals.get(id).total + BigInt(actual) > BigInt(Number.MAX_SAFE_INTEGER)) return false;
          writeReceipt.run(reference, actual, id, number);
        }
        if (generation?.reported_usd === null) writeReportedUsd.run(reportedUsd,id,number);
        return true;
      });
    },
    settleAttempts(id, usedAttempts) {
      if (typeof id !== 'string' || !validAmount(usedAttempts)) return null;
      return transaction(() => {
        const scope = plan.get(id);
        if (!scope || usedAttempts > scope.max_attempts ||
            (scope.used_attempts !== null && scope.used_attempts !== usedAttempts)) return null;
        const {count,confirmed,total} = receiptTotals.get(id);
        if (count !== BigInt(usedAttempts) || confirmed !== count) return null;
        const {amount} = find.get(id);
        const actual = Number(total);
        if (scope.used_attempts === null) {
          settled.run(actual, id);
          closePlan.run(usedAttempts, id);
        }
        return {reserved:amount, actual, overrun:actual > amount};
      });
    },
    markUncertain(id) {
      return typeof id === 'string' && !!id && uncertain.run(id).changes === 1;
    },
    settle,
    close() { db.close(); }
  };
}
