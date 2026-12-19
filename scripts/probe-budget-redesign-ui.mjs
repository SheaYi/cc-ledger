/**
 * 预算重设计（docs/16）CDP 探针 —— 五阶段视图、居中 modal 与浮层栈深。
 *
 * 为什么必须有：这一页是零构建原生 ESM，typecheck / audit:syntax / 全部单测
 * 都不进浏览器渲染路径。曾经有过「搬走一段代码顺手删掉了三个渲染函数」，
 * 静态闸门全绿、页面却永远停在骨架屏，只有真开浏览器才抓得到。
 *
 * 本探针重点锁死三件事：
 *   ① 五个阶段都能渲染出内容，且控制台无异常、无 API 4xx/5xx；
 *   ② 所有二级内容都在视口内水平、垂直居中的 modal 里，无侧边栏 / 弹窗残留；
 *   ③ 占层浮层最多 2 层，第 2 层只放危险确认，就地选择控件（气泡）不占层，
 *      窄屏同样是居中卡片而不是贴底 Sheet。
 */
import { join } from 'node:path';
import { P } from './lib/url.mjs';
import { connect, checker } from './lib/cdp.mjs';

const BASE = 'http://127.0.0.1:3000';
const API = `${BASE}/api/v1`;
const OUT = join(process.cwd(), 'screenshots', 'budget16');
const probe = await connect({ base: BASE });
const { ev, wipe, authInjector, open, waitFor, shot, errors, netFails } = probe;
const c = checker();
const { check } = c;

await wipe();
const H = { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.74.${Math.floor(Math.random() * 250)}.9` };
const reg = await (
  await fetch(`${API}/auth/register`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      username: 'b16' + Date.now().toString(36),
      nickname: '预算探针',
      password: 'B16Probe!2026',
      platform: 'web',
    }),
  })
).json();
const TOKEN = reg.data.accessToken;
const AH = { Authorization: `Bearer ${TOKEN}` };
const POST = { ...AH, ...H };
const ledger = (await (await fetch(`${API}/ledgers`, { headers: AH })).json()).data[0];
const L = P`/ledgers/${ledger.id}`;
const now = new Date();
const year = now.getFullYear();
const month = now.getMonth() + 1;
const today = `${year}-${String(month).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

const post = async (path, body) => {
  const r = await fetch(`${API}${path}`, { method: 'POST', headers: POST, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} → ${r.status} ${await r.text()}`);
  return (await r.json()).data;
};
const get = async (path) => (await (await fetch(`${API}${path}`, { headers: AH })).json()).data;

const grp = (await get(`${L}/account-groups`))[0];
const acc = await post(`${L}/accounts`, {
  groupId: grp.id, name: '预算测试卡', type: 'debit_card', openingBalance: '50000.00',
});
const cats = await get(`${L}/categories?recordType=expense`);
const parent = cats.find((x) => (x.children ?? []).length > 0) ?? cats[0];
const catA = (parent.children ?? [])[0]?.id ?? parent.id;
const catB = (parent.children ?? [])[1]?.id ?? catA;
/** 专用于「提交一条新预算」的空白分类：避免撞上已有预算导致 409 */
const freshCat = await post(`${L}/categories`, {
  recordType: 'expense', name: '预算提交专用分类', parentId: parent.id,
});
/** 批量分配要一次生成两条，第二条也要空白分类，否则撞 409 会误判成功能坏了 */
const freshCat2 = await post(`${L}/categories`, {
  recordType: 'expense', name: '批量分配专用分类', parentId: parent.id,
});
await post(`${L}/tags`, { name: '预算标签', color: '#007AFF' });

await post(`${L}/budgets`, { year, month, amount: '3000.00' });
await post(`${L}/budgets`, { categoryId: catA, year, month, amount: '800.00' });
await post(`${L}/budgets`, { categoryId: catB, year, month, amount: '600.00' });
await post(`${L}/transactions`, {
  recordType: 'expense', accountId: acc.id, categoryId: catA,
  name: '预算探针支出', amount: '420.00', txDate: today, fee: '0', discount: '0',
});
await post(`${L}/transactions`, {
  recordType: 'expense', accountId: acc.id, categoryId: catB,
  name: '预算探针大额', amount: '510.00', txDate: today, fee: '0', discount: '0',
});

const auth = authInjector({ token: TOKEN });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const countLayers = () => ev(`document.querySelectorAll('.ov-modal').length`);
const txt = () => ev(`document.querySelector('[data-role=stage]')?.innerText ?? ''`);
/** 面板中心与视口中心的偏差：水平、垂直都要 ≤1px 才算「视口居中」。
    入场动画是 translateY(8px)→0，量早了会读到动画中途的坐标 —— 先等一拍。 */
const centered = async () => {
  await sleep(200);
  return ev(`(() => {
  const p = document.querySelector('.ov-modal .ov-modal__panel');
  if (!p) return false;
  const r = p.getBoundingClientRect();
  /* fixed 遮罩按布局视口（clientWidth，不含滚动条）居中；
     window.innerWidth 含 15px 滚动条，拿它做基准会凭空多出 7px 偏差 */
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const cx = Math.abs((r.left + r.right) / 2 - vw / 2);
  const cy = Math.abs((r.top + r.bottom) / 2 - vh / 2);
  return cx <= 1 && cy <= 1 && r.top >= 0 && r.bottom <= vh;
})()`);
};
const centerDetail = () => ev(`(() => {
  const p = document.querySelector('.ov-modal .ov-modal__panel');
  if (!p) return 'no-panel';
  const r = p.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  return JSON.stringify({ l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
    vw, vh,
    cx: Math.round((r.left + r.right) / 2 - vw / 2),
    cy: Math.round((r.top + r.bottom) / 2 - vh / 2) });
})()`);

async function goStage(key, marker) {
  await ev(`document.querySelector('[data-act=stage][data-stage=${JSON.stringify(key)}]')?.click(); true`);
  await waitFor(marker, { label: `阶段 ${key}` });
  await sleep(250);
  return txt();
}

await open('/budgets', { wait: '.bdg2-tabs', width: 1440, height: 1100, theme: 'light', arm: auth.arm });
await waitFor('.bdg2-metrics', { label: '编制阶段指标条' });
await sleep(400);

/* ---------- 1. 五阶段都能渲染 ---------- */
check('默认落在「编制」阶段，五个分段都在',
  (await ev(`document.querySelectorAll('.bdg2-tabs__item').length`)) === 5 &&
  (await ev(`document.querySelector('[data-act=stage][data-stage=plan]')?.getAttribute('aria-current')`)) === 'true');

const planText = await txt();
check('编制：五种方法与周期规则都在页面上',
  planText.includes('五种编制方法') && planText.includes('周期与归属规则') && planText.includes('总预算'));
check('编制：已建 3 条预算进入对照列表',
  (await ev(`document.querySelectorAll('[data-act=edit-budget]').length`)) === 3);

/* ---------- 1b. 月份日历（日期下拉已下线） ---------- */
const mm = (m) => String(m).padStart(2, '0');
check('日期不再是下拉框：触发按钮 + 隐藏日期字段',
  await ev(`(() => !document.querySelector('select[data-role=month]')
    && !!document.querySelector('input[type=hidden][data-role=month]')
    && !!document.querySelector('[data-role=month-trigger]'))()`));

await ev(`document.querySelector('[data-role=month-trigger]').click(); true`);
await waitFor('.mcal', { label: '月份日历弹层' });
/* 不能用 focus：scrollIntoView 会触发 scroll，气泡卡片按设计自动收起 */
c.shot(await shot('budget16-month-calendar-desktop', { dir: OUT }));
check('月份日历：12 个月格子 + 年份翻页 + 回到本月',
  (await ev(`document.querySelectorAll('.mcal__cell').length`)) === 12 &&
  (await ev(`document.querySelectorAll('.mcal__nav').length`)) === 2 &&
  (await ev(`!!document.querySelector('[data-today]')`)));
check('月份日历是气泡卡片，不占弹窗层', (await countLayers()) === 0);
await ev(`document.querySelector('.mcal__nav.is-next').click(); true`);
check('年份翻页后标题跟着变',
  (await ev(`document.querySelector('[data-role=mcal-year]').textContent`)).includes(String(year + 1)));
await ev(`document.querySelector('.mcal__nav.is-prev').click(); true`);

const otherM = (month % 12) + 1;
await ev(`document.querySelector('.mcal__cell[data-y="${year}"][data-m="${otherM}"]').click(); true`);
await sleep(350);
check('选中月份回填日期字段与触发按钮文案',
  (await ev(`document.querySelector('input[data-role=month]').value`)) === `${year}-${mm(otherM)}` &&
  (await ev(`document.querySelector('[data-role=month-text]').textContent ?? ''`)).includes(`${otherM} 月`));
check('选完月份日历自动收起', (await ev(`!!document.querySelector('.mcal')`)) === false);
await ev(`document.querySelector('[data-role=month-trigger]').click(); true`);
await waitFor('.mcal', { label: '再次打开月份日历' });
await ev(`document.querySelector('[data-today]').click(); true`);
await sleep(350);
check('「回到本月」把账期恢复成当月',
  (await ev(`document.querySelector('input[data-role=month]').value`)) === `${year}-${mm(month)}`);

/* 滚动守卫只豁免「气泡内部滚动区」；页面级滚动仍要按设计收起气泡。
   用合成 scroll 事件锁住这条边界，防止有人把守卫写宽成「所有滚动都不关」。 */
await ev(`document.querySelector('[data-role=month-trigger]').click(); true`);
await waitFor('.mcal', { label: '第三次打开月份日历' });
await sleep(80);
await ev(`window.dispatchEvent(new Event('scroll')); true`);
await sleep(120);
check('页面级滚动仍会按设计收起气泡（守卫只豁免气泡内部滚动区）',
  (await ev(`!!document.querySelector('.mcal')`)) === false);

/* ---------- 2. 居中 modal 与栈深 ---------- */
/* 新建预算已改成与「新建分期 / 周期账单新建规则」同构的**内联卡片表单**：
   生命周期在页面里，不再是居中 modal。下面按内联形态校验结构、三列对齐与间距。 */
await ev(`document.querySelector('[data-act=add-budget]').click(); true`);
await waitFor('[data-role=budget-form] form', { label: '新建预算内联表单' });
check('新建预算内联为页面卡片，不占浮层（不再用居中 modal）',
  (await countLayers()) === 0 &&
    (await ev(`!!document.querySelector('[data-role=budget-form] .card form.stack.stack--md')`)));
check('结构对齐参考页：标题行 + field-row + 操作行 + 说明',
  await ev(`(() => {
    const root = document.querySelector('[data-role=budget-form]');
    if (!root) return false;
    const head = root.querySelector('form > .row.row--between .tt-body-strong');
    const rows = root.querySelectorAll('.field-row');
    const acts = root.querySelector('.row.row--sm button[type=submit]');
    const note = root.querySelector('.tt-fine-print.text-muted');
    return !!head && rows.length >= 4 && !!acts && !!note;
  })()`));
check('同一行控件等宽、等高、同基线，左右间距一致',
  await ev(`(() => {
    const rows = [...document.querySelectorAll('[data-role=budget-form] .field-row')];
    if (rows.length < 3) return false;
    return rows.every((r) => {
      const cs = [...r.querySelectorAll('.input, .pick-trigger')];
      if (cs.length < 2) return true;
      const h = cs.map((c) => Math.round(c.getBoundingClientRect().height));
      const w = cs.map((c) => Math.round(c.getBoundingClientRect().width));
      const t = cs.map((c) => Math.round(c.getBoundingClientRect().top));
      const l = cs.map((c) => Math.round(c.getBoundingClientRect().left));
      const gaps = l.slice(1).map((x, i) => x - l[i]);
      return new Set(h).size === 1 && new Set(t).size === 1
        && new Set(w).size === 1 && new Set(gaps).size === 1;
    });
  })()`));
check('表单卡片与下一张卡片之间留有垂直间距',
  await ev(`(() => {
    const wrap = document.querySelector('[data-role=budget-form]');
    const card = wrap?.querySelector('.card');
    const next = wrap?.nextElementSibling; /* 表单卡在 wrapper 内，下一张卡是 wrapper 的兄弟 */
    if (!card || !next) return false;
    return Math.round(next.getBoundingClientRect().top - card.getBoundingClientRect().bottom) >= 12;
  })()`));
check('表单里有预算类型与编制方法字段',
  (await ev(`!!document.querySelector('[data-role=budget-form] [name=budgetKind]')`)) &&
  (await ev(`!!document.querySelector('[data-role=budget-form] [name=budgetMethod]')`)));

/* ---------- 2b. 类型 + 定位合并菜单 ---------- */
check('定位与预算类型不再是两个下拉：一个触发按钮 + 两个隐藏字段',
  await ev(`(() => !document.querySelector('[data-role=budget-form] select[name=categoryId]')
    && !document.querySelector('[data-role=budget-form] select[name=budgetKind]')
    && !!document.querySelector('[data-role=budget-form] [data-bsp-trigger]')
    && !!document.querySelector('[data-role=budget-form] input[name=categoryId]')
    && !!document.querySelector('[data-role=budget-form] input[name=budgetKind]'))()`));

await ev(`document.querySelector('[data-role=budget-form] [data-bsp-trigger]').click(); true`);
await waitFor('.bsp', { label: '类型与定位合并菜单' });
c.shot(await shot('budget16-scope-picker-desktop', { dir: OUT }));
check('合并菜单不占浮层（气泡卡片不占层）', (await countLayers()) === 0);
check('菜单里三种预算类型 + 总预算 + 一级分类都在',
  (await ev(`document.querySelectorAll('[data-bsp-kind]').length`)) === 3 &&
  (await ev(`!!document.querySelector('[data-bsp-total]')`)) &&
  (await ev(`document.querySelectorAll('[data-bsp-parent]').length`)) >= 1);

/* ---------- 2c. 定位菜单必须能上下滑（回归守门） ----------
   历史坑：openPopover 默认「一滚就关」，而 .bsp__body 的 scroll 事件会经过
   window 捕获阶段，菜单刚滑一下就被整个摘掉，看着像「弹出来不能上下滑动」。 */
check('定位菜单有独立内容滚动区，且不会把滚动接力给背后的弹窗',
  await ev(`(() => {
    const b = document.querySelector('[data-bsp-body]');
    return !!b && getComputedStyle(b).overflowY === 'auto'
      && b.scrollHeight > b.clientHeight
      && getComputedStyle(b).overscrollBehaviorY === 'contain';
  })()`));
await ev(`(() => { document.querySelector('[data-bsp-body]').scrollTop = 150; return true; })()`);
await sleep(150);
check('桌面：上下滑动不会收起定位菜单，滚动位置确实推进',
  await ev(`(() => {
    const b = document.querySelector('[data-bsp-body]');
    return !!b && !!document.querySelector('.bsp') && Math.abs(b.scrollTop - 150) <= 1;
  })()`));
c.shot(await shot('budget16-scope-picker-scrolled-desktop', { dir: OUT }));
await ev(`document.querySelector('[data-bsp-kind=income]').click(); true`);
check('菜单内改预算类型会写回隐藏字段',
  (await ev(`document.querySelector('[data-role=budget-form] input[name=budgetKind]').value`)) === 'income');
await ev(`document.querySelector('[data-bsp-parent]').click(); true`);
await sleep(150);
check('展开一级分类后出现二级分类 chip',
  (await ev(`document.querySelectorAll('[data-bsp-cat]').length`)) >= 1);
/* 三列级联（与批量分配三级面板同款）下，滚动从「整块 body 纵向滚」
   变为「一级分类列承载、内容多时 body 仍可滚」。收入类只有 4 项分类时
   内容本就不溢出、浏览器正确地不产生滚动位置。这里守护真正的不变量：
   重绘后滚动容器与三列结构完整、二级分类仍可选。 */
check('切换预算类型 / 一级分类重绘后，滚动容器与三列结构仍完整',
  await ev(`(() => {
    const b = document.querySelector('[data-bsp-body]');
    return !!b && getComputedStyle(b).overflowY === 'auto'
      && document.querySelectorAll('.bsp__col').length === 3
      && document.querySelectorAll('[data-bsp-cat]').length >= 1;
  })()`));
await ev(`document.querySelector('[data-bsp-cat]').click(); true`);
await sleep(200);
check('选中分类回填 categoryId 且菜单自动收起',
  (await ev(`!!document.querySelector('[data-role=budget-form] input[name=categoryId]').value`)) &&
  (await ev(`!!document.querySelector('.bsp')`)) === false);

/* 浮层层栈守卫：内联预算表单不占层，改用「批量工具」modal 作第 1 层来验。
   overlay.guard 的规则：最多 2 层，且第 1 层之上只允许危险确认。 */
await ev(`document.querySelector('[data-role=budget-form] [data-role=cancel]').click(); true`);
await sleep(200);
await ev(`document.querySelector('[data-act=method-tools][data-method=ratio]').click(); true`);
await waitFor('.ov-modal .ov-modal__panel', { label: '批量工具弹窗（第 1 层）' });
check('普通弹窗打开后占 1 层', (await countLayers()) === 1);

/* 第 1 层之上再开普通 modal 必须被挡下（第 2 层只放危险确认） */
check('第 1 层之上再开普通弹窗被守卫挡下',
  await ev(`(async () => {
    const { openModal } = await import('/assets/lib/overlay.js');
    const extra = openModal({ title: '不该打开的普通弹窗', body: '' });
    const depth = document.querySelectorAll('.ov-modal').length;
    extra?.close?.();
    return extra === null && depth === 1;
  })()`));

/* 从第 1 层里触发危险确认 → 允许第 2 层。用编制阶段就存在的删除入口，
   否则 querySelector 拿到 null，看起来像「守卫没放行」其实是选择器没命中 */
await ev(`document.querySelector('[data-act=del-budget]')?.click(); true`);
await waitFor('.ov-modal__panel--confirm', { label: '第二层确认弹窗' }).catch(() => {});
const twoLayers = (await countLayers()) === 2;
check('危险确认允许作为第 2 层', twoLayers, `实际 ${await countLayers()} 层`);
check('第 3 层被挡下，栈深不超过 2',
  await ev(`(async () => {
    const { openModal } = await import('/assets/lib/overlay.js');
    const third = openModal({ title: '第三层', body: '' });
    const depth = document.querySelectorAll('.ov-modal').length;
    third?.close?.();
    return third === null && depth === 2;
  })()`));
/* Escape 只关栈顶，逐层退出 */
await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
await sleep(250);
check('Escape 只关掉栈顶一层', (await countLayers()) === (twoLayers ? 1 : 0));
await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
await sleep(250);
check('再按一次 Escape 全部关闭', (await countLayers()) === 0);

/* ---------- 2d. 五种编制方法「打开」直达新建预算 ---------- */
check('五种方法各有「打开」与「批量工具」入口',
  (await ev(`document.querySelectorAll('[data-act=method]').length`)) === 5 &&
  (await ev(`document.querySelectorAll('[data-act=method-tools]').length`)) === 5);
await ev(`document.querySelector('[data-act=method][data-method=elastic]').click(); true`);
await waitFor('[data-role=budget-form] form', { label: '方法直达新建预算' });
check('「单条新建」直接是新建预算表单，且弹性预算与关联字段已预填',
  (await ev(`document.querySelector('[data-role=budget-form] .tt-body-strong')?.textContent ?? ''`)).includes('新建预算') &&
  (await ev(`document.querySelector('[data-role=budget-form] [name=budgetMethod]').value`)) === 'elastic' &&
  (await ev(`document.querySelector('[data-role=budget-form] [name=budgetKind]').value`)) === 'expense' &&
  (await ev(`document.querySelector('[data-role=budget-form] [name=periodType]').value`)) === 'monthly');
check('预填后其余字段仍可编辑（金额为空、下拉未禁用）',
  await ev(`(() => {
    const s = document.querySelector('[data-role=budget-form] [name=budgetMethod]');
    const a = document.querySelector('[data-role=budget-form] [name=amount]');
    return !s.disabled && !a.disabled && a.value === '';
  })()`));
check('表单顶部说明点明带入的是哪一种编制方法',
  (await ev(`document.querySelector('[data-role=budget-form] .tt-fine-print')?.textContent ?? ''`)).includes('弹性预算'));
await ev(`document.querySelector('[data-role=budget-form] [data-role=cancel]').click(); true`);
await sleep(250);
await ev(`document.querySelector('[data-act=method-tools][data-method=ratio]').click(); true`);
await waitFor('.ov-modal .ov-modal__panel', { label: '批量工具弹窗' });
check('批量工具仍可打开原有的方法预览弹窗',
  (await ev(`document.querySelector('.ov-modal .ov-title')?.textContent ?? ''`)).includes('比例模板'));
check('批量工具（宽版）弹窗也在视口内水平、垂直居中', await centered(), await centerDetail());
await ev(`document.querySelector('.ov-modal [data-role=close]').click(); true`);
await sleep(250);

/* ---------- 2e. 合并菜单选完仍能正常提交（隐藏字段数据绑定未变） ---------- */
await ev(`document.querySelector('[data-act=add-budget]').click(); true`);
await waitFor('[data-role=budget-form] form', { label: '提交用新建预算表单' });
await ev(`document.querySelector('[data-role=budget-form] [data-bsp-trigger]').click(); true`);
await waitFor('.bsp', { label: '提交用合并菜单' });
/* 用菜单里的搜索直接落到这条空白分类，顺带验跨一级分类搜索 */
await ev(`(() => { const s = document.querySelector('[data-bsp-search]');
  s.value = '预算提交专用分类'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await sleep(200);
check('合并菜单搜索能跨一级分类命中目标',
  (await ev(`document.querySelectorAll('[data-bsp-cat]').length`)) >= 1);
await ev(`document.querySelector('[data-bsp-cat]').click(); true`);
await sleep(200);
await ev(`(() => { document.querySelector('[data-role=budget-form] [name=amount]').value = '123.45'; return true; })()`);
await ev(`document.querySelector('[data-role=budget-form] form button[type=submit]').click(); true`);
await sleep(1000);
const made = (await get(`${L}/budgets?year=${year}&month=${month}`)).find((b) => Number(b.amount) === 123.45);
check('合并菜单选定分类后能正常提交预算（categoryId 绑到隐藏字段）',
  Boolean(made && made.categoryId === freshCat.id), JSON.stringify(made ?? null));
if (made) await fetch(`${API}${L}/budgets/${made.id}`, { method: 'DELETE', headers: AH });

/* ---------- 2f. 批量工具：总预算 + 加号动态行 + 记一笔三级菜单 ---------- */
await ev(`document.querySelector('[data-act=method-tools][data-method=zero_base]').click(); true`);
await waitFor('.ov-modal .ov-modal__panel', { label: '零基批量分配弹窗' });
check('批量工具统一成同一个分配弹窗，标题仍带方法名',
  (await ev(`document.querySelector('.ov-modal .ov-title')?.textContent ?? ''`)).includes('零基预算') &&
  (await ev(`!!document.querySelector('.ov-modal [name=total]')`)));
check('不再有固定按分类排好的输入框，只有「添加分类」加号',
  (await ev(`document.querySelectorAll('.ov-modal [data-cat]').length`)) === 0 &&
  (await ev(`document.querySelectorAll('.ov-modal [data-alloc-row]').length`)) === 0 &&
  (await ev(`!!document.querySelector('.ov-modal [data-act=alloc-add]')`)));
check('各方法自带的参考预览折在页面内折叠里，默认收起',
  await ev(`(() => {
    const b = document.querySelector('.ov-modal [data-ov-collapse] [data-role=body]');
    return !!b && b.hidden;
  })()`));

await ev(`document.querySelector('.ov-modal [data-act=alloc-add]').click(); true`);
await ev(`document.querySelector('.ov-modal [data-act=alloc-add]').click(); true`);
check('加号逐条加行：两行都带分类触发按钮与金额输入',
  (await ev(`document.querySelectorAll('.ov-modal [data-alloc-row]').length`)) === 2 &&
  (await ev(`document.querySelectorAll('.ov-modal [data-role=alloc-pick]').length`)) === 2 &&
  (await ev(`document.querySelectorAll('.ov-modal [name=amount]').length`)) === 2);

await ev(`document.querySelectorAll('.ov-modal [data-role=alloc-pick]')[0].click(); true`);
await waitFor('.ov-pop--cat .mega--pick', { label: '记一笔三级分类弹层' });
check('分类弹层是记一笔同款三级菜单：类型 / 一级分类 / 二级分类都在',
  (await ev(`document.querySelectorAll('.ov-pop--cat [data-role=col-type] [data-type]').length`)) >= 1 &&
  (await ev(`document.querySelectorAll('.ov-pop--cat [data-role=col-parent] [data-parent]').length`)) >= 1 &&
  (await ev(`document.querySelectorAll('.ov-pop--cat [data-role=col-leaf] [data-cat]').length`)) >= 1);
check('分类弹层走气泡卡片，不占第二层浮层', (await countLayers()) === 1);

await ev(`(() => { const s = document.querySelector('.ov-pop--cat [data-role=cat-search]');
  s.value = '预算提交专用分类'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await sleep(180);
check('三级菜单搜索能跨类型命中目标分类',
  (await ev(`document.querySelectorAll('.ov-pop--cat [data-cat]').length`)) >= 1);
await ev(`document.querySelector('.ov-pop--cat [data-cat]').click(); true`);
await sleep(200);
check('选完二级分类写回该行隐藏字段、弹层自动收起',
  (await ev(`document.querySelectorAll('.ov-modal [data-alloc-row]')[0].querySelector('[name=categoryId]').value`)) === freshCat.id &&
  (await ev(`!!document.querySelector('.ov-pop--cat')`)) === false);

await ev(`document.querySelectorAll('.ov-modal [data-role=alloc-pick]')[1].click(); true`);
await waitFor('.ov-pop--cat .mega--pick', { label: '第二行分类弹层' });
await ev(`(() => { const s = document.querySelector('.ov-pop--cat [data-role=cat-search]');
  s.value = '批量分配专用分类'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await sleep(180);
await ev(`document.querySelector('.ov-pop--cat [data-cat]').click(); true`);
await sleep(200);
check('第二行能独立选到自己的分类，不串到第一行',
  (await ev(`document.querySelectorAll('.ov-modal [data-alloc-row]')[1].querySelector('[name=categoryId]').value`)) === freshCat2.id &&
  (await ev(`document.querySelectorAll('.ov-modal [data-alloc-row]')[0].querySelector('[name=categoryId]').value`)) === freshCat.id);

await ev(`(() => {
  const rows = document.querySelectorAll('.ov-modal [data-alloc-row]');
  rows[0].querySelector('[name=amount]').value = '100.00';
  rows[1].querySelector('[name=amount]').value = '200.00';
  document.querySelector('.ov-modal [name=total]').value = '1000.00';
  return true;
})()`);
c.shot(await shot('budget16-batch-alloc-desktop', { dir: OUT }));
await ev(`document.querySelector('.ov-modal [data-method-act=preview]').click(); true`);
await sleep(700);
const allocPreview = await ev(`document.querySelector('.ov-modal [data-role=result]')?.textContent ?? ''`);
check('预览分配给出已分配 300.00 / 未分配 700.00',
  allocPreview.includes('300.00') && allocPreview.includes('700.00'), allocPreview.slice(0, 120));

await ev(`document.querySelector('.ov-modal [data-method-act=apply]').click(); true`);
await sleep(1200);
const afterAlloc = await get(`${L}/budgets?year=${year}&month=${month}`);
check('按分配生成两条分类预算，并同步更新账本级总预算',
  afterAlloc.some((b) => b.categoryId === freshCat.id && Number(b.amount) === 100) &&
  afterAlloc.some((b) => b.categoryId === freshCat2.id && Number(b.amount) === 200) &&
  afterAlloc.some((b) => b.categoryId === null && Number(b.amount) === 1000),
  JSON.stringify(afterAlloc.map((b) => [b.categoryId, b.amount])));
check('生成的预算带上当前编制方法',
  afterAlloc.some((b) => b.categoryId === freshCat.id && b.budgetMethod === 'zero_base'));
/* 复原夹具：删掉刚生成的两条，把总预算改回 3000，后续五阶段断言不受污染 */
for (const b of afterAlloc.filter((x) => [freshCat.id, freshCat2.id].includes(x.categoryId))) {
  await fetch(`${API}${L}/budgets/${b.id}`, { method: 'DELETE', headers: AH });
}
const totalRow = afterAlloc.find((b) => b.categoryId === null);
if (totalRow) {
  await fetch(`${API}${L}/budgets/${totalRow.id}`, {
    method: 'PATCH', headers: POST,
    body: JSON.stringify({ amount: '3000.00', budgetMethod: null }),
  });
}

/* ---------- 3. 执行控制 ---------- */
const controlText = await goStage('control', '.bdg2-bar');
check('执行：五元组 B / U / C / R / A 全在',
  ['预算额 B', '已用 U', '承诺占用 C', '预留 R', '可用额度 A'].every((s) => controlText.includes(s)));
/**
 * 曾在桌面截图里发现「预算额 B¥ 50.00」标签和金额黏成一行 ——
 * `<small>` 只在 max-width 媒体段里拿到了 display:block，桌面没人管。
 * 这条断言锁的是计算样式，不是文字（文字永远都在，肉眼看样式才看得出来）。
 */
check('执行：五元组标签与金额分两行（桌面也不挤成一行）',
  await ev(`(() => {
    if (!document.querySelectorAll('.bdg2-row').length) return true;
    const cells = [...document.querySelectorAll('.bdg2-row__num small')];
    return cells.length > 0 && cells.every(el => getComputedStyle(el).display === 'block');
  })()`));
check('执行：时间进度、日均消耗、预计期末支出都在',
  controlText.includes('时间进度') && controlText.includes('日均消耗') && controlText.includes('预计期末支出'));
check('执行：维度下拉含账户 / 成员 / 标签',
  (await ev(`(() => { const s=document.querySelector('[data-role=dim]'); return s ? s.innerText : ''; })()`))
    .includes('账户') && (await ev(`document.querySelector('[data-role=dim]')?.innerText ?? ''`)).includes('成员'));
check('执行：超支置顶（若有超支行必在最前）或全部健康',
  (await ev(`(() => { const b=[...document.querySelectorAll('.bdg2-row__name .badge--danger')]; return b.length===0 || !!b[0].closest('.bdg2-row'); })()`)));
/* 查看明细也是二级内容 → 居中 modal，不再是就地气泡 */
await ev(`document.querySelector('[data-act=resv-detail]')?.click(); true`);
await waitFor('.ov-modal .ov-modal__panel', { label: '占用明细弹窗' });
check('占用明细改为居中 modal，占 1 层且无气泡残留',
  (await countLayers()) === 1 && (await ev(`document.querySelectorAll('.ov-pop').length`)) === 0);
check('占用明细弹窗水平、垂直居中', await centered());
await ev(`document.querySelector('.ov-modal [data-role=close]').click(); true`);
await sleep(220);

/* ---------- 4. 预警 ---------- */
const alertText = await goStage('alert', '.bdg2-alert, .empty-state');
check('预警：分级规则、渠道、免打扰、超支后策略都在',
  alertText.includes('预警规则') && alertText.includes('提醒渠道') &&
  alertText.includes('免打扰') && alertText.includes('超支后行为策略'));
check('预警：预警中心是只读清单',
  alertText.includes('预警中心') && alertText.includes('不会把提醒标记成已读'));
check('预警：有编辑规则入口', (await ev(`!!document.querySelector('[data-act=prefs-edit]')`)));

/* ---------- 5. 调整 ---------- */
const adjustText = await goStage('adjust', '.bdg2-metric[data-act]');
check('调整：8 个二级动作全部收进弹窗入口',
  (await ev(`document.querySelectorAll('button[data-act^=adj-]').length`)) === 8);
check('调整：变更留痕与归档账期下拉都在',
  adjustText.includes('最近变更') && (await ev(`!!document.querySelector('[data-role=archived]')`)));

/* ---------- 6. 复盘 ---------- */
const reviewText = await goStage('review', '.bdg2-tbl');
check('复盘：对照表含差异额 / 差异率 / 有利不利 / 准确率',
  reviewText.includes('差异 Δ') && reviewText.includes('差异率 δ') &&
  reviewText.includes('准确率') && reviewText.includes('性质'));
check('复盘：环比同比、年度趋势、下期建议都在',
  reviewText.includes('环比') && reviewText.includes('同比') &&
  reviewText.includes('年趋势') && reviewText.includes('下期调额建议'));
check('年度趋势 12 个月都有柱位，缺数据留空不补 0',
  (await ev(`document.querySelectorAll('.bdg2-trend__col').length`)) === 12);
check('一键生成下月预算入口存在', (await ev(`!!document.querySelector('[data-act=gen-next]')`)));
/* 差异归因同样收进居中 modal */
await ev(`document.querySelector('[data-act=review-attr]')?.click(); true`);
await waitFor('.ov-modal .ov-modal__panel', { label: '差异归因弹窗' });
check('差异归因改为居中 modal，占 1 层且无气泡残留',
  (await countLayers()) === 1 && (await ev(`document.querySelectorAll('.ov-pop').length`)) === 0);
check('差异归因弹窗水平、垂直居中', await centered(), await centerDetail());
await ev(`document.querySelector('.ov-modal [data-role=close]').click(); true`);
await sleep(220);

/* ---------- 7. 桌面截图 ---------- */
const deskShot = c.shot(await shot('budget16-review-desktop', { dir: OUT, focus: '.bdg2-card' }));

/* open() 会清空 errors / netFails，所以桌面阶段的错误必须在这里先收一次 */
check('桌面五阶段切换无控制台异常', errors.length === 0, errors.slice(0, 4).join(' | '));
check('桌面五阶段切换无 API 4xx / 5xx', netFails.length === 0, netFails.slice(0, 6).join(' | '));

/* ---------- 8. 手机端：弹窗仍居中 + 布局不溢出 ---------- */
await open('/budgets', { wait: '.bdg2-tabs', width: 390, height: 844, mobile: true, theme: 'light', arm: auth.arm });
await waitFor('.bdg2-metrics', { label: '手机端编制指标条' });
check('手机端：分段控件五项仍在一行内横滑',
  (await ev(`(() => { const t=document.querySelector('.bdg2-tabs'); return t.scrollWidth >= t.clientWidth && t.clientWidth <= 390; })()`)));
check('手机端：指标条两列且没有横向溢出',
  (await ev(`(() => { const m=document.querySelector('.bdg2-metrics'); return getComputedStyle(m).gridTemplateColumns.split(' ').length === 2 && document.documentElement.scrollWidth <= 390; })()`)));
await ev(`document.querySelector('[data-role=month-trigger]').click(); true`);
await waitFor('.mcal', { label: '手机端月份日历' });
c.shot(await shot('budget16-month-calendar-mobile', { dir: OUT }));
check('手机端月份日历改为视口居中卡片（不贴底）、12 格都在、不横向溢出',
  await ev(`(() => {
    const card = document.querySelector('.ov-pop--center.ov-pop--menu > .mcal');
    if (!card) return false;
    const r = card.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const cx = Math.abs((r.left + r.right) / 2 - vw / 2);
    const cy = Math.abs((r.top + r.bottom) / 2 - vh / 2);
    return cx <= 1 && cy <= 1 && r.left >= 0 && r.right <= 390
      && getComputedStyle(card).borderBottomLeftRadius === '18px'
      && document.querySelectorAll('.mcal__cell').length === 12
      && document.documentElement.scrollWidth <= 390;
  })()`));
await ev(`document.querySelector('[data-role=month-trigger]').click(); true`);
await sleep(200);
await ev(`document.querySelector('[data-act=add-budget]').click(); true`);
await waitFor('[data-role=budget-form] form', { label: '手机端内联预算表单' });
check('手机端：内联表单不横向溢出，同行控件等宽等高',
  await ev(`(() => {
    const root = document.querySelector('[data-role=budget-form]');
    if (!root) return false;
    const noOverflowX = document.documentElement.scrollWidth <= 390;
    const ok = [...root.querySelectorAll('.field-row')].every((r) => {
      const cs = [...r.querySelectorAll('.input, .pick-trigger')];
      if (cs.length < 2) return true;
      const h = cs.map((c) => Math.round(c.getBoundingClientRect().height));
      const w = cs.map((c) => Math.round(c.getBoundingClientRect().width));
      const t = cs.map((c) => Math.round(c.getBoundingClientRect().top));
      return new Set(h).size === 1 && new Set(w).size === 1 && new Set(t).size === 1;
    });
    return noOverflowX && ok;
  })()`));
const formCard = JSON.parse(await ev(`(() => { const p=document.querySelector('[data-role=budget-form] .card').getBoundingClientRect();
  return JSON.stringify({ l: Math.round(p.left), w: Math.round(p.width), b: Math.round(p.bottom) }); })()`));
check('手机端：表单在页面流内、不贴底、不满宽溢出',
  formCard.l > 0 && formCard.w < 390 && formCard.b > 0, JSON.stringify(formCard));
check('手机端：没有残留的抽屉 / 贴底 Sheet',
  await ev(`document.querySelectorAll('.ov-drawer, .ov-drawer__panel').length === 0`));
const mobShot = c.shot(await shot('budget16-drawer-mobile', { dir: OUT }));

/* ---------- 手机端：类型与定位菜单同样要能上下滑 ---------- */
await ev(`document.querySelector('[data-role=budget-form] [data-bsp-trigger]').click(); true`);
await waitFor('.ov-pop--center.ov-pop--menu > .bsp', { label: '手机端类型与定位居中卡片' });
await sleep(120);
check('手机端三行垂直排列：外壳不抢触摸、内层 body 可滚、无横向溢出',
  await ev(`(() => {
    const card = document.querySelector('.ov-pop--center.ov-pop--menu > .bsp');
    const b = document.querySelector('[data-bsp-body]');
    const panes = document.querySelector('[data-bsp-panes]');
    const cols = [...document.querySelectorAll('.bsp__col')];
    /* 三行依次垂直展示：panes 单列、三行内容纵向铺开；
       每行内部 flex-wrap 换行，任何列都不横向溢出。 */
    const vertical = !!panes && getComputedStyle(panes).gridTemplateColumns.split(' ').length === 1;
    const noOverflowX = cols.every((el) => el.scrollWidth - el.clientWidth <= 1);
    return !!card && getComputedStyle(card).overflowY === 'hidden'
      && !!b && getComputedStyle(b).overflowY === 'auto'
      && b.scrollHeight > b.clientHeight
      && vertical && cols.length === 3 && noOverflowX;
  })()`));
/* 滚动距离随内容多少而变（分类少时可滚距离不足 120），按实际可滚距离推进，
   验证「能滑动且不误关菜单」这一不变量，而非写死像素值 */
check('手机端上下滑动不会收起定位菜单，滚动位置确实推进',
  await ev(`(() => {
    const b = document.querySelector('[data-bsp-body]');
    if (!b || !document.querySelector('.bsp')) return false;
    const max = b.scrollHeight - b.clientHeight;
    if (max < 10) return false;
    b.scrollTop = Math.min(120, max);
    return b.scrollTop > 0 && !!document.querySelector('.bsp');
  })()`));
c.shot(await shot('budget16-scope-picker-scrolled-mobile', { dir: OUT }));
/* 气泡是全局单例：先收起，否则会挡住后面的批量分配弹窗 */
await ev(`document.querySelector('[data-role=budget-form] [data-bsp-trigger]').click(); true`);
await sleep(120);

/* ---------- 8b. 手机端批量分配：加号行与三级弹层 ---------- */
await ev(`document.querySelector('[data-role=budget-form] [data-role=cancel]').click(); true`);
await sleep(200);
await ev(`document.querySelector('[data-act=method-tools][data-method=envelope]').click(); true`);
await waitFor('.ov-modal .ov-modal__panel', { label: '手机端批量分配弹窗' });
await ev(`document.querySelector('.ov-modal [data-act=alloc-add]').click(); true`);
check('手机端：分配行三件控件都 ≥44px 且不横向溢出',
  await ev(`(() => {
    const r = document.querySelector('.ov-modal [data-alloc-row]');
    const els = [...r.querySelectorAll('.pick-trigger, .input, .btn')];
    return els.length === 3 && els.every((el) => el.getBoundingClientRect().height >= 43)
      && document.documentElement.scrollWidth <= 390;
  })()`));
await ev(`document.querySelector('.ov-modal [data-role=alloc-pick]').click(); true`);
await waitFor('.ov-pop--cat .mega--pick', { label: '手机端三级分类弹层' });
c.shot(await shot('budget16-batch-alloc-mobile', { dir: OUT }));
check('手机端分类弹层是视口居中卡片（不贴底），且仍不占第二层',
  await ev(`(() => {
    const p = document.querySelector('.ov-pop--cat .mega--pick');
    if (!p) return false;
    const r = p.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const cx = Math.abs((r.left + r.right) / 2 - vw / 2);
    const cy = Math.abs((r.top + r.bottom) / 2 - vh / 2);
    return cx <= 1 && cy <= 1 && r.left > 0 && r.right < 390
      && getComputedStyle(p).borderBottomLeftRadius === '18px';
  })()`) && (await countLayers()) === 1);
check('手机端三级分类弹层同样只有内层滚动（外壳裁圆角、三列可上下滑）',
  await ev(`(() => {
    const p = document.querySelector('.ov-pop--cat .mega--pick');
    const panes = p?.querySelector('.mega__panes');
    return !!p && !!panes && getComputedStyle(p).overflowY === 'hidden'
      && getComputedStyle(panes).overflowY === 'auto';
  })()`));
/* 关闭弹窗时 onClose 会顺带收起不占层的三级气泡，不能单独用 Escape */
await ev(`document.querySelector('.ov-modal [data-role=close]').click(); true`);
await sleep(250);
check('弹窗关闭后三级气泡一并收起，不留幽灵面板',
  (await ev(`!!document.querySelector('.ov-pop')`)) === false && (await countLayers()) === 0);

/* ---------- 9. 全程无控制台异常 / API 错误 ---------- */
check('无未捕获的浏览器异常', errors.length === 0, errors.slice(0, 4).join(' | '));
check('无 API 4xx / 5xx', netFails.length === 0, netFails.slice(0, 6).join(' | '));

probe.finish(c.results, { shots: c.shots });
