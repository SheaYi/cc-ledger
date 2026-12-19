/**
 * 净资产口径单测（docs/03 §1.2 不变量 A / §10.1 指标定义）
 *
 * 回归背景：负债账户余额**自带负号** —— 信用卡欠款 2680 元存成 −268000 分，
 * 所以 `liabilityTotal` 是负数。旧实现却写成 `assetTotal - liabilityTotal`，
 * 负负得正，等于把负债**加**到资产上：资产 −100、负债 −50 时本应 −150，
 * 旧式给 −50；资产 +100、负债 −50 时本应 +50，旧式给 +150。
 *
 * 正确口径是「有符号余额求和」`assetTotal + liabilityTotal`，
 * 等价于文档的「总资产 − |总负债|」，也等价于 §1.2「ΣΔ(普通账户) = 净资产变化」。
 *
 * 用内存 SQLite + drizzle 直接跑产品函数 totals()/netWorth()，不复制 SQL 到测试里。
 */
import { describe, expect, it, beforeAll, afterAll, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from '../src/db/schema.js';
import { totals, netWorth } from '../src/modules/accounts/service.js';
import type { AppCtx } from '../src/context.js';

const raw = new Database(':memory:');
raw.pragma('foreign_keys = OFF');
const db = drizzle(raw, { schema });
const ctx = { db, dbHandle: { raw } } as unknown as AppCtx;

const LEDGER = 'ldg_nw';

/** 只建 totals()/ledgerDeltas() 真正读到的列，其余用 DEFAULT 兜底 */
beforeAll(() => {
  raw.exec(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      ledger_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      kind TEXT NOT NULL,
      opening_balance INTEGER NOT NULL DEFAULT 0,
      opening_date TEXT NOT NULL,
      credit_limit INTEGER,
      billing_day INTEGER,
      due_day INTEGER,
      include_in_total INTEGER NOT NULL DEFAULT 1,
      icon TEXT,
      note TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_default INTEGER NOT NULL DEFAULT 0,
      last_reconciled_at TEXT,
      last_reconciled_balance INTEGER,
      locked_before_date TEXT,
      archived_at TEXT
    );
    CREATE TABLE transactions (
      id TEXT PRIMARY KEY,
      ledger_id TEXT NOT NULL,
      record_type TEXT NOT NULL,
      account_id TEXT,
      to_account_id TEXT,
      account_delta INTEGER,
      to_account_delta INTEGER,
      fee INTEGER NOT NULL DEFAULT 0,
      tx_date TEXT NOT NULL,
      deleted_at TEXT
    );
  `);
});

afterAll(() => raw.close());
beforeEach(() => raw.exec('DELETE FROM transactions; DELETE FROM accounts;'));

let seq = 0;
function acct(f: {
  id: string;
  balance: number;
  kind?: 'asset' | 'liability' | 'virtual';
  type?: string;
  include?: boolean;
  archived?: boolean;
  openingDate?: string;
}) {
  raw.prepare(
    `INSERT INTO accounts
       (id, ledger_id, group_id, name, type, kind, opening_balance, opening_date,
        include_in_total, archived_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    f.id,
    LEDGER,
    'grp_test',
    f.id,
    f.type ?? 'cash',
    f.kind ?? 'asset',
    f.balance,
    f.openingDate ?? '2026-01-01',
    f.include === false ? 0 : 1,
    f.archived ? '2026-10-01T00:00:00Z' : null,
  );
}

function tx(accountId: string, delta: number, opts: { date?: string; deleted?: boolean } = {}) {
  raw.prepare(
    `INSERT INTO transactions
       (id, ledger_id, record_type, account_id, account_delta, fee, tx_date, deleted_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    `tx_${++seq}`,
    LEDGER,
    'expense',
    accountId,
    delta,
    0,
    opts.date ?? '2026-10-15',
    opts.deleted ? '2026-10-20T00:00:00Z' : null,
  );
}

describe('净资产 = Σ(计入统计的普通账户有符号余额)', () => {
  it('资产正 + 负债负 → 负债余额自带负号，直接求和即「总资产 − |总负债|」', () => {
    acct({ id: 'a1', balance: 500000 }); // +5000.00
    acct({ id: 'l1', kind: 'liability', balance: -200000 }); // −2000.00
    const t = totals(ctx, LEDGER);
    expect(t.assetTotal).toBe(500000);
    expect(t.liabilityTotal).toBe(-200000);
    expect(t.netWorth).toBe(300000); // 旧式会给 700000
  });

  it('资产为负 + 负债为负 → 净资产等于两个负数之和（用户报的场景）', () => {
    acct({ id: 'a1', balance: -10000 }); // 透支 −100.00
    acct({ id: 'l1', kind: 'liability', balance: -5000 }); // 欠款 −50.00
    const t = totals(ctx, LEDGER);
    expect(t.netWorth).toBe(-15000);
    expect(t.netWorth).toBe(t.assetTotal + t.liabilityTotal);
    expect(t.netWorth).not.toBe(t.assetTotal - t.liabilityTotal); // 旧式 −5000
  });

  it('只有负债账户 → 净资产为负且等于负债余额', () => {
    acct({ id: 'l1', kind: 'liability', balance: -268000 });
    const t = totals(ctx, LEDGER);
    expect(t.assetTotal).toBe(0);
    expect(t.netWorth).toBe(-268000);
  });

  it('负债余额为正（信用卡溢缴 / 多还）也按有符号求和，不做 abs', () => {
    acct({ id: 'a1', balance: 100000 });
    acct({ id: 'l1', kind: 'liability', balance: 5000 });
    expect(totals(ctx, LEDGER).netWorth).toBe(105000);
  });

  it('虚拟台账 / 不计入统计 / 已归档账户都不进净资产', () => {
    acct({ id: 'a1', balance: 100000 });
    acct({ id: 'l1', kind: 'liability', balance: -30000 });
    acct({ id: 'v1', kind: 'virtual', type: 'fee', balance: -999999 });
    acct({ id: 'a2', balance: 999999, include: false });
    acct({ id: 'a3', balance: 999999, archived: true });
    expect(totals(ctx, LEDGER).netWorth).toBe(70000);
  });

  it('交易 Δ 让负债更负时净资产同步减少（§1.2 不变量 A 的存量形式）', () => {
    acct({ id: 'a1', balance: 100000 });
    acct({ id: 'l1', kind: 'liability', balance: -200000 });
    expect(totals(ctx, LEDGER).netWorth).toBe(-100000);
    tx('l1', -30000);
    expect(totals(ctx, LEDGER).netWorth).toBe(-130000);
  });

  it('软删除的账单不参与 Δ', () => {
    acct({ id: 'a1', balance: 100000 });
    tx('a1', -40000, { deleted: true });
    expect(totals(ctx, LEDGER).netWorth).toBe(100000);
  });

  it('netWorth() 便捷函数与 totals().netWorth 同源', () => {
    acct({ id: 'a1', balance: -8000 });
    acct({ id: 'l1', kind: 'liability', balance: -2000 });
    expect(netWorth(ctx, LEDGER)).toBe(totals(ctx, LEDGER).netWorth);
    expect(netWorth(ctx, LEDGER)).toBe(-10000);
  });

  it('asOf 早于开户日的账户仍不计入（既有边界不被破坏）', () => {
    acct({ id: 'a1', balance: 100000, openingDate: '2026-06-01' });
    expect(totals(ctx, LEDGER, '2026-05-31').assetTotal).toBe(0);
    expect(totals(ctx, LEDGER, '2026-06-30').assetTotal).toBe(100000);
  });
});
