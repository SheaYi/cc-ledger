/**
 * 净资产 HTTP 集成（真实 app + 临时 DB + 全量迁移）。
 *
 * 单测 tests/net-worth.test.ts 锁的是 totals() 的**符号**，这一层锁的是
 * 「分 → 元字符串」序列化链路、两个 summary 端点、以及净资产趋势的快照重算：
 *   · 负债账户余额自带负号，资产合计与负债合计都为负时，
 *     净资产必须等于两个负数之和；
 *   · 历史快照里按旧公式写入的 net_worth 脏值，趋势接口必须重算覆盖，
 *     不能让历史月份和当月显示两套口径。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Env } from '../src/config/env.js';
import { openDatabase, type DbHandle } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { createScheduler } from '../src/scheduler/index.js';
import { buildApp } from '../src/app.js';

/** 元字符串 → 整数分，避开浮点误差 */
const cents = (v: string) => Math.round(Number(v) * 100);

describe('净资产口径 HTTP 集成（docs/03 §10.1）', () => {
  let app: FastifyInstance;
  let dbHandle: DbHandle;
  let tmpDir: string;
  let token = '';
  let B = '';
  let ledgerId = '';
  let ipSeq = 0;

  const env: Env = {
    NODE_ENV: 'test',
    PORT: 0,
    HOST: '127.0.0.1',
    TZ: 'Asia/Shanghai',
    DATA_DIR: '',
    DB_PATH: '',
    UPLOAD_DIR: '',
    BACKUP_DIR: '',
    JWT_SECRET: 'test-secret-at-least-16-chars-long-000',
    JWT_ACCESS_EXPIRES: '15m',
    JWT_REFRESH_EXPIRES: '30d',
    JWT_REFRESH_EXPIRES_MOBILE: '90d',
    PUBLIC_BASE_URL: 'http://ledger.test',
    RATE_LIMIT_LOGIN_MAX: 100,
    RATE_LIMIT_REGISTER_MAX: 100,
    LOG_LEVEL: 'silent',
    ENABLE_SCHEDULER: false,
    BACKUP_ENABLED: false,
    BACKUP_RETENTION_DAYS: 14,
    APP_VERSION: '1.0.0',
  };

  async function hit(method: string, url: string, payload?: unknown) {
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: {
        'x-forwarded-for': `198.51.100.${++ipSeq}`,
        authorization: `Bearer ${token}`,
      },
      ...(payload !== undefined ? { payload: payload as object } : {}),
    });
    if (res.statusCode >= 400) {
      throw new Error(`${method} ${url} → ${res.statusCode}: ${res.body.slice(0, 400)}`);
    }
    return res.json().data;
  }

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ledger-networth-'));
    env.DATA_DIR = tmpDir;
    env.DB_PATH = path.join(tmpDir, 'test.db');
    env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
    env.BACKUP_DIR = path.join(tmpDir, 'backups');

    dbHandle = openDatabase(env.DB_PATH);
    runMigrations(dbHandle);
    app = await buildApp({
      env,
      dbHandle,
      scheduler: createScheduler(dbHandle, env),
      publicDir: path.join(tmpDir, 'no-such-public-dir'),
      startedAt: Date.now(),
    });
    await app.ready();

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { 'x-forwarded-for': '203.0.113.77' },
      payload: { username: 'u_networth', password: 'Str0ngPass!2026', nickname: '净资产口径' },
    });
    expect(reg.statusCode).toBe(201);
    token = reg.json().data.accessToken;

    const led = await hit('POST', '/ledgers', { name: '净资产口径账本', currency: 'CNY' });
    ledgerId = led.id;
    B = `/ledgers/${ledgerId}`;

    const groups: any[] = await hit('GET', `${B}/account-groups`);
    const groupId = groups[0].id;

    /** 让「资产合计」精确落在 −100.00：不假设新账本没有预置资产账户 */
    const base = await hit('GET', `${B}/accounts/summary`);
    const openAsset = -(Number(base.assetTotal) + 100);
    await hit('POST', `${B}/accounts`, {
      groupId,
      name: '净资产透支卡',
      type: 'debit_card',
      openingBalance: openAsset.toFixed(2),
    });
    /** 负债账户余额自带负号：欠款 50 元存成 −5000 分 */
    await hit('POST', `${B}/accounts`, {
      groupId,
      name: '净资产信用卡',
      type: 'credit_card',
      openingBalance: '-50.00',
    });
  });

  afterAll(async () => {
    await app?.close();
    dbHandle?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('accounts/summary：资产为负 + 负债为负 → 净资产 = 两个负数之和', async () => {
    const s = await hit('GET', `${B}/accounts/summary`);
    expect(s.assetTotal).toBe('-100.00');
    expect(s.liabilityTotal).toBe('-50.00');
    expect(s.netWorth).toBe('-150.00');
    expect(cents(s.netWorth)).toBe(cents(s.assetTotal) + cents(s.liabilityTotal));
    // 旧实现 assetTotal − liabilityTotal 会给 −50.00
    expect(cents(s.netWorth)).not.toBe(cents(s.assetTotal) - cents(s.liabilityTotal));
  });

  it('stats/summary 与 accounts/summary 的净资产口径一致', async () => {
    const st = await hit('GET', `${B}/stats/summary`);
    const s = await hit('GET', `${B}/accounts/summary`);
    expect(st.totalAssets).toBe(s.assetTotal);
    expect(st.totalLiabilities).toBe(s.liabilityTotal);
    expect(st.netAssets).toBe(s.netWorth);
    expect(cents(st.netAssets)).toBe(cents(st.totalAssets) + cents(st.totalLiabilities));
  });

  it('净资产趋势：历史快照的旧公式脏值被 asset + liability 重算覆盖', async () => {
    const now = new Date();
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const snapshotDate = `${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, '0')}-${String(lastDay.getDate()).padStart(2, '0')}`;

    const snap = await hit('POST', `${B}/stats/net-worth/snapshots`, { snapshotDate });
    expect(snap.netWorth).toBe('-150.00');

    /** 手动把库里的 net_worth 改成旧公式「资产 − 负债」写出来的脏值 */
    const dirty = cents('-100.00') - cents('-50.00'); // −5000 分
    dbHandle.raw
      .prepare('UPDATE net_worth_snapshots SET net_worth = ? WHERE ledger_id = ? AND snapshot_date = ?')
      .run(dirty, ledgerId, snapshotDate);
    expect(cents(snap.netWorth)).not.toBe(dirty);

    const series: any[] = await hit('GET', `${B}/stats/net-worth?limit=1`);
    const row = series[series.length - 1];
    expect(row).toBeTruthy();
    expect(row.netWorth).toBe('-150.00');
    expect(cents(row.netWorth)).toBe(cents(row.assetTotal) + cents(row.liabilityTotal));
  });
});
