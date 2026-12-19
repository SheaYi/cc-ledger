/**
 * 健壮性回归冒烟（docs/17 · 代码健壮性审计报告）。
 * 覆盖修复项：**非法金额 500→400**、**列表 query 校验**、**账户余额表 N+1**、
 * **备份可观测性**、**进程级兜底**。
 *
 * 与其余 smoke 不同：本脚本用 `app.inject()` 在进程内起 Fastify，不需要 3000 端口的服务，
 * 也不监听端口（`scheduler` 用 stub），因此可直接离线跑。
 *
 * 用法：node scripts/smoke-robustness.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadEnv } from '../src/config/env.ts';
import { openDatabase } from '../src/db/client.ts';
import { buildApp } from '../src/app.ts';
import { accountsBalance } from '../src/modules/stats/advanced.ts';
import { balanceView } from '../src/modules/accounts/service.ts';
import { backupDatabase } from '../src/scheduler/index.ts';
import { formatCents, nowIso } from '../src/utils/money.ts';

let pass = 0, fail = 0;
const failures = [];
function check(name, ok, extra = '') {
  if (ok) { pass += 1; console.log(`  ✅ ${name}${extra ? '  ' + extra : ''}`); }
  else { fail += 1; failures.push(name); console.log(`  ❌ ${name}${extra ? '  ' + extra : ''}`); }
}
const H = (token) => ({ Authorization: `Bearer ${token}` });
const body = async (res) => { try { return JSON.parse(res.body); } catch { return null; } };

async function withApp(fn) {
  const env = loadEnv();
  const dbHandle = openDatabase(env.DB_PATH);
  const scheduler = { start() {}, stop() {}, isRunning() { return false; }, nextRun() { return null; }, tasks: [] };
  const app = await buildApp({ env, dbHandle, scheduler, publicDir: path.resolve('public'), startedAt: Date.now() });
  try { return await fn(app, dbHandle, env); }
  finally { await app.close(); dbHandle.close(); }
}

/** 自建隔离数据：不依赖手机端 seed 缓存（accessToken 只有 15 分钟） */
async function prepare(app) {
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`;
  const reg = await body(await app.inject({
    method: 'POST', url: '/api/v1/auth/register',
    headers: { 'x-forwarded-for': ip },
    payload: { username: 'rb' + Date.now().toString(36), nickname: '健壮性冒烟', password: 'Robust!2026x', platform: 'web' },
  }));
  const headers = H(reg.data.accessToken);
  const ledgers = (await body(await app.inject({ method: 'GET', url: '/api/v1/ledgers', headers }))).data;
  const ledgerId = (ledgers.items ?? ledgers)[0].id;
  const L = `/api/v1/ledgers/${encodeURIComponent(ledgerId)}`;
  let groups = (await body(await app.inject({ method: 'GET', url: `${L}/account-groups`, headers }))).data;
  groups = groups.items ?? groups;
  const grp = groups[0] ?? (await body(await app.inject({
    method: 'POST', url: `${L}/account-groups`, headers, payload: { name: '现金', kind: 'asset' },
  }))).data;
  const acc = (await body(await app.inject({
    method: 'POST', url: `${L}/accounts`, headers,
    payload: { groupId: grp.id, name: '冒烟现金', type: 'cash', openingBalance: '100' },
  }))).data;
  return { headers, L, acc, grp };
}

await withApp(async (app, dbHandle, env) => {
  const { headers, L, acc, grp } = await prepare(app);

  /* ============ 1. 非法金额：500 → 400 + 字段级 details ============ */
  console.log('\n— 1. 金额格式（P1-1）');
  const amountCases = [
    ['GET', `${L}/accounts/${encodeURIComponent(acc.id)}/recon-statement?statementBalance=abc`, null, 'statementBalance'],
    ['GET', `${L}/accounts/${encodeURIComponent(acc.id)}/recon-statement?statementBalance=12.345`, null, 'statementBalance'],
    ['GET', `${L}/missing-receipts?minAmount=abc`, null, 'minAmount'],
    ['GET', `${L}/missing-receipts?minAmount=1e999`, null, 'minAmount'],
    ['POST', `${L}/accounts`, { groupId: grp.id, name: 'bad-amt', type: 'cash', openingBalance: 'abc' }, 'openingBalance'],
    ['POST', `${L}/accounts/${encodeURIComponent(acc.id)}/reconcile`, { actualBalance: 'abc' }, 'actualBalance'],
  ];
  for (const [method, url, payload, field] of amountCases) {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    const j = await body(res);
    check(`${method} ${field}=非法 → 400`, res.statusCode === 400 && j?.error?.code === 'VALIDATION_ERROR' && j?.error?.details?.[0]?.field === field,
      `status=${res.statusCode} field=${j?.error?.details?.[0]?.field ?? '-'}`);
  }
  const okCases = [
    ['GET', `${L}/accounts/${encodeURIComponent(acc.id)}/recon-statement?statementBalance=100.00`],
    ['GET', `${L}/missing-receipts`],
  ];
  for (const [method, url] of okCases) {
    const res = await app.inject({ method, url, headers });
    check(`合法金额仍 200（${url.includes('recon-statement') ? '调节表' : '缺凭证'}）`, res.statusCode === 200, `status=${res.statusCode}`);
  }

  /* ============ 2. 交易列表 query 校验（P2-1） ============ */
  console.log('\n— 2. 列表查询参数（P2-1）');
  const TX = `${L}/transactions`;
  const queryCases = [
    ['?page=abc', 'page'],
    ['?pageSize=abc', 'pageSize'],
    ['?minAmount=abc', 'minAmount'],
    ['?maxAmount=12.345', 'maxAmount'],
    ['?dateFrom=bad-date', 'dateFrom'],
    ['?page=0', 'page'],
  ];
  for (const [q, field] of queryCases) {
    const res = await app.inject({ method: 'GET', url: TX + q, headers });
    const j = await body(res);
    check(`${q} → 400 + ${field}`, res.statusCode === 400 && j?.error?.details?.[0]?.field === field, `status=${res.statusCode}`);
  }
  for (const [q, label] of [['?pageSize=5', '合法分页'], ['?limit=5', 'limit 别名'], ['?page=99999999', '超大页码保持 200'], ['?pageSize=200&sort=-amount', '排序白名单']]) {
    const res = await app.inject({ method: 'GET', url: TX + q, headers });
    check(`${label} → 200`, res.statusCode === 200, `status=${res.statusCode}`);
  }
  const rFalse = await body(await app.inject({ method: 'GET', url: TX + '?includeDeleted=false&pageSize=200', headers }));
  const rTrash = await body(await app.inject({ method: 'GET', url: TX + '?includeDeleted=true&pageSize=200', headers }));
  check("includeDeleted='false' 不被当作 true", rFalse.meta.total <= rTrash.meta.total, `${rFalse.meta.total} <= ${rTrash.meta.total}`);

  /* ============ 3. 账户期末余额表无 N+1（P1-2） ============ */
  console.log('\n— 3. 报表聚合（P1-2）');
  const ctx = { env, dbHandle, db: dbHandle.db, startedAt: Date.now() };
  const target = dbHandle.raw.prepare(`select ledger_id as id, count(*) c from accounts where kind != 'virtual' and archived_at is null group by ledger_id order by c desc limit 1`).get();
  if (target) {
    let unions = 0;
    const raw = dbHandle.raw;
    const orig = raw.prepare.bind(raw);
    raw.prepare = (sql) => { if (String(sql).includes('UNION ALL')) unions += 1; return orig(sql); };
    const nowRows = accountsBalance(ctx, target.id, '2026-12-01', '2026-12-31');
    raw.prepare = orig;
    check('单次报表 UNION 聚合次数 = 2（与账户数无关）', unions === 2, `${unions} 次 / ${target.c} 个账户`);
    // 与逐账户 balanceView 的旧算法逐字段对比
    const dayBefore = new Date(Date.parse('2026-12-01T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    const accRows = dbHandle.raw.prepare('select * from accounts where ledger_id=? and kind != ? and archived_at is null').all(target.id, 'virtual');
    const oldRows = accRows.map((a) => {
      const opening = Math.round(Number(balanceView(ctx, target.id, a.id, dayBefore).balance) * 100);
      const closing = Math.round(Number(balanceView(ctx, target.id, a.id, '2026-12-31').balance) * 100);
      return { accountId: a.id, name: a.name, type: a.type, kind: a.kind, opening: formatCents(opening), closing: formatCents(closing), net: formatCents(closing - opening), trend: closing > opening ? 'up' : closing < opening ? 'down' : 'flat' };
    }).sort((a, b) => Math.abs(Number(b.closing)) - Math.abs(Number(a.closing)));
    check('新旧算法输出逐字段一致', JSON.stringify(nowRows) === JSON.stringify(oldRows), `${nowRows.length} 行`);
  } else check('存在可比对的账本', false);

  /* ============ 4. 备份耗时 / 磁盘检查（P2-3） ============ */
  console.log('\n— 4. 备份可观测性（P2-3）');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ledger-backup-'));
  const miniPath = path.join(tmp, 'mini.db');
  const backupDir = path.join(tmp, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const mini = openDatabase(miniPath);
  mini.raw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
  const ins = mini.raw.prepare('INSERT INTO t (v) VALUES (?)');
  mini.raw.transaction(() => { for (let i = 0; i < 500; i++) ins.run('x'.repeat(40)); })();
  const benv = { ...env, DB_PATH: miniPath, BACKUP_DIR: backupDir, BACKUP_ENABLED: true, BACKUP_RETENTION_DAYS: 14 };
  const logs = [];
  const r = backupDatabase(mini, benv, (msg, extra) => logs.push({ msg, ...extra }));
  check('备份成功且记录耗时/体积/余量', r.status === 'ok' && Number.isFinite(r.durationMs) && r.dbBytes > 0 && r.backupBytes > 0 && r.freeBytes > 0);
  check('完成日志带 durationMs / backupBytes', logs[0]?.msg === '数据库备份完成' && typeof logs[0]?.durationMs === 'number' && logs[0]?.backupBytes > 0);
  if (r.status === 'ok') {
    const b = openDatabase(r.file);
    check('备份产物 integrity_check = ok', String(b.raw.pragma('integrity_check', { simple: true })) === 'ok');
    check('备份产物行数一致', b.raw.prepare('SELECT COUNT(*) c FROM t').get().c === 500);
    b.close();
  }
  const origStatfs = fs.statfsSync;
  fs.statfsSync = () => ({ bavail: 1, bsize: 1 });
  const skipped = backupDatabase(mini, benv, () => {});
  fs.statfsSync = origStatfs;
  check('磁盘不足 → 跳过且不写副本', skipped.status === 'skipped' && skipped.requiredBytes > skipped.freeBytes);
  mini.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  /* ============ 5. 清空回收站批量化（P2-2） ============ */
  console.log('\n— 5. 回收站批量清理（P2-2）');
  const cats = (await body(await app.inject({ method: 'GET', url: `${L}/categories?recordType=expense`, headers }))).data;
  const parent = cats.find((c) => (c.children ?? []).length > 0) ?? cats[0];
  const catId = (parent.children ?? [parent])[0].id;
  const today = new Date().toLocaleDateString('sv-SE');
  const mk = async (name) => (await body(await app.inject({
    method: 'POST', url: `${L}/transactions`, headers,
    payload: { recordType: 'expense', accountId: acc.id, categoryId: catId, amount: '10.00', txDate: today, name },
  }))).data.id;
  const [tOld, tAtt, tOk] = [await mk('超期未清'), await mk('带附件跳过'), await mk('可清')];
  for (const id of [tOld, tAtt, tOk]) {
    await app.inject({ method: 'DELETE', url: `${L}/transactions/${encodeURIComponent(id)}`, headers });
  }
  dbHandle.raw.prepare('UPDATE transactions SET deleted_at = ? WHERE id = ?').run(nowIso(new Date(Date.now() - 40 * 86400000)), tOld);
  const me = (await body(await app.inject({ method: 'GET', url: '/api/v1/users/me', headers }))).data;
  const ledgerId = decodeURIComponent(L.split('/').pop());
  dbHandle.raw.prepare('INSERT INTO attachments (id, ledger_id, transaction_id, file_path, file_name, mime_type, size_bytes, uploader_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('att_robust_' + Date.now(), ledgerId, tAtt, 'x/a.txt', 'a.txt', 'text/plain', 1, me.id, nowIso());
  const logCount = () => dbHandle.raw.prepare('SELECT COUNT(*) c FROM ledger_logs WHERE ledger_id = ?').get(ledgerId).c;
  const before = logCount();
  const res = await app.inject({ method: 'DELETE', url: `${L}/transactions/trash`, headers });
  const after = logCount();
  const exists = (id) => dbHandle.raw.prepare('SELECT COUNT(*) c FROM transactions WHERE id = ?').get(id).c;
  const lastLog = dbHandle.raw.prepare('SELECT summary FROM ledger_logs WHERE ledger_id = ? ORDER BY created_at DESC LIMIT 1').get(ledgerId);
  check('清空回收站返回 204', res.statusCode === 204, `status=${res.statusCode}`);
  check('可清记录被删除', exists(tOk) === 0);
  check('超期记录保留（交定时任务）', exists(tOld) === 1);
  check('带附件记录被跳过', exists(tAtt) === 1);
  check('只写 1 条汇总审计', after - before === 1, `新增 ${after - before} 条`);
  check('审计文案含清空回收站', String(lastLog?.summary ?? '').includes('清空回收站'), lastLog?.summary ?? '');
});

/* ============ 6. 进程级兜底（P2-4，子进程隔离） ============ */
console.log('\n— 6. 进程兜底（P2-4）');
const guardChild = (code) => spawnSync(process.execPath, ['--import', 'tsx', '-e', code], { cwd: process.cwd(), encoding: 'utf8', timeout: 15000 });
const rej = guardChild("import('./src/utils/process-guards.ts').then(m => { m.registerProcessGuards(); void Promise.reject(new Error('probe-unhandled')); setTimeout(() => console.log('STILL_ALIVE'), 100); });");
check('unhandledRejection 写结构化日志且进程存活', rej.stderr.includes('unhandledRejection') && rej.stderr.includes('probe-unhandled') && rej.stdout.includes('STILL_ALIVE'));
const unc = guardChild("import('./src/utils/process-guards.ts').then(m => { m.registerProcessGuards(); setTimeout(() => { throw new Error('probe-uncaught'); }, 20); });");
check('uncaughtException 写日志并 exit(1)', unc.stderr.includes('uncaughtException') && unc.stderr.includes('probe-uncaught') && unc.status === 1);

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) { console.log('失败项：'); for (const f of failures) console.log('  - ' + f); process.exit(1); }
