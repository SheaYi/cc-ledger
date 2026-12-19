/**
 * 报表页（对标主流记账 App）。
 *
 * ## 这一页的组织原则
 *
 * **自上而下 = 从粗到细**。用户看报表的心理顺序是：
 *   ① 我这期间总体怎么样（KPI）
 *   ② 比之前是好了还是差了（对比）
 *   ③ 钱都去哪了（构成）
 *   ④ 什么时候花的、谁花的、从哪张卡出的（细粒度维度）
 *
 * 所以 11 个模块按这个顺序排，而不是按「实现难度」或「接口可用性」排。
 * 任何把「账户明细表」放在「KPI」之上的排法，都是在逼用户先读细节再找结论。
 *
 * ## 为什么不复用旧的「趋势 → 占比 → 账户」三块
 *
 * 旧布局只有 3 个图，回答不了「谁花的」「哪天花的多」「这张卡剩多少」。
 * 这页的定位是**报表**（定期回看、做决策），不是**速览**（随手一瞥）。
 *
 * ## 金额与日期格式
 *
 * 全页统一：金额走 `money()`（¥ + 千分位 + 两位小数），日期 YYYY-MM-DD。
 * 这两条是硬要求 —— 同一个页面里出现两种金额格式，用户会开始怀疑数字。
 */
import { Api } from '../api.js';
import { appFrame, mountTabBar } from '../chrome.js';
import { currentLedger, loadSession } from '../session.js';
import { ACCOUNT_TYPE_LABEL, esc, icon, lucide, money, signedMoney, toast } from '../ui.js';
import { downloadTextFile } from '../lib/download.js';
import {
  attachTips,
  bars,
  donut,
  groupedBars,
  lineChart,
  PALETTE,
  pie,
  rankTable,
  stackedArea,
} from '../lib/charts.js';

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * 账期快捷选项。
 *
 * `近12月` 是滚动 12 个月（不是「今年」）—— 报表页要能看出季节性，
 * 而「今年」在 3 月只有 3 个月数据，看不出任何趋势。
 */
const QUICK = [
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'year', label: '本年' },
  { key: 'last12', label: '近12月' },
];

const TYPE_LABEL = {
  expense: '支出',
  income: '收入',
  receivable: '应收款项',
  payable: '应付款项',
  transfer: '转账',
  adjustment: '余额调整',
};

function weekRange(offset = 0) {
  const now = new Date();
  const mon = new Date(now);
  mon.setDate(now.getDate() - ((now.getDay() + 6) % 7) + offset * 7);
  const sun = new Date(mon);
  sun.setDate(mon.getDate() + 6);
  return { from: iso(mon), to: iso(sun) };
}
function monthRange(offset = 0) {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0);
  const to = offset === 0 && end > now ? new Date(now.getFullYear(), now.getMonth(), now.getDate()) : end;
  return { from: iso(from), to: iso(to) };
}
function yearRange(offset = 0) {
  const y = new Date().getFullYear() + offset;
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}
function last12Range() {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth() - 11, 1);
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { from: iso(from), to: iso(to) };
}

/**
 * 账期切换：按**账期类型**平移，而不是死板地按月移。
 *
 * ⚠️ `granularity` 必须由账期类型（`filters.quick`）给定，**不能靠区间跨度反推**。
 * 这是本函数曾经的真实 bug：`monthRange(0)` 把「本月」的结束日**截到今天**
 * （避免统计到还没发生的日子），于是每月 1~7 号这几天，本月区间只有 1~7 天。
 * 跨度判据 `days <= 7` 就把它当成了「一周」—— 用户选着「本月」点 ‹，
 * 跳出来的却是「上月 25 号 ~ 26 号」这种碎区间，而不是「上个月」。
 * 表现就是「选了本月，左右键却不按月跳」，而且只在月初那几天复现，
 * 月中再点又是好的，极易被当成偶发。
 *
 * 只有手填的自定义区间没有账期类型可言，那种情况才退回按跨度判断。
 */
function shiftRange(range, dir, granularity) {
  const f = new Date(`${range.from}T00:00:00`);
  const t = new Date(`${range.to}T00:00:00`);

  if (granularity === 'week') {
    return {
      from: iso(new Date(f.setDate(f.getDate() + dir * 7))),
      to: iso(new Date(t.setDate(t.getDate() + dir * 7))),
    };
  }
  if (granularity === 'month') {
    /**
     * 落到**目标月的整月**（1 号 ~ 月末），不是「起点 + 一个月」。
     * 后者从 1 月 31 号起算会滑到 3 月（`setMonth` 的溢出进位）。
     */
    const nf = new Date(f.getFullYear(), f.getMonth() + dir, 1);
    const nt = new Date(f.getFullYear(), f.getMonth() + dir + 1, 0);
    return { from: iso(nf), to: iso(nt) };
  }
  if (granularity === 'year') {
    return yearRange(new Date(`${range.from}T00:00:00`).getFullYear() - new Date().getFullYear() + dir);
  }

  /* 自定义区间：无账期类型，退回按跨度判断 */
  const days = Math.round((t - f) / 86400000) + 1;
  if (days <= 7) {
    return {
      from: iso(new Date(f.setDate(f.getDate() + dir * 7))),
      to: iso(new Date(t.setDate(t.getDate() + dir * 7))),
    };
  }
  if (days <= 31) {
    const nf = new Date(f.getFullYear(), f.getMonth() + dir, 1);
    const nt = new Date(f.getFullYear(), f.getMonth() + dir + 1, 0);
    return { from: iso(nf), to: iso(nt) };
  }
  return yearRange(new Date(`${range.from}T00:00:00`).getFullYear() - new Date().getFullYear() + dir);
}

const periodLabel = (r) => {
  /** 「所有」= 两端皆空，先判它：空区间同时也是「日期没填完」的形态 */
  if (!r?.from && !r?.to) return '所有';
  if (!r?.from) return '自定义';
  // 整自然年 → 「2026」：区间写法 2026-01-01 ~ 2026-12-31 有 23 个字符，
  // 而「筛选结果回显在筛选框内」要求这个标签短到能一眼读完 —— 整年就只写年份。
  if (r.from.endsWith('-01-01') && r.to.endsWith('-12-31') && r.from.slice(0, 4) === r.to.slice(0, 4)) {
    return r.from.slice(0, 4);
  }
  // 同一自然月 → 「2026-10」；否则给区间
  const f = r.from.slice(0, 7);
  return f === r.to.slice(0, 7) ? f : `${r.from} ~ ${r.to}`;
};

export async function renderStats(container, { go } = {}) {
  const me = await loadSession();
  const ledger = currentLedger(me);
  if (!me || !ledger) {
    container.replaceChildren();
    return null;
  }

  /* ---------------- 状态 ---------------- */

  /**
   * 筛选状态。
   * `manualRange` 标记「用户手填过日期」—— 一旦为真，账期切换器改为
   * 按用户填的区间平移，而不是回到快捷选项。
   */
  const filters = {
    quick: 'month',
    manualRange: false,
    dateFrom: '',
    dateTo: '',
    types: new Set(),
    accountId: '',
    parentCategoryId: '',
    categoryId: '',
    keyword: '',
  };

  /**
   * ⚠️ 自定义区间必须**两个日期都填**才生效。
   *
   * 用户把结束日期清空时，`{from:'2026-10-01', to:''}` 会被直接发给后端 ——
   * `to` 是空字符串，后端 `lte(txDate, '')` 匹配不到任何行，
   * 于是页面显示「这个区间没有任何数据」而没有任何报错指向日期框被清空了。
   * 缺一个就退回本月，至少用户看到的是「有数据的本月」而不是「空报表」。
   */
  /**
   * 是否「所有」账期。
   *
   * ⚠️ 用 `filters.quick === 'all'` 判定，而不是「dateFrom/dateTo 都为空」：
   * 空区间同时也是「用户刚点进自定义、日期还没填完」的状态，
   * 那种情况按既有约定是**退回本月**，不能因为空就当成「所有」。
   */
  const isAllMode = () => filters.quick === 'all' && !filters.manualRange;

  const activeRange = () => {
    if (filters.manualRange && filters.dateFrom && filters.dateTo) {
      return { from: filters.dateFrom, to: filters.dateTo };
    }
    /** 「所有」= 全部账单，不受时间范围限制（空区间即「不加日期条件」） */
    if (isAllMode()) return { from: '', to: '' };
    if (filters.quick === 'week') return weekRange(0);
    if (filters.quick === 'year') return yearRange(0);
    if (filters.quick === 'last12') return last12Range();
    return monthRange(0);
  };

  /** 手机端「更多」折叠区是否展开（桌面端恒常显，这个值不参与桌面渲染） */
  let moreOpen = false;

  /** 第一行那两个弹层：点击空白处关闭的监听器只绑一次 */
  let popOutsideBound = false;

  /** 除账期以外还有没有在筛选 —— 决定「重置」按钮要不要出现 */
  const hasExtraFilters = () =>
    Boolean(filters.types.size || filters.accountId || filters.parentCategoryId || filters.categoryId || filters.keyword);

  const queryOf = () => {
    const r = activeRange();
    return {
      /**
       * 「所有」模式下**不发** dateFrom / dateTo，改发 `all=1`。
       *
       * ⚠️ 不能只发空串指望后端识别：后端「没收到日期」的既有语义是
       * **默认本月**，一路沿用了几十个调用点。真用空串表达「所有」，
       * 要么后端分不清、要么把所有老调用方一起改成「全部」。
       */
      ...(isAllMode() ? { all: '1' } : { dateFrom: r.from, dateTo: r.to }),
      ...(filters.types.size ? { recordType: [...filters.types].join(',') } : {}),
      ...(filters.accountId ? { accountId: filters.accountId } : {}),
      ...(filters.parentCategoryId ? { parentCategoryId: filters.parentCategoryId } : {}),
      ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
      ...(filters.keyword ? { keyword: filters.keyword } : {}),
    };
  };

  /** 账单列表跳转：带上当前全部筛选 */
  const txHref = (extra = {}) => {
    const q = queryOf();
    const sp = new URLSearchParams();
    if (q.recordType) sp.set('recordType', q.recordType);
    if (q.dateFrom) sp.set('dateFrom', q.dateFrom);
    if (q.dateTo) sp.set('dateTo', q.dateTo);
    if (q.accountId) sp.set('accountId', q.accountId);
    if (q.keyword) sp.set('keyword', q.keyword);
    if (q.parentCategoryId && !extra.categoryId) sp.set('parentCategoryId', q.parentCategoryId);
    for (const [k, v] of Object.entries(extra)) if (v) sp.set(k, v);
    return `/transactions?${sp.toString()}`;
  };

  let metaAccounts = [];
  let catTree = { expense: [], income: [], receivable: [], payable: [] };
  const accountName = (id) => metaAccounts.find((a) => a.id === id)?.name ?? '该账户';
  const categoryName = (id) => {
    for (const list of Object.values(catTree)) {
      for (const p of list) {
        if (p.id === id) return p.name;
        const c = (p.children ?? []).find((x) => x.id === id);
        if (c) return `${p.name} › ${c.name}`;
      }
    }
    return '该分类';
  };

  /* ---------------- 骨架 ---------------- */

  const frame = appFrame({
    active: 'stats',
    user: me,
    ledger,
    inner: `
      <!--
        标题行：动作按钮（导出 / 导入）与标题**同行右对齐**。
        写法照抄账户页的既有实现（.page__hero > .row.row--between >
        左「标题 + 副标题」/ 右 .row 按钮组），没有新增任何自定义组件。
      -->
      <div class="page__hero">
        <div class="row row--between row--wrap row--md">
          <div>
            <h1 class="tt-display-md">统计</h1>
            <p class="tt-caption text-muted">${esc(ledger.name)} · 口径与概览、对账完全一致</p>
          </div>
          <!--
            手机端整行不渲染（mobile.css 的 [data-role=report-actions]）：
            统计页是**看结果**的地方，导出 / 导入是「拿着结果去干活」，
            不该在看结果之前占掉一整行。账单页顶部已有「导出」，
            导入也从对账明细里能进，手机上不缺入口。
            桌面端保留（左栏导航没有导入，报表导出也只在统计页）。
          -->
          <div class="row" data-role="report-actions">
            <button class="btn btn--quiet btn--sm" type="button" data-role="export">导出报表</button>
            <a class="btn btn--quiet btn--sm" href="/import" data-link>导入账目</a>
          </div>
        </div>
      </div>

      <!--
        模块 1：全局筛选区。

        形态是**一个筛选框、两行**：

          第一行（常显）：时间段 ‹ 2026-10 › · 更多（最右）
          第二行（仅「更多」展开时）：来源 / 类型 / 分类 / 搜索框 / 日期段（搜索框下方）

        ① 时间段就是「‹ 2026-10 ›」本身 —— 两侧的 ‹ › 平移一格账期，
           中间的账期文字是**可点的触发器**，点它弹出账期选项弹层
           （本周 / 本月 / 本年 / 近12月 / 所有）。
           原先那五个并排的分段控件被它替掉了：它要表达的信息只有一条
           ——「当前统计的是哪一段」，而这条信息「‹ 2026-10 ›」已经写完，
           再挂一排按钮等于把同一句话讲两遍，还把第一行撑到要换行。

        ② 筛选结果**回显在筛选框内**，不再单独开一行条件芯片：账期由
           「‹ 2026-10 ›」写出，自定义区间由「日期段」触发器写出，
           来源 / 类型 / 分类 / 搜索由第二行控件自己当前的取值写出。
           摘除某项就是动那个控件本身，不需要再去另一个区域找对应芯片。

        ③ 选项不再挂「时间范围 / 日期段」小标签：控件各自的自述文案
           （2026-10、日期段、更多）已经说清它是什么，标签只是重复。
      -->
      <section class="section st-filter">
        <div class="card st-filter__card">
          <div class="st-filter__bar">
            <!-- ① 时间段：‹ 账期 ›，点账期文字换统计区间 -->
            <div class="st-filter__stepper st-filter__opt--time" data-role="time-card">
              <button class="btn btn--quiet btn--icon btn--sm" type="button" data-role="prev"
                      aria-label="上一账期">‹</button>

              <button class="st-filter__period-trigger" type="button" data-role="time-trigger"
                      aria-haspopup="menu" aria-expanded="false" aria-label="选择统计时间段">
                <span class="st-filter__period tnum" data-role="period-label"></span>
                <span class="st-filter__caret" aria-hidden="true">${icon('chevron-down', 14)}</span>
              </button>

              <button class="btn btn--quiet btn--icon btn--sm" type="button" data-role="next"
                      aria-label="下一账期">›</button>

              <!-- 账期选项弹层：药丸式，与既有的分段控件同一套令牌 -->
              <div class="st-filter__pop st-filter__pop--time" data-role="time-pop" role="menu"
                   aria-label="统计时间段" hidden></div>
            </div>

            <!--
              ③ 更多：**最右**、带漏斗图标，文案随「折叠 / 展开」切换。
              它管的不是时间，是「其余条件」，所以不与时间段混在一组。
            -->
            <button class="st-filter__more" type="button" data-role="more" aria-expanded="false"
                    aria-controls="st-filter-more-panel">
              <span class="st-filter__more-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg></span>
              <span class="st-filter__more-label" data-role="more-label">更多</span>
            </button>
          </div>

          <!-- 第二行：点「更多」才出现，首行即 来源 / 类型 / 分类 / 搜索框 -->
          <div class="st-filter__zone" id="st-filter-more-panel" data-role="more-zone" data-more="off">
            <div class="st-filter__picks" data-role="picks"></div>
            <label class="st-filter__search">
              <span class="st-filter__search-ico" aria-hidden="true">${icon('search', 14)}</span>
              <input class="input st-filter__kw" type="search" id="st-f-kw"
                     placeholder="搜索对象 / 名称 / 商家" autocomplete="off" />
            </label>
            <!-- ② 日期段：位于搜索框下方、随「更多」一起折叠；点触发器弹起/止日期，确定即生效 -->
            <div class="st-filter__opt--range" data-role="range-card">
              <button class="st-filter__range-trigger" type="button" data-role="range-trigger"
                      aria-haspopup="dialog" aria-expanded="false">
                <span class="st-filter__range-ico" aria-hidden="true">${icon('calendar', 16)}</span>
                <span class="st-filter__range-text" data-role="range-text">日期段</span>
              </button>
              <div class="st-filter__pop" data-role="range-pop" hidden>
                <div class="st-filter__pop-row">
                  <label class="st-filter__pop-field">
                    <span class="st-filter__pop-cap">开始</span>
                    <input class="input st-filter__date" type="date" id="st-f-from" aria-label="开始日期" />
                  </label>
                  <span class="st-filter__tilde" aria-hidden="true">→</span>
                  <label class="st-filter__pop-field">
                    <span class="st-filter__pop-cap">结束</span>
                    <input class="input st-filter__date" type="date" id="st-f-to" aria-label="结束日期" />
                  </label>
                </div>
                <div class="st-filter__pop-acts">
                  <button class="btn btn--quiet btn--sm" type="button" data-role="range-cancel">取消</button>
                  <button class="btn btn--primary btn--sm" type="button" data-role="range-apply">确定</button>
                </div>
              </div>
            </div>
            <div class="st-filter__zone-acts">
              <button class="btn btn--quiet btn--sm" type="button" data-role="reset" hidden>重置</button>
              <button class="st-filter__zone-collapse" type="button" data-role="collapse">收起</button>
            </div>
          </div>
        </div>
      </section>

      <!--
        Bento 栅格（12 列 / 列间距 8px / 卡片间距 20px）。

        顺序即优先级，六排的体量节奏是「小 → 大 → 小」：
          ① 4 张 KPI（各 3 列）
          ② 对比表 4 + 趋势图 8（主视觉）
          ③ 构成 / 每日 / 星期 各 4
          ④ 净资产 8 + 成员 4
          ⑤ 分类排行 12
          ⑥ 账户一览 12

        排行与账户**各自独占一行**（原先是 8 + 4 挤在同一排）：
        两张都是「多列字段」的表，塞进 4 栅格时字段被压到折行、金额互相盖住；
        整宽之后列才能均分，数字才能对齐。

        KPI 那 4 张卡**直接**是栅格项（外层用 display:contents 让子元素参与父栅格），
        而不是再来一层 12 列嵌套 —— 嵌套栅格要重复算一遍列宽，改间距时两处必须同步改，
        迟早对不齐。
      -->
      <div class="grid report-grid">
        <div class="st-kpi-row" data-role="kpi"></div>
        <section class="section span-4" data-role="compare"></section>
        <section class="section span-8" data-role="m-trend12"></section>
        <section class="section span-4" data-role="m-donut"></section>
        <section class="section span-4" data-role="m-daily"></section>
        <section class="section span-4" data-role="m-weekday"></section>
        <section class="section span-8" data-role="m-networth"></section>
        <section class="section span-4" data-role="m-member"></section>
        <section class="section span-12" data-role="m-rank"></section>
        <section class="section span-12" data-role="m-accounts"></section>
      </div>
    `,
  });
  container.replaceChildren(frame);
  mountTabBar(frame, { active: 'stats', go, ledger });
  /** 报表页内容多，内容锁宽提到 1440px（00-DESIGN：≥1441px 由外边距吸收多余宽度） */
  frame.querySelector('.page')?.classList.add('page--report');

  const $ = (sel) => frame.querySelector(sel);
  const slotKpi = $('[data-role=kpi]');
  const slotCmp = $('[data-role=compare]');
  const slotTrend12 = $('[data-role=m-trend12]');
  const slotDonut = $('[data-role=m-donut]');
  const slotRank = $('[data-role=m-rank]');
  const slotDaily = $('[data-role=m-daily]');
  const slotWeekday = $('[data-role=m-weekday]');
  const slotMember = $('[data-role=m-member]');
  const slotNetWorth = $('[data-role=m-networth]');
  const slotAccounts = $('[data-role=m-accounts]');

  /** 筛选栏的静态控件只绑一次（重建的部分走委托，不需要重挂） */
  wireFilterControls();

  /* ---------------- 元数据 ---------------- */

  try {
    metaAccounts = ((await Api.listAccounts(ledger.id)).data ?? []).filter((a) => a.kind !== 'virtual');
  } catch {
    metaAccounts = [];
  }
  await Promise.all(
    ['expense', 'income', 'receivable', 'payable'].map(async (rt) => {
      try {
        catTree[rt] = (await Api.listCategories(ledger.id, { recordType: rt })).data ?? [];
      } catch {
        catTree[rt] = [];
      }
    }),
  );

  /* ---------------- 模块 1：全局筛选栏 ---------------- */

  /* ---------------- 模块 1：全局筛选栏 ---------------- */

  /**
   * 筛选栏是一条**工具条**，不是一张表单。三条关键取舍：
   *
   * ① 不给每个控件挂 label。旧版 8 个带标签的下拉排满两行、吃掉 200px+ 高度，
   *    而筛选是「改一下就看结果」的高频微调，不该占据报表页的主视觉高度。
   *    控件少且自述性强（「全部来源」「全部类型」本身就是说明）。
   *
   * ② 一级 + 二级合并成一个分类下拉。旧版要先选一级才能选二级，中间还有一次重绘；
   *    合并后用 optgroup 分组，一次点开全部可见，同时保留「整个一级」这个选项 ——
   *    否则用户没法只看一级汇总。
   *
   * ③ 条件芯片可逐个摘掉。摘要写成一句话时，想去掉其中一条得回到对应下拉去改；
   *    写成芯片后点一下就摘掉，少一次「找到控件在哪」的搜索。
   */
  function paintFilters() {
    /**
     * 分类筛选提示：无选择 → 「全部分类」；选了子分类 → 「父 › 子」；
     * 选了整个一级 → 「父（全部）」。
     */
    const catHint = () => {
      if (filters.categoryId) return categoryName(filters.categoryId);
      if (filters.parentCategoryId) return `${categoryName(filters.parentCategoryId)}（全部）`;
      return '全部分类';
    };

    /**
     * 时间段弹层的选项（本周 / 本月 / 本年 / 近12月 / 所有）。
     *
     * 账期前十一次 revision 里这一组是**并排的分段控件**，现在收进触发器：
     * 第一行的常显信息是「当前统计哪一段」，而 `‹ 2026-10 ›` 已经把它写完了，
     * 五个按钮再排一遍等于同一句话讲两遍，还把行撑到要换行。
     * 「所有」保留 —— 它是从「某个具体区间」回到「全部账单」的唯一入口。
     */
    const timePop = $('[data-role=time-pop]');
    if (timePop) {
      timePop.innerHTML =
        QUICK.map(
          (q) =>
            `<button class="st-filter__timeitem" type="button" role="menuitemradio" data-quick="${q.key}"
               aria-checked="${!filters.manualRange && filters.quick === q.key}">${esc(q.label)}</button>`,
        ).join('') +
        `<button class="st-filter__timeitem" type="button" role="menuitemradio" data-role="all"
           aria-checked="${isAllMode()}">所有</button>`;
    }

    const picks = $('[data-role=picks]');
    if (picks) {
      picks.innerHTML = `
        <select class="st-filter__pick select" id="st-f-source" aria-label="来源账户">
          <option value="">全部来源</option>
          ${metaAccounts
            .map(
              (a) =>
                `<option value="${esc(a.id)}"${filters.accountId === a.id ? ' selected' : ''}>${esc(a.name)}</option>`,
            )
            .join('')}
        </select>
        <select class="st-filter__pick select" id="st-f-type" aria-label="记账类型">
          <option value="">全部类型</option>
          ${['expense', 'income', 'receivable', 'payable']
            .map(
              (t) =>
                `<option value="${t}"${filters.types.has(t) ? ' selected' : ''}>${esc(TYPE_LABEL[t])}</option>`,
            )
            .join('')}
        </select>
        <button type="button" class="st-filter__pick st-filter__pick--cat" id="st-f-cat"
                aria-label="分类" aria-haspopup="dialog" aria-expanded="false">
          <span class="st-filter__pick-label">${esc(catHint())}</span>
          ${icon('chevron-down', 14)}
        </button>`;
    }

    /** 日期段卡：触发器文案随自定义区间状态变化；弹层里的两个日期框始终回填当前值 */
    /**
     * 日期段触发器的文案就是这条筛选的**回显**：
     * 没选 → 「日期段」（占位）；选了 → 把区间原文写出来。
     * 既然筛选结果统一回显在筛选框内，这里就不能只写一句「已选」让用户猜是哪段。
     */
    const rangeText = $('[data-role=range-text]');
    if (rangeText) {
      const on = Boolean(filters.manualRange && filters.dateFrom && filters.dateTo);
      rangeText.textContent = on ? `${filters.dateFrom} → ${filters.dateTo}` : '日期段';
      rangeText.classList.toggle('is-placeholder', !on);
    }
    const rangeTrig = $('[data-role=range-trigger]');
    if (rangeTrig) rangeTrig.setAttribute('aria-expanded', 'false');
    /**
     * ⚠️ 弹层里的起止框回填**当前生效区间**，不是只回填自定义值。
     *
     * 只填 `filters.dateFrom/To` 的话，非自定义状态下它们是空串 ——
     * 用户点开「日期段」看到的是两个空框，得从零填起。
     * 而点开日期段的心理是「在这个月的基础上改一头」，
     * 带进当前区间他只需要动一个框。
     */
    const r = activeRange();
    const from = $('#st-f-from');
    const to = $('#st-f-to');
    if (from) from.value = filters.manualRange && filters.dateFrom ? filters.dateFrom : r.from;
    if (to) to.value = filters.manualRange && filters.dateTo ? filters.dateTo : r.to;

    const kwEl = $('#st-f-kw');
    if (kwEl && kwEl.value !== filters.keyword) kwEl.value = filters.keyword;

    /** 「重置」在「所有」下也要出现：它是从「全部账单」回到本月的唯一入口 */
    const resetBtn = $('[data-role=reset]');
    if (resetBtn) resetBtn.hidden = !filters.manualRange && !hasExtraFilters() && !isAllMode();

    /**
     * 「上一账期 / 下一账期」在「所有」下**禁用**。
     * 全部账单没有可平移的边界 —— 留着可点，点了会把「所有」悄悄变成某个具体区间，
     * 而账期芯片同时从「所有」变成日期，用户只会觉得「我明明选的是所有」。
     */
    const prevBtn = $('[data-role=prev]');
    const nextBtn = $('[data-role=next]');
    if (prevBtn) prevBtn.disabled = isAllMode();
    if (nextBtn) nextBtn.disabled = isAllMode();

    paintMore();
  }

  /**
   * 「更多 / 收起」—— 手机端把「三个下拉 + 搜索框」收进折叠区。
   *
   * 状态写在 `[data-role=more-zone][data-more]` 上，**显隐交给 CSS**：
   * 桌面端这块是 `display: contents`（直接参与工具条排布），
   * 属性写了也不起作用 —— 这正是要的效果：桌面没有「更多」按钮，
   * 也就永远不会把工具条折叠掉。
   */
  function paintMore() {
    const more = $('[data-role=more]');
    const zone = $('[data-role=more-zone]');
    const n =
      filters.types.size +
      (filters.accountId ? 1 : 0) +
      (filters.parentCategoryId || filters.categoryId ? 1 : 0) +
      (filters.manualRange ? 1 : 0) +
      (filters.keyword ? 1 : 0);
    if (more) {
      const label = more.querySelector('[data-role=more-label]');
      if (label) label.textContent = moreOpen ? '收起' : n ? `更多 · ${n}` : '更多';
      more.setAttribute('aria-expanded', String(moreOpen));
      more.classList.toggle('is-on', n > 0);
    }
    if (zone) zone.dataset.more = moreOpen ? 'on' : 'off';
  }

  function setMore(open) {
    moreOpen = open;
    paintMore();
  }

  /** 日期段弹层：弹出 / 收起（切换 hidden） */
  function toggleRangePop() {
    const pop = $('[data-role=range-pop]');
    const trig = $('[data-role=range-trigger]');
    if (!pop) return;
    const willOpen = pop.hasAttribute('hidden');
    if (willOpen) {
      closeTimePop();
      pop.removeAttribute('hidden');
    } else {
      pop.setAttribute('hidden', '');
    }
    if (trig) trig.setAttribute('aria-expanded', String(willOpen));
  }

  /** 日期段弹层：收起（不改筛选） */
  function closeRangePop() {
    const pop = $('[data-role=range-pop]');
    const trig = $('[data-role=range-trigger]');
    if (pop) pop.setAttribute('hidden', '');
    if (trig) trig.setAttribute('aria-expanded', 'false');
  }

  /**
   * 时间段弹层：弹出 / 收起。
   *
   * 两个弹层互斥：打开账期选项时要把日期段收回来 —— 它们都从第一行向下展开，
   * 同时开着会互相压住下半截。
   */
  function toggleTimePop() {
    const pop = $('[data-role=time-pop]');
    const trig = $('[data-role=time-trigger]');
    if (!pop) return;
    const willOpen = pop.hasAttribute('hidden');
    if (willOpen) {
      closeRangePop();
      pop.removeAttribute('hidden');
    } else {
      pop.setAttribute('hidden', '');
    }
    if (trig) trig.setAttribute('aria-expanded', String(willOpen));
  }

  /** 时间段弹层：收起（不改筛选） */
  function closeTimePop() {
    const pop = $('[data-role=time-pop]');
    const trig = $('[data-role=time-trigger]');
    if (pop) pop.setAttribute('hidden', '');
    if (trig) trig.setAttribute('aria-expanded', 'false');
  }

  /**
   * 事件统一**委托**到筛选区容器上，只绑一次。
   *
   * 为什么委托：账期选项与分类按钮都是 paintFilters 重建出来的，
   * 重建后逐个 addEventListener 会得到「同一个按钮挂了 N 次」的重复触发；
   * 绑在不变的容器上则无论内部怎么重建都只有一份监听器。
   */
  function wireFilterControls() {
    const root = $('.st-filter');
    if (!root) return;

    /**
     * 戳一下空白收起第一行那两个弹层。
     *
     * ⚠️ 两个都要判：只写日期段的话，账期选项弹层会被留屏幕上，
     * 而它渲染在「更多」按钮上方——再去点「更多」第一下先关窗， 看着像按钮失灵。
     */
    if (!popOutsideBound) {
      popOutsideBound = true;
      document.addEventListener('click', (e) => {
        const rangePop = $('[data-role=range-pop]');
        if (rangePop && !rangePop.hasAttribute('hidden') && !e.target.closest('[data-role=range-card]')) {
          closeRangePop();
        }
        const timePop = $('[data-role=time-pop]');
        if (timePop && !timePop.hasAttribute('hidden') && !e.target.closest('[data-role=time-card]')) {
          closeTimePop();
        }
      });
    }

    root.addEventListener('click', (e) => {
      const quick = e.target.closest('[data-quick]');
      if (quick) {
        filters.quick = quick.dataset.quick;
        filters.manualRange = false;
        filters.dateFrom = '';
        filters.dateTo = '';
        closeTimePop();
        paintFilters();
        load();
        return;
      }
      /**
       * 「所有」：清空账期约束，按全部账单统计。
       */
      if (e.target.closest('[data-role=all]')) {
        filters.quick = 'all';
        filters.manualRange = false;
        filters.dateFrom = '';
        filters.dateTo = '';
        closeTimePop();
        paintFilters();
        load();
        return;
      }
      /* 账期文字：弹出 / 收起时间段选项 */
      if (e.target.closest('[data-role=time-trigger]')) {
        toggleTimePop();
        return;
      }
      /* 日期段触发器：弹出 / 收起日期选择器 */
      if (e.target.closest('[data-role=range-trigger]')) {
        toggleRangePop();
        return;
      }
      /* 确定：读起止日期，写回自定义区间并生效 */
      if (e.target.closest('[data-role=range-apply]')) {
        const f = $('#st-f-from')?.value ?? '';
        const t = $('#st-f-to')?.value ?? '';
        if (!f || !t) {
          closeRangePop();
          return;
        }
        filters.dateFrom = f;
        filters.dateTo = t;
        filters.manualRange = true;
        filters.quick = 'custom';
        closeRangePop();
        paintFilters();
        load();
        return;
      }
      /* 取消：仅收起，不改变筛选 */
      if (e.target.closest('[data-role=range-cancel]')) {
        closeRangePop();
        return;
      }
      if (e.target.closest('#st-f-cat')) {
        openCatModal();
        return;
      }
      if (e.target.closest('[data-role=more]')) {
        setMore(!moreOpen);
        return;
      }
      if (e.target.closest('[data-role=collapse]')) {
        setMore(false);
        return;
      }
      if (e.target.closest('[data-role=reset]')) {
        filters.quick = 'month';
        filters.manualRange = false;
        filters.dateFrom = '';
        filters.dateTo = '';
        filters.types = new Set();
        filters.accountId = '';
        filters.parentCategoryId = '';
        filters.categoryId = '';
        filters.keyword = '';
        paintFilters();
        load();
        return;
      }
    });

    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.id === 'st-f-source') {
        filters.accountId = t.value;
        paintFilters();
        load();
        return;
      }
      if (t.id === 'st-f-type') {
        filters.types = t.value ? new Set([t.value]) : new Set();
        filters.parentCategoryId = '';
        filters.categoryId = '';
        paintFilters();
        load();
        return;
      }
      /* 日期段的两个日期框只在「确定」时提交，这里不再即时生效 */
    });

    let kwTimer = null;
    root.addEventListener('input', (e) => {
      if (e.target.id !== 'st-f-kw') return;
      const v = e.target.value.trim();
      clearTimeout(kwTimer);
      kwTimer = setTimeout(() => {
        if (filters.keyword === v) return;
        filters.keyword = v;
        paintMore();
        load();
      }, 400);
    });
  }

  /* ---------------- 模块 1b：分类树 modal ---------------- */

  /**
   * 分类筛选从「超长的全部分类下拉」改为**模态树状逐级筛选**。
   *
   * 为什么是模态而不是内联下拉：
   * 旧版 `#st-f-cat` 把「一级 + 二级」全塞进一个 select（optgroup），
   * 分类一多就长得超出视口、且无法在二级之间快速跳转。
   * 改成居中弹窗 + 压暗遮罩，内部用树状结构（类型 → 一级 → 二级）逐级展开，
   * 既解决长度问题，也让「看整个大类」与「只看某个二级」两种意图都一目了然。
   *
   * 复用既有 `.modal` 设计系统（`.modal / .modal__scrim / .modal__panel`），
   * 桌面端居中、移动端自动变为底部 sheet（见 `app.css` 的 `.modal` 媒体查询）。
   */

  /** 哪些类型要作为树顶展示：单选某类型只看该类型；未选 / 多选则四个类型都列出来 */
  const catTypeKeys = () =>
    filters.types.size === 1 ? [[...filters.types][0]] : ['expense', 'income', 'receivable', 'payable'];

  /** 已展开的一级分类（会话内记忆，关弹窗不清） */
  let expandedParents = new Set();

  function catNodeHtml(p, typeKey) {
    const kids = p.children ?? [];
    const isOpen = expandedParents.has(p.id);
    const selParent = filters.parentCategoryId === p.id && !filters.categoryId;
    const top = `
      <div class="cat-node cat-node--parent${selParent ? ' is-sel' : ''}">
        <button class="cat-node__toggle" type="button" data-act="toggle" data-id="${esc(p.id)}"
                aria-label="展开或收起" aria-expanded="${isOpen}">${icon(isOpen ? 'chevron-down' : 'chevron', 14)}</button>
        <button class="cat-node__label" type="button" data-act="pick-parent" data-type="${esc(typeKey)}" data-id="${esc(p.id)}">
          <span class="cat-node__name">${esc(p.name)}</span>
          <span class="cat-node__tag">全部</span>
        </button>
        ${kids.length ? `<span class="cat-node__count">${kids.length}</span>` : ''}
      </div>`;
    const children = isOpen && kids.length
      ? kids
          .map((c) => {
            const sel = filters.categoryId === c.id;
            return `<div class="cat-node cat-node--child${sel ? ' is-sel' : ''}">
              <button class="cat-node__label" type="button" data-act="pick-child" data-type="${esc(typeKey)}" data-id="${esc(c.id)}">
                <span class="cat-node__name">${esc(c.name)}</span>
              </button>
            </div>`;
          })
          .join('')
      : '';
    return top + children;
  }

  function paintCatTree() {
    const body = $('[data-role=cat-tree]');
    if (!body) return;
    const keys = catTypeKeys();
    const showTypeHeaders = keys.length > 1;
    body.innerHTML = keys
      .map((tk) => {
        const list = catTree[tk] ?? [];
        const header = showTypeHeaders ? `<div class="cat-type">${esc(TYPE_LABEL[tk] ?? tk)}</div>` : '';
        const nodes = list.length
          ? list.map((p) => catNodeHtml(p, tk)).join('')
          : `<div class="cat-empty">该类型暂无分类</div>`;
        return header + nodes;
      })
      .join('');
  }

  function onCatKeydown(e) {
    if (e.key === 'Escape') closeCatModal();
  }

  function openCatModal() {
    ensureCatModal();
    // 自动展开当前选择所在的枝
    if (filters.parentCategoryId) expandedParents.add(filters.parentCategoryId);
    else if (filters.categoryId) {
      for (const list of Object.values(catTree)) {
        for (const p of list) {
          if ((p.children ?? []).some((c) => c.id === filters.categoryId)) {
            expandedParents.add(p.id);
            break;
          }
        }
      }
    }
    paintCatTree();
    const m = $('.cat-modal');
    if (m) m.hidden = false;
    $('#st-f-cat')?.setAttribute('aria-expanded', 'true');
    frame.addEventListener('keydown', onCatKeydown);
  }

  function closeCatModal() {
    const m = $('.cat-modal');
    if (m) m.hidden = true;
    $('#st-f-cat')?.setAttribute('aria-expanded', 'false');
    frame.removeEventListener('keydown', onCatKeydown);
  }

  /** 懒构建一次，挂在 frame 上（切页时随 frame 一起被回收） */
  function ensureCatModal() {
    if ($('.cat-modal')) return;
    const wrap = document.createElement('div');
    wrap.className = 'modal cat-modal';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', '选择分类');
    wrap.hidden = true;
    wrap.innerHTML = `
      <div class="modal__scrim" data-role="cat-close"></div>
      <div class="modal__panel" role="document">
        <div class="modal__head">
          <h2 class="modal__title">选择分类</h2>
          <button class="modal__close" type="button" aria-label="关闭" data-role="cat-close">${icon('close', 18)}</button>
        </div>
        <div class="modal__body cat-tree" data-role="cat-tree"></div>
        <div class="modal__foot">
          <button class="btn btn--ghost btn--sm" type="button" data-role="cat-clear">清除分类</button>
          <button class="btn btn--primary btn--sm" type="button" data-role="cat-close">完成</button>
        </div>
      </div>`;
    frame.appendChild(wrap);

    // 关闭：遮罩 / 完成 / 关闭按钮
    wrap.addEventListener('click', (e) => {
      if (e.target.closest('[data-role=cat-close]')) {
        closeCatModal();
        return;
      }
      if (e.target.closest('[data-role=cat-clear]')) {
        filters.parentCategoryId = '';
        filters.categoryId = '';
        closeCatModal();
        paintFilters();
        load();
        return;
      }
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const id = act.dataset.id;
      const type = act.dataset.type;
      if (act.dataset.act === 'toggle') {
        if (expandedParents.has(id)) expandedParents.delete(id);
        else expandedParents.add(id);
        paintCatTree();
        return;
      }
      if (act.dataset.act === 'pick-parent') {
        filters.types = new Set([type]);
        filters.parentCategoryId = id;
        filters.categoryId = '';
        closeCatModal();
        paintFilters();
        load();
        return;
      }
      if (act.dataset.act === 'pick-child') {
        filters.types = new Set([type]);
        filters.categoryId = id;
        filters.parentCategoryId = '';
        closeCatModal();
        paintFilters();
        load();
      }
    });
  }

  /* ---------------- 模块 2：账期切换器 ---------------- */

  function paintPeriod() {
    const r = activeRange();
    const el = $('[data-role=period-label]');
    if (el) el.textContent = periodLabel(r);
  }
  /**
   * 左右键的平移粒度 = 当前账期类型。
   *
   * ⚠️ 手填过日期（`manualRange`）之后就不再有「账期类型」这回事了，
   * 那种情况交回 `shiftRange` 按跨度退化 —— 用户自己圈的一段，
   * 「按整月跳」反而不是他要的（他圈的可能就是 8 天）。
   * 「所有 / 自定义」同理没有类型可言。
   */
  const stepGranularity = () => {
    if (filters.manualRange) return undefined;
    return filters.quick === 'week' || filters.quick === 'month' || filters.quick === 'year'
      ? filters.quick
      : undefined;
  };

  $('[data-role=prev]')?.addEventListener('click', () => {
    const r = shiftRange(activeRange(), -1, stepGranularity());
    filters.dateFrom = r.from;
    filters.dateTo = r.to;
    filters.manualRange = true;
    paintFilters();
    load();
  });
  $('[data-role=next]')?.addEventListener('click', () => {
    const r = shiftRange(activeRange(), 1, stepGranularity());
    filters.dateFrom = r.from;
    filters.dateTo = r.to;
    filters.manualRange = true;
    paintFilters();
    load();
  });

  /* ---------------- 导出 ---------------- */

  $('[data-role=export]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '导出中';
    try {
      const res = await Api.exportStatsCsv(ledger.id, queryOf());
      // 复用统一下载工具：入 DOM + 异步 revoke（这里原本是同步 revoke，同款隐患）
      // 「所有」下 from/to 皆空，文件名会退化成「报表--.csv」，显式给个可读的名字
      const fname = isAllMode() ? '报表-所有.csv' : `报表-${activeRange().from}-${activeRange().to}.csv`;
      downloadTextFile(fname, res.raw ?? '', {
        mime: 'text/csv;charset=utf-8',
        throwOnEmpty: true,
      });
      toast('已导出 CSV', 'success');
    } catch (err) {
      toast(err?.message ?? '导出失败', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });

  /* ---------------- 净资产快照：补拍（事件委托，卡片每次重建都生效） ---------------- */

  frame.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action=backfill-nw]');
    if (!btn || btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '补拍中…';
    try {
      const res = await Api.backfillNetWorthSnapshots(ledger.id);
      const created = Number(res?.data?.created ?? 0);
      const nw = await Api.statsNetWorth(ledger.id, 12).then((r) => r.data).catch(() => []);
      paintNetWorth(nw);
      toast(created > 0 ? `已补拍 ${created} 个月快照` : '历史快照已是最新', 'success');
    } catch (err) {
      toast(err?.message ?? '补拍失败', 'error');
      btn.disabled = false;
      btn.textContent = label;
    }
  });

  /* ---------------- 通用：区块外壳 ---------------- */

  const section = (title, sub, body, extraClass = '', action = '') =>
    `<div class="section__head">
       <div class="section__headtext">
         <h2 class="tt-body-strong">${esc(title)}</h2>
         ${sub ? `<span class="tt-fine-print">${esc(sub)}</span>` : ''}
       </div>
       ${action}
     </div>
     <div class="card ${extraClass}${body.includes('chart-svg') ? ' chart-card' : ''}">${body}</div>`;

  /* ---------------- 模块 3：KPI 卡 ---------------- */

  function paintKpi(sum, recv, pay) {
    /**
     * ⚠️ 字段名必须照 `summary()` 的真实返回取。
     *
     * 第一版写成 `sum.period.income`（沿用了概览页 `accountSummary().period` 的形状），
     * 而 `stats/summary` 返回的是**扁平**的 `totalIncome / totalExpense / netBalance`。
     * 取错的后果不是报错，是**四张卡全显示 0** —— 页面看起来正常，
     * 只有「这个月明明有收入为什么显示 0」这一个疑点，而用户会怀疑是自己的数据错了。
     */
    const income = Number(sum.totalIncome ?? 0);
    const expense = Number(sum.totalExpense ?? 0);
    const net = Number(sum.netBalance ?? 0);
    const expenseCount = Number(sum.expenseCount ?? 0);
    const incomeCount = Number(sum.incomeCount ?? 0);
    const cnt = expenseCount + incomeCount;
    const avg = expenseCount > 0 ? expense / expenseCount : 0;
    /** 结余率 = 净结余 / 收入。收入为 0 时给「—」而不是 0%（0% 会被读成「全花光了」） */
    const saveRate = income > 0 ? ((net / income) * 100).toFixed(1) : null;
    const cash = Number(sum.netAssets ?? 0);

    const card = (label, value, sub, href) => `
      <a class="kpi-card" href="${esc(href)}" data-link>
        <span class="kpi-card__label">${esc(label)}</span>
        <span class="kpi-card__value tnum">${esc(value)}</span>
        <span class="kpi-card__sub">${esc(sub)}</span>
      </a>`;

    /**
     * 4 张卡**直接**作为 12 栅格的栅格项（外层容器用 display:contents），
     * 不再套一层 12 列嵌套栅格。
     *
     * 嵌套栅格要重复算一遍列宽：父级改列间距时子级必须同步改，
     * 只要漏改一次，KPI 卡就会与下面的卡片错开半列，而这种错位
     * 在视觉上非常轻（1~2px），不对照栅格线看不出来，但整页会「发飘」。
     */
    slotKpi.innerHTML = `
      ${card('总收入', money(income), `${incomeCount} 笔`, txHref({ recordType: 'income' }))}
      ${card(
        '净支出',
        money(expense),
        saveRate === null ? '本期无收入' : `结余率 ${saveRate}%`,
        txHref({ recordType: 'expense' }),
      )}
      ${card('笔数与平均每笔', `${cnt} 笔`, `支出平均 ${money(avg)}`, txHref())}
      ${card('期末现金', money(cash), `待收 ${money(recv)} · 待付 ${money(pay)}`, '/accounts')}`;
  }

  /* ---------------- 模块 4：周期对比表 ---------------- */

  function paintCompare(sum, cmp, yoy) {
    const cur = {
      expense: Number(sum.totalExpense ?? 0),
      income: Number(sum.totalIncome ?? 0),
      net: Number(sum.netBalance ?? 0),
    };
    const prev = {
      expense: Number(cmp?.previous?.expense ?? cmp?.prev?.expense ?? 0),
      income: Number(cmp?.previous?.income ?? cmp?.prev?.income ?? 0),
      net: Number(cmp?.previous?.net ?? cmp?.prev?.net ?? 0),
    };
    const ly = {
      expense: Number(yoy?.previous?.expense ?? 0),
      income: Number(yoy?.previous?.income ?? 0),
      net: Number(yoy?.previous?.net ?? 0),
    };
    const diff = (a, b) => (b === 0 ? '—' : `${a - b >= 0 ? '+' : ''}${money(a - b)}`);

    /**
     * ⚠️ 差异**必须用中性色 + 箭头**，不能套收支配色（`is-pos` / `is-neg`）。
     *
     * 为什么：`is-neg` 是红、`is-pos` 是绿，而这里的差异既可能是「支出」也可能是
     * 「收入」。给支出行染绿等于说「这个月多花了 ¥2,792，很好」——
     * 那是一句假话，而且是**看起来很像信息的假话**（用户会当真）。
     *
     * 语义色只给「有确定好坏含义的有符号数字」（净结余、涨跌额）。
     * 差异的方向用箭头表达，好坏留给用户自己判断 —— 平台的立场是**不给判断**。
     */
    const diffText = (a, b) => {
      if (b === 0) return '—';
      const d = a - b;
      return `${d > 0 ? '↑' : d < 0 ? '↓' : '→'} ${diff(a, b)}`;
    };

    /**
     * 这张卡只跨 **4 栅格**，可用宽度约 318px。
     *
     * 6 列（项目/本周期/上期/环比/去年同期/同比）平铺时每列只有 53px，
     * 而「¥4,102.00」要 68px —— 于是金额**互相盖住**：
     * 页面上看到的是「¥4,102.001,310.00+¥2,792.00」，看起来像数字算错了。
     *
     * 所以拆成两层：主行给「本周期 + 环比」（最常看的两列），
     * 副行用一行小字交代「上期 / 去年同期 / 同比」。
     * 信息一个没少，宽度减到 3 列。
     */
    const row = (label, key) => `
      <div class="cmp-item">
        <div class="cmp-row">
          <span class="cmp-row__label">${esc(label)}</span>
          <span class="cmp-row__num tnum">${esc(money(cur[key]))}</span>
          <span class="cmp-row__num tnum">${esc(diffText(cur[key], prev[key]))}</span>
        </div>
        <p class="cmp-row__sub">
          上期 ${esc(money(prev[key]))} · 去年同期 ${esc(money(ly[key]))} · 同比 ${esc(diffText(cur[key], ly[key]))}
        </p>
      </div>`;

    slotCmp.innerHTML = section(
      '周期对比',
      '本周期 / 上期 / 去年同期',
      `<div class="cmp-table">
        <div class="cmp-row cmp-row--head">
          <span class="cmp-row__label">项目</span>
          <span class="cmp-row__num">本周期</span>
          <span class="cmp-row__num">环比</span>
        </div>
        ${row('支出', 'expense')}
        ${row('收入', 'income')}
        ${row('总结余', 'net')}
      </div>`,
    );
  }

  /* ---------------- 模块 5 / 6 / 7 / 8 / 9 / 10 / 11 ---------------- */

  function paintTrend12(rows) {
    const data = (rows ?? []).map((r) => {
      const period = String(r.period ?? r.date ?? r.label ?? '');
      // period 形如 "2026-10"；label 是后端给的 "10月"，优先用它（跨年会标出年份语义）
      const label = r.label ?? (period.length >= 7 ? `${Number(period.slice(5, 7))}月` : period);
      const monthStart = period.length >= 7 ? `${period.slice(0, 7)}-01` : '';
      return {
        label,
        income: Number(r.income ?? 0),
        expense: Number(r.expense ?? 0),
        net: Number(r.net ?? Number(r.income ?? 0) - Number(r.expense ?? 0)),
        /** 下钻到**整个月**，不是某一天 */
        dateFrom: monthStart,
        dateTo: monthStart && period.length >= 7
          ? new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0).toISOString().slice(0, 10)
          : '',
      };
    });
    slotTrend12.innerHTML = section(
      '近 12 个月收支趋势',
      '柱为收支，虚线为结余',
      groupedBars(data, {
        hrefOf: (d) => txHref({ dateFrom: d.dateFrom, dateTo: d.dateTo }),
        tipOf: (d) => ({
          title: d.label,
          lines: [
            `收入 ${money(d.income)}`,
            `支出 ${money(d.expense)}`,
            `结余 ${money(d.net)}`,
          ],
        }),
      }),
    );
  }

  function paintDonut(cat) {
    const rows = (cat ?? []).map((c) => ({ ...c, amount: c.amount, name: c.name }));
    const total = rows.reduce((a, r) => a + Number(r.amount ?? 0), 0);
    /**
     * 图心写「笔数」而不是再写一遍金额：金额已由图例首行「支出合计」承担，
     * 两处同值会被读成两张不同的合计（尤其只有一个分类时，图心、合计、分类行
     * 三个金额一模一样，卡里像复制粘贴）。笔数是图例没有的信息，互补不重复。
     */
    const txCount = rows.reduce((a, r) => a + (Number(r.count) || 0), 0);
    slotDonut.innerHTML = section(
      '支出构成',
      '点分类看它的账单',
      donut(rows, {
        centerLabel: '支出合计',
        centerValue: txCount ? `${txCount} 笔` : `${rows.length} 项`,
        totalText: money(total),
        totalLabel: '支出合计',
        max: 7,
        hrefOf: (c) => txHref({ recordType: 'expense', categoryId: c.categoryId ?? c.id }),
        /**
         * 悬停提示：名称 · 金额 · 占比（需求 2 / 3）。
         * 占比在**这里**算而不是复用后端的 ratio —— 环形图的扇区角度是按
         * 「过滤掉 0 值后的合计」算的，用别的分母会让「提示里的百分比」
         * 与「图上这块扇形的大小」对不上，而用户对不上时只会怀疑数字是错的。
         */
        tipOf: (c) => ({
          title: c.name,
          lines: [
            money(c.amount),
            `占比 ${total > 0 ? ((Number(c.amount) / total) * 100).toFixed(1) : '0.0'}%`,
            c.count ? `${c.count} 笔` : '',
          ].filter(Boolean),
        }),
      }),
    );
  }

  /**
   * 模块 5b：分类排行（层级钻取）。
   *
   * 三处与旧版不同：
   *
   * ① **不再截断到 8 条** —— 旧版 `.slice(0, 8)` 直接把第 9 名之后丢掉，
   *    用户数着数着发现「餐饮之后就没了」，会当成统计坏了。
   *    现在全量渲染 + 超过 8 条折叠（默认收起，可手动展开、展开后限高滚动）。
   *
   * ② **跟着「类型」筛选走** —— 旧版写死 `recordType: 'expense'`，
   *    筛「收入」时这张卡仍然算支出，与页面其余部分口径矛盾。
   *    后端 `byCategory` 只认 expense / income，所以单选「收入」→ 收入，其余 → 支出。
   *
   * ③ **点一级下钻二级** —— 二级数据直接取 level=1 响应里已经带好的
   *    `children`（同一条 SQL、同一套筛选聚合出来的），不再单独发请求：
   *    既快，也避免两次请求的条件漂移导致「下钻后的和 ≠ 一级的小计」。
   */
  const RANK_COLLAPSE_AT = 8;
  let rankType = 'expense';
  let rankLevel = 1;
  let rankParent = null;
  let rankRows = [];

  /** 排行按哪个方向统计：类型筛选单选「收入」时看收入，其余一律看支出 */
  const rankTypeOf = () =>
    filters.types.size === 1 && filters.types.has('income') ? 'income' : 'expense';

  /** 有金额才进排行：0 元分类列出来只会稀释占比、把真正的头部挤下去 */
  const rankWithAmount = (list) =>
    (list ?? [])
      .filter((c) => Number(c.amount ?? 0) > 0)
      .sort((a, b) => Number(b.amount ?? 0) - Number(a.amount ?? 0));

  function paintRank(cat) {
    rankType = rankTypeOf();
    rankRows = rankWithAmount(cat);
    rankLevel = 1;
    rankParent = null;
    renderRank();
  }

  function renderRank() {
    const typeLabel = rankType === 'income' ? '收入' : '支出';
    const isChild = rankLevel === 2 && rankParent;
    const src = isChild ? rankWithAmount(rankParent.children) : rankRows;
    const total = src.reduce((a, r) => a + Number(r.amount ?? 0), 0);

    const rows = src.map((c, i) => ({
      name: c.name,
      amount: money(c.amount),
      count: c.count ?? 0,
      ratio: total > 0 ? (Number(c.amount) / total) * 100 : 0,
      dot: PALETTE[i % PALETTE.length],
      /**
       * 一级**不给 href**：点它是「下钻」，不是跳走 —— 跳走后用户就回不到
       * 这张排行卡了（他本来是在看结构，不是在看某一笔）。
       * 二级才给 href：此时再点就是「看这个分类的账单」，是合理的终点。
       */
      href: isChild ? txHref({ recordType: rankType, categoryId: c.categoryId ?? c.id }) : null,
    }));

    const title = isChild ? '分类排行 · 二级分类' : '分类排行 · 一级分类';
    const sub = isChild
      ? `${rankParent.name} 的二级分类 · 按${typeLabel}金额降序`
      : `按${typeLabel}统计 · 点分类下钻看二级`;

    /**
     * 标题行右侧动作区：两个按钮**并排**，各自独立判断要不要出现。
     *
     * ① 「返回一级分类」只在二级出现 —— 返回是二级专属动作，
     *    一级没有「上一层」可返回，硬塞一个恒灰的按钮是噪音。
     * ② 「展开」只在**真的有得展开**时出现（行数超过折叠阈值）。
     *    没有折叠就没有展开；常年显示一个点了也没反应的按钮，
     *    比不显示更糟 —— 用户会以为它坏了。
     *
     * 两条各自成立，所以二级会同时看到「返回」+「展开」，这正是二级该有的样子
     * （既回得去，也能看全）。折叠控件统一放在标题行而非卡片底部：
     * 它是**这张卡的状态开关**，不是列表内容的一部分。
     *
     * 文案只用「展开 / 收起」两字：状态由**当前该做什么**表达，
     * 不再把总数写进按钮（「展开全部（共 12 项）」在收起时要变成「收起」，
     * 两个状态长短差太多，按钮会跟着抖一下宽度）。
     */
    const acts = [
      isChild
        ? `<button type="button" class="rank-back" data-role="rank-back">返回一级分类</button>`
        : '',
      rows.length > RANK_COLLAPSE_AT
        ? `<button type="button" class="rank-more" data-role="rank-toggle" aria-expanded="false">
             <span data-role="rank-toggle-label">展开</span>
           </button>`
        : '',
    ]
      .filter(Boolean)
      .join('');
    const action = acts ? `<div class="rank-head-acts">${acts}</div>` : '';

    slotRank.innerHTML = section(
      title,
      sub,
      rankTable(rows, {
        nameTitle: '分类',
        collapseAfter: RANK_COLLAPSE_AT,
        /** 展开控件已移到标题行，抑制内置的同名按钮，避免一页出现两个「展开全部」 */
        suppressMore: true,
      }),
      '',
      action,
    );
    wireRank(isChild, src);
  }

  function wireRank(isChild, src) {
    /* ---- 折叠 / 展开 ---- */
    const toggle = slotRank.querySelector('[data-role=rank-toggle]');
    if (toggle) {
      const table = slotRank.querySelector('.rank-table');
      toggle.addEventListener('click', () => {
        const open = !table.classList.contains('is-expanded');
        table.classList.toggle('is-expanded', open);
        toggle.setAttribute('aria-expanded', String(open));
        const label = toggle.querySelector('[data-role=rank-toggle-label]');
        if (label) label.textContent = open ? '收起' : '展开';
      });
    }

    /* ---- 返回一级 ---- */
    const back = slotRank.querySelector('[data-role=rank-back]');
    if (back) {
      back.addEventListener('click', () => {
        rankLevel = 1;
        rankParent = null;
        renderRank();
      });
    }

    /* ---- 二级：行是链接，跳该分类的账单 ---- */
    if (isChild) {
      slotRank.querySelectorAll('[data-href]').forEach((el) => {
        const jump = () => go(el.dataset.href);
        el.addEventListener('click', jump);
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            jump();
          }
        });
      });
      return;
    }

    /* ---- 一级：点行下钻到它的二级 ---- */
    slotRank.querySelectorAll('.rank-table__rows .rank-row').forEach((el, i) => {
      const parent = src[i];
      if (!parent) return;
      el.classList.add('is-clickable');
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      const drill = () => {
        const kids = rankWithAmount(parent.children);
        /** 没有二级分类（纯一级记账）时下钻是个空列表 —— 退化成跳账单，别给空卡 */
        if (!kids.length) {
          go(txHref({ recordType: rankType, categoryId: parent.categoryId ?? parent.id }));
          return;
        }
        rankLevel = 2;
        rankParent = parent;
        renderRank();
      };
      el.addEventListener('click', drill);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          drill();
        }
      });
    });
  }

  function paintDaily(points) {
    slotDaily.innerHTML = section(
      '每日支出趋势',
      '红点为异常峰值，点它看当日流水',
      lineChart(points ?? [], {
        ariaLabel: '每日支出',
        hrefOf: (p) => txHref({ dateFrom: p.date, dateTo: p.date }),
        tipOf: (p) => ({ title: p.date ?? p.label, lines: [`支出 ${money(p.value)}`] }),
      }),
    );
  }

  function paintWeekday(rows) {
    /**
     * 聚合范围**跟随全局账期**，卡片内不再有自己的「本月 / 近3月 / 全年」切换器。
     *
     * 为什么删掉它：报表页已经在顶部有账期筛选，卡片里再放一个只有这一张图
     * 认的独立范围，会出现「筛了 10 月、这张图却是近 3 月」这种页面内部
     * 互相矛盾的状态 —— 而用户不容易发现，只会觉得数字不对。
     * 一张图的口径必须与它所在页面的口径一致。
     */
    const data = (rows ?? []).map((r) => ({
      label: r.label,
      value: Number(r.expense ?? 0),
      count: r.count,
    }));
    const total = data.reduce((a, r) => a + r.value, 0);
    slotWeekday.innerHTML = section(
      '星期消费分布',
      '按当前账期统计',
      bars(data, {
        ariaLabel: '星期分布',
        tipOf: (r) => ({
          title: r.label,
          lines: [
            `支出 ${money(r.value)}`,
            `占比 ${total > 0 ? ((r.value / total) * 100).toFixed(1) : '0.0'}%`,
            `${r.count ?? 0} 笔`,
          ],
        }),
      }),
    );
  }

  function paintMember(rows) {
    const items = (rows ?? []).map((r) => ({
      ...r,
      name: r.memberName,
      amount: r.expense,
    }));
    const total = items.reduce((a, r) => a + Number(r.amount ?? 0), 0);
    slotMember.innerHTML = section(
      '成员消费',
      '按记录人统计',
      pie(items, {
        hrefOf: (r) => txHref({ memberId: r.memberId }),
        ariaLabel: '成员消费占比',
        totalLabel: '合计',
        valueText: (r) => money(r.amount),
        legendExtraOf: (r) => `${r.count ?? 0} 笔`,
        tipOf: (r) => ({
          title: r.name,
          lines: [
            money(r.amount),
            `占比 ${total > 0 ? ((Number(r.amount) / total) * 100).toFixed(1) : '0.0'}%`,
            `${r.count ?? 0} 笔`,
          ],
        }),
        footnote: '口径为「记录人」，不是消费人。',
      }),
    );
  }

  /**
   * 个人账本「成员消费」的替代卡：**本期录入汇总**（列表形式）。
   *
   * 个人账本没有「成员」维度，原饼图无意义。改为在所选筛选范围内呈现五项
   * 账务指标，字段顺序与财务报表的阅读顺序一致（先流出、再流入、再调整、最后结论）。
   *
   * ## 口径（严格遵循 `docs/03 §1.5` 净结余 + `§1.6` 冲减）
   *
   *   支出总额   = Σ支出正常 − Σ支出冲减（`periodFlow().expense`）
   *   收入总额   = Σ收入正常 − Σ收入冲减（`periodFlow().income`）
   *   折扣合计   = Σ(支出+收入)discount − 冲减侧
   *   手续费合计 = Σ(支出+收入)fee     − 冲减侧
   *   净额       = 收入总额 − 支出总额
   *
   * ⚠️ 净额**不是**「Σ actualAmount」。后者会把转账、应收、应付算进来，
   * 而这三类在 `§1.5` 里明确**不计入净结余**（转账只是账户间搬家，
   * 应收应付是债权债务，都不改变净资产）。
   *
   * ## 为什么用「列表」而不是一排卡片
   *
   * 这五项不是并列的五个指标，而是**一条计算链**：前四项推导出第五项。
   * 铺成 2×2 的卡片网格后，阅读顺序变成「左上→右上→左下→右下」，
   * 「净额」落在角落，看不出它是前四项的结论。竖排列表 + 净额收尾并加重，
   * 才是「先明细、后结论」的读法。
   */
  function paintPersonalSummary(s) {
    /**
     * ⚠️ 永远渲染，不依赖 `s` 是否取到。
     * 之前只在 `if (sum)` 时绘制，一旦 `statsSummary` 请求失败（catch → null）
     * 整张卡片就**空白**，用户看到的是「本期录入汇总无数据」。
     * 现在无论 `sum` 是否到位都画：缺失就显示 ¥0.00，至少给出一个可读的空态，
     * 而不是一块缺失的卡片。
     *
     * 同时做 NaN 兜底：`summary()` 返回的是分数字符串，经 `Number()` 转换后
     * 必须是有限数；任何非有限值都回落到 0，避免「¥ NaN」这类脏值。
     */
    const num = (v) => {
      const n = Number(v ?? 0);
      return Number.isFinite(n) ? n : 0;
    };
    /** 顺序即财务报表的阅读顺序：流出 → 流入 → 调整项 → 结论 */
    const expense = num(s?.totalExpense);
    const income = num(s?.totalIncome);
    const discount = num(s?.totalDiscount);
    const fee = num(s?.totalFee);
    const net = num(s?.netAmount);

    /**
     * 一行 = 标签（+ 口径小字） + 金额。
     *
     * `signed` 只给净额：它是唯一**可能为负**的项，也是唯一需要读者
     * 立刻判断「是赚还是亏」的项。其余四项是「发生额」，按财务惯例一律正数，
     * 加 `+` 号反而会让「支出 3000」读起来像「收入 3000」。
     */
    const row = (label, value, { note = '', signed = false, strong = false } = {}) => {
      const tone = signed ? (value > 0 ? ' is-pos' : value < 0 ? ' is-neg' : '') : '';
      return `
      <div class="st-sum-row${strong ? ' st-sum-row--total' : ''}">
        <span class="st-sum-row__label">
          <span class="st-sum-row__name">${esc(label)}</span>${note ? `<span class="st-sum-row__note">${esc(note)}</span>` : ''}
        </span>
        <span class="st-sum-row__value tnum${tone}">${esc(signed ? signedMoney(value) : money(value))}</span>
      </div>`;
    };

    slotMember.innerHTML = section(
      '本期录入汇总',
      '所选筛选范围内',
      `<div class="st-sum-list">
        ${row('支出总额', expense, { note: '已扣退款冲减' })}
        ${row('收入总额', income, { note: '已扣退款冲减' })}
        ${row('折扣合计', discount)}
        ${row('手续费合计', fee)}
        ${row('净额', net, { note: '净收入 − 净支出', signed: true, strong: true })}
      </div>`,
    );
  }

  function paintNetWorth(series) {
    const data = (series ?? []).map((s) => ({
      label: s.label ?? String(s.snapshotDate ?? '').slice(5),
      /** 资产保留有符号（可能为负，如透支）；负债后端返回负余额，图表取金额绝对值 */
      asset: Number(s.assetTotal ?? 0),
      debt: Math.abs(Number(s.liabilityTotal ?? 0)),
      /** 后端已按 assetTotal + liabilityTotal 重算，前端不再自己减一次 */
      net: Number(s.netWorth ?? 0),
    }));
    /**
     * ⚠️ 判据是「**非零时点的个数 ≥ 2**」，不是「数组非空」也不是「有非零值」。
     *
     * 后端在没有历史快照时会补出 12 个**空桶**（各项为 0），而账本一旦有账户，
     * 当月那一个桶就可能非零。于是：
     *   · `data.length > 0` 恒真 —— 画出来是一块空白坐标轴；
     *   · `some(非零)` 也真 —— 画出来是**一个孤立的点**，
     *     面积图退化成一个不可见的退化多边形，页面上只剩一个月份标签。
     * 两种都表现为「标题写着近 12 个月，图里什么都没有」，而用户会以为自己的数据丢了。
     *
     * 面积图要**两个点**才有「趋势」。凑不齐就老实给空态，并说清怎么才会有。
     * 此外 netWorthSeries 已裁掉开头连续的零月，所以这里「资产或负债非零」的
     * 时点个数就是「真实有净值的月份数」，不会把贴 0 基准的平线算进来。
     * 判据要用绝对值：资产余额可能为负（透支），负债取的是金额绝对值，
     * 按有符号相加会把「资产 −100、负债 50」误判成没有数据。
     */
    const nonZero = data.filter((d) => Math.abs(d.asset) + d.debt > 0);
    const hasData = nonZero.length >= 2;
    const backfillBtn = `<button class="btn btn--quiet btn--sm" type="button" data-action="backfill-nw" title="按各月末余额补齐最近 12 个月的历史快照">补拍历史快照</button>`;
    slotNetWorth.innerHTML = section(
      '净资产趋势',
      '资产 / 负债，近 12 个月',
      hasData
        ? stackedArea(data, {
            ariaLabel: '净资产趋势',
            tipOf: (d) => ({
              title: d.label,
              lines: [
                `资产 ${money(d.asset)}`,
                `负债 ${money(d.debt)}`,
                `净资产 ${money(d.net)}`,
              ],
            }),
          })
        : `<div class="chart-empty">
             <div class="chart-empty__text">
               <p class="tt-caption">还没有净资产快照</p>
               <p class="tt-fine-print text-muted">快照记录某个时点的资产与负债，积累两个及以上的时点后这里就能看出趋势。若有历史账目，点右上角「补拍历史快照」即可一键补齐。</p>
             </div>
           </div>`,
      '',
      backfillBtn,
    );
  }

  function paintAccounts(rows) {
    /**
     * 这张卡现在**独占一行（12 栅格）**，所以可以给足 5 列：
     * 账户 · 类型 · 期初 · 期末 · 结余。
     *
     * 早先它挤在 4 栅格（约 366px）里，6 列的最小内容宽度是 388px ——
     * 放进去会从卡片右侧溢出、把整个文档撑出横向滚动条，
     * 于是当时把「类型」降成了账户名下的小字、只留 4 列。
     * 拆成独立卡片后宽度不再是瓶颈，类型回到自己的列里，
     * 名称列也就不必再挤成两行。
     *
     * ⚠️ 类型必须过 `ACCOUNT_TYPE_LABEL`。后端给的是枚举
     *    （`debit_card` / `third_party` …），直接铺到界面上就是英文，
     *    而这一列的读者是「想知道这张卡是什么」的用户。
     */
    const body = (rows ?? []).length
      ? `<table class="tbl tbl--acct">
          <thead>
            <tr>
              <th>账户</th><th>类型</th><th class="tnum">期初</th>
              <th class="tnum">期末</th><th class="tnum">结余</th>
            </tr>
          </thead>
          <tbody>
            ${(rows ?? [])
              .map(
                /**
                 * 窄屏时表头会隐藏（见 app.css 的 .tbl 窄屏规则），
                 * 单元格改由 data-label 自带标签 —— 否则用户看到一串裸金额，
                 * 不知道哪个是期初、哪个是期末。
                 * 标签写在 HTML 里而不是 CSS 的伪元素内容里：
                 * 伪元素里的文案对读屏软件与翻译工具都是不可见的。
                 */
                (a) => {
                  /**
                   * 结余只给语义色，**不再加箭头**。
                   * 金额本身自带正负号（`-¥ 400.00`），再叠一个 ↓ 就是同一个信息
                   * 说了两遍 —— 窄卡里「↓ -¥ 400.00」这种双符号很吵。
                   * 色觉障碍用户读的是那个负号，它才是必须保留的非色彩线索。
                   */
                  const tone = a.trend === 'up' ? 'is-pos' : a.trend === 'down' ? 'is-neg' : '';
                  return `<tr>
                  <td>${esc(a.name)}</td>
                  <td class="text-muted">${esc(ACCOUNT_TYPE_LABEL[a.type] ?? a.type)}</td>
                  <td class="tnum" data-label="期初">${esc(money(a.opening))}</td>
                  <td class="tnum" data-label="期末">${esc(money(a.closing))}</td>
                  <td class="tnum ${tone}" data-label="结余">${esc(money(a.net))}</td>
                </tr>`;
                },
              )
              .join('')}
          </tbody>
        </table>`
      : '<p class="tt-caption text-muted">这个区间还没有账户</p>';
    slotAccounts.innerHTML = section('账户消费一览', '期初 / 期末 / 结余', body);
  }

  /* ---------------- 数据加载 ---------------- */

  /** 星期分布跟随全局账期（卡片内已无独立范围切换器） */
  async function loadWeekday() {
    /**
     * ⚠️ 「所有」必须发 `all=1`，**不能**发空日期。
     *
     * 后端「没收到合法日期」的既有语义是**默认本月**（`rangeOf` 的兜底），
     * 发 `dateFrom=&dateTo=` 就等于要本月 —— 于是账期选「所有」时
     * 这张图只统计本月，而同页其它卡片统计的是全部账单：
     * 七根柱子矮了一截，不报错，用户只会以为「这周花得少了」。
     */
    const scope = activeRange();
    const params = isAllMode() ? { all: '1' } : { dateFrom: scope.from, dateTo: scope.to };
    if (filters.keyword) params.keyword = filters.keyword;
    try {
      const r = await Api.statsWeekday(ledger.id, params);
      paintWeekday(r.data ?? []);
    } catch {
      paintWeekday([]);
    }
  }

  async function load() {
    const q = queryOf();
    paintPeriod();

    const [sum, cmp, yoy, trend12, cat, rankCat, daily, member, nw, accBal, recv, pay] = await Promise.all([
      Api.statsSummary(ledger.id, q).then((r) => r.data).catch(() => null),
      Api.statsComparison(ledger.id, q).then((r) => r.data).catch(() => null),
      /**
       * ⚠️「所有」模式下 `q.dateFrom` 不存在，直接 `.slice()` 会抛 TypeError，
       * 而它在 `Promise.all` 里 —— 一个请求炸掉整页所有卡片都不渲染。
       * 同比本来就要「某一个月的去年同期」，在「所有」下这个概念不成立，跳过。
       */
      isAllMode()
        ? null
        : Api.statsYearOverYear(ledger.id, {
            year: Number(q.dateFrom.slice(0, 4)),
            month: Number(q.dateFrom.slice(5, 7)),
            ...(q.accountId ? { accountId: q.accountId } : {}),
            ...(q.parentCategoryId ? { parentCategoryId: q.parentCategoryId } : {}),
            ...(q.categoryId ? { categoryId: q.categoryId } : {}),
            ...(q.recordType ? { recordType: q.recordType } : {}),
          })
            .then((r) => r.data)
            .catch(() => null),
      /**
       * 模块 5 标题写的是「近 12 个月」，所以它**必须固定取近 12 个月**，
       * 不能跟着当前账期走。
       *
       * 跟着账期走的后果：用户筛「本月」，这张图就只剩 1 根柱子 ——
       * 标题说 12 个月、图里 1 根，用户第一反应是「图坏了」。
       * 「标题承诺了什么就给什么」比「所有区块都响应筛选」更重要。
       *
       * 同理，模块 10 净资产趋势也固定 12 个月（`statsNetWorth(12)`）。
       */
      Api.statsTrend(ledger.id, { dateFrom: last12Range().from, dateTo: last12Range().to, granularity: 'month' })
        .then((r) => r.data)
        .catch(() => []),
      Api.statsByCategory(ledger.id, { ...q, recordType: 'expense', level: 1 }).then((r) => r.data).catch(() => []),
      /**
       * 排行单独取一次：口径跟着「类型」筛选走（收入 / 支出），
       * 而上面那份 `cat` 固定按支出算 —— 它是「支出构成」环形图的数据，
       * 标题已经写明「支出」，不能跟着筛选变成收入。
       * 两级数据都在这一个响应里（`children` 字段），下钻不再发请求。
       */
      Api.statsByCategory(ledger.id, { ...q, recordType: rankTypeOf(), level: 1 }).then((r) => r.data).catch(() => []),
      Api.statsTrend(ledger.id, { ...q, granularity: 'day' }).then((r) => r.data).catch(() => []),
      Api.statsByMember(ledger.id, q).then((r) => r.data).catch(() => []),
      Api.statsNetWorth(ledger.id, 12).then((r) => r.data).catch(() => []),
      Api.statsAccountsBalance(ledger.id, q).then((r) => r.data).catch(() => []),
      Api.statsOutstandingReceivables(ledger.id).then((r) => r.data).catch(() => ({ amount: '0.00' })),
      Api.statsOutstandingPayables(ledger.id).then((r) => r.data).catch(() => ({ amount: '0.00' })),
    ]);

    /**
     * 主数据（summary）失败时不能静默当 0：KPI 区整行换成错误态 + 重试，
     * 其余分区保持可读（局部数据可能仍成功）。点重试重新走同一个 load()。
     */
    slotKpi.className = 'st-kpi-row';
    if (!sum) {
      slotKpi.className = 'span-12';
      slotKpi.innerHTML = `
        <div class="card empty-state">
          <span class="empty-state__icon">${lucide('triangle-alert', 22)}</span>
          <p class="tt-body-strong">统计加载失败</p>
          <p class="tt-caption text-muted">主口径数据没有拿到，请检查网络后重试。</p>
          <button class="btn btn--sm" type="button" data-role="stats-retry">重试</button>
        </div>`;
      slotKpi.querySelector('[data-role=stats-retry]')?.addEventListener('click', () => {
        load();
      });
      return;
    }
    paintKpi(sum, recv?.amount ?? '0.00', pay?.amount ?? '0.00');
    paintCompare(sum, cmp, yoy);
    paintTrend12(trend12);
    paintDonut(cat);
    paintRank(rankCat);
    paintDaily(
      (daily ?? []).map((d) => {
        /**
         * ⚠️ 趋势接口的日期字段是 **`period`**（`YYYY-MM-DD`），不是 `date`。
         *
         * 早先这里读 `d.date`（永远 undefined）→ 标签全是空串：
         * 日期轴「一个字都没有」（用户报的就是这个）、悬停提示标题也全是 undefined。
         * 而 SVG 里的折线照常画出来，所以看起来「只有横轴坏了」。
         * 字段名一律以 `stats/trend` 的返回为准（见 `src/modules/stats/service.ts`：
         * 返回 `{ period, label, expense, income, net, count }`）。
         */
        const day = String(d.period ?? d.date ?? '');
        /** 轴标签用「月/日」：裸日号在跨月区间里分不清是哪个月（如两个「01」） */
        const label = day.length >= 10 ? `${day.slice(5, 7)}/${day.slice(8, 10)}` : day;
        return { label, value: Number(d.expense ?? 0), date: day };
      }),
    );
    if (ledger.type === 'personal') {
      paintPersonalSummary(sum);
    } else {
      paintMember(member);
    }
    paintNetWorth(nw);
    paintAccounts(accBal);
    await loadWeekday();
    wireCharts();
  }

  /**
   * 图表点击跳转接线。
   *
   * 统一在这里做（而不是每个图各自绑），因为**所有**可点图元的行为一致：
   * 读 `data-href` → `go()`。分散绑定到各处，迟早有一处忘了处理键盘。
   */
  function wireCharts() {
    /**
     * 图表提示只接一次（`attachTips` 内部有标记）：它走事件委托，
     * 之后 `slotX.innerHTML = ...` 重建多少次都不用重新接。
     * 放在这里而不是各 paint 函数里，是为了让「所有图表行为一致」
     * 这件事在代码上只有**一个**地方能出错。
     */
    attachTips(frame);
    frame.querySelectorAll('[data-href]').forEach((el) => {
      if (el.dataset.wired === '1') return;
      el.dataset.wired = '1';
      const jump = () => go(el.dataset.href);
      el.addEventListener('click', jump);
      el.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        jump();
      });
    });
  }


  await paintFilters();
  await load();
  return frame;
}
