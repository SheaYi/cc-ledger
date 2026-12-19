/**
 * CC记账 · 前端入口
 * 极简 history 路由，页面以「记账」为核心：
 *   /                     概览（净资产 + 本月收支 + 账户快览）
 *   /transactions         账单列表（按日分组 + 筛选 + 批量）
 *   /transactions/new     记账页（唯一规范路径，docs/13 §3.4）
 *   /transactions/:id     账单详情
 *   /transactions/:id/edit 编辑账单（同一套表单，走 PATCH + 乐观锁）
 *   /accounts             账户（余额、期初、信用卡、对账）
 *   /categories           分类（两层科目表）
 *   /tags                 标签（多维标记）
 *   /settings             我的（资料 / 账本 / 成员 / 安全）
 *   /login  /register  /invite/:code
 * `/tx/new` 是记账页的**兼容别名**（docs/13 §3.4 解决 D4）：
 * 命中后前端重定向到 `/transactions/new` 并保留全部 query，
 * 这样 09 §6.3 已经印出去的二维码与 PWA 快捷指令不作废。
 * 不引入任何构建工具 —— 静态文件直接由 Fastify 托管。
 */
import { auth } from './store.js';
import { init as initTheme } from './theme.js';
import { rememberComposeSource } from './session.js';
import { setChromeNav, hideDock } from './chrome.js';
import { renderLogin, renderRegister } from './views/auth.js';
import { renderOverview } from './views/overview.js';
import { renderAccounts } from './views/accounts.js';
import { renderReconciliations } from './views/reconciliations.js';
import { renderTrash } from './views/trash.js';
import { renderCategories } from './views/categories.js';
import { renderTags } from './views/tags.js';
import { renderTemplates } from './views/templates.js';
import { renderRecurring } from './views/recurring.js';
import { renderInstallments } from './views/installments.js';
import { renderBudgets } from './views/budgets.js';
import { renderStats } from './views/stats.js';
import { renderImport } from './views/import.js';
import { renderSettings } from './views/settings.js';
import { renderInvite } from './views/invite.js';
import { renderTransactionForm } from './views/transaction-form.js';
import { renderTransactions } from './views/transactions.js';
import { renderDebts } from './views/debts.js';
import { renderTransactionDetail } from './views/transaction-detail.js';

const app = document.getElementById('app');

/** 需要登录的页面：path → 渲染函数（**精确匹配**） */
const PAGES = {
  '/': renderOverview,
  '/transactions': renderTransactions,
  '/transactions/new': renderTransactionForm,
  '/accounts': renderAccounts,
  '/reconciliations': renderReconciliations,
  '/trash': renderTrash,
  '/debts': renderDebts,
  '/categories': renderCategories,
  '/tags': renderTags,
  '/templates': renderTemplates,
  '/recurring': renderRecurring,
  '/installments': renderInstallments,
  '/budgets': renderBudgets,
  '/stats': renderStats,
  '/import': renderImport,
  '/settings': renderSettings,
};

function currentPath() {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

/**
 * 记账页（新建 / 编辑）：全屏页，不挂底部 dock
 *
 * ⚠️ 紧凑形态判据 `isCompact` 已从本文件移到 `ui.js`（带那里的说明）。
 *    它是「首页渲染哪一版 / 金额键盘要不要出现」的判据，移动端 HOME_DEF 也要用，
 *    留在路由文件里会让视图层反向依赖 app.js（循环依赖）。
 */
const isComposePath = (path) => /^\/transactions\/new$/.test(path) || /^\/transactions\/[^/]+\/edit$/.test(path);

function go(path, { replace = false } = {}) {
  if (replace) window.history.replaceState({}, '', path);
  else window.history.pushState({}, '', path);
  render();
}

function query(name) {
  return new URLSearchParams(window.location.search).get(name);
}

/**
 * 把导航函数注入外壳层（`chrome.js`）。
 * 侧栏 / 顶栏 / TabBar 的「记一笔」要靠它跳转与打开模板面板 ——
 * 由 app.js 注入一次，各页面不必把 `go` 一层层往下传（22 处调用，漏一处就退化）。
 */
setChromeNav(go);

/**
 * 页面级加载反馈：渲染超过 1s 还没结束时才显示顶部 2px 细进度条（避免每次切页闪一下）。
 * 以 `renderSeq` 令牌保证旧渲染不会把新一轮的进度条/错误态提前收掉。
 */
let progressTimer = 0;
let renderSeq = 0;
const progressEl = () => document.getElementById('app-progress');
function progressStart() {
  clearTimeout(progressTimer);
  progressTimer = window.setTimeout(() => progressEl()?.classList.add('is-on'), 1000);
}
function progressDone() {
  clearTimeout(progressTimer);
  progressEl()?.classList.remove('is-on');
}

/** 路由级兜底：任何页面渲染抛错都不把用户留在骨架屏上，给出错误原因与「重试」 */
function renderPageError(err) {
  console.error('页面渲染失败', err);
  const wrap = document.createElement('div');
  wrap.className = 'page';
  const card = document.createElement('div');
  card.className = 'card empty-state';
  const title = document.createElement('p');
  title.className = 'tt-body-strong';
  title.textContent = '页面加载失败';
  const desc = document.createElement('p');
  desc.className = 'tt-caption text-muted';
  desc.textContent = err?.message ? String(err.message) : '请检查网络后重试';
  const btn = document.createElement('button');
  btn.className = 'btn btn--sm';
  btn.type = 'button';
  btn.textContent = '重试';
  btn.addEventListener('click', () => render());
  card.append(title, desc, btn);
  wrap.append(card);
  app.replaceChildren(wrap);
}

async function render() {
  const seq = ++renderSeq;
  progressStart();
  try {
    await renderRoute();
  } catch (err) {
    if (seq === renderSeq) renderPageError(err);
  } finally {
    if (seq === renderSeq) progressDone();
  }
}

async function renderRoute() {
  const path = currentPath();
  const inviteMatch = /^\/invite\/([A-Za-z0-9]+)$/.exec(path);

  /* 底部 dock 是 body 上的**常驻**节点（切页不重建，避免位移动画），
     所以「哪些页面不该有它」必须在这里显式说一次：
     认证页、邀请页、以及记账页（docs/13 §4.1 全屏页，底部只留操作条）。
     其余页面由各自的 `mountTabBar` 把它显示出来。 */
  if (inviteMatch || path === '/login' || path === '/register' || isComposePath(path)) hideDock();

  // 记账页的兼容别名：/tx/new → /transactions/new（保留 query），文档与代码的首选出厂值
  // 一律用规范路径，别名只为兜住已经发出去的链接（docs/13 §3.4 解决 D4）。
  if (path === '/tx/new') {
    go(`/transactions/new${window.location.search}`, { replace: true });
    return;
  }

  if (inviteMatch) {
    app.replaceChildren();
    await renderInvite(app, { code: inviteMatch[1].toUpperCase(), go });
    return;
  }

  if (path === '/register') {
    renderRegister(app, { onSuccess: () => go(query('next') || '/', { replace: true }) });
    return;
  }

  if (path === '/login') {
    renderLogin(app, {
      onSuccess: () => go(query('next') || query('redirect') || '/', { replace: true }),
    });
    return;
  }

  /* 需要登录的两类路由：先精确匹配 PAGES（`/transactions` 与 `/transactions/new`
     都在表里，所以不会被下面的动态规则抢走），再匹配账单的动态路径。 */
  const page = PAGES[path];
  const dynamic = page ? null : matchTransactionRoutes(path);

  if (page || dynamic) {
    if (!auth.isLoggedIn) {
      go(`/login?next=${encodeURIComponent(path + window.location.search)}`, { replace: true });
      return;
    }
    const ctx = { go, query, path };
    if (page) await page(app, ctx);
    else if (dynamic.editId) await renderTransactionForm(app, { ...ctx, editId: dynamic.editId });
    else await renderTransactionDetail(app, { ...ctx, txId: dynamic.id });
    return;
  }

  // 未知路径 → 回到概览
  go('/', { replace: true });
}

/**
 * 账单的动态路径。顺序即优先级：带 `/edit` 的更具体，必须先判。
 * 账单 ID 形如 `tx_01J...`，但也可能是预置数据的复合 ID（`ldg_x#tx_y`），
 * 所以这里只排除空段，不做字符集限制 —— 真正的合法性由后端 404 兜底。
 */
function matchTransactionRoutes(path) {
  const edit = /^\/transactions\/([^/]+)\/edit$/.exec(path);
  if (edit) return { editId: decodeURIComponent(edit[1]) };
  const one = /^\/transactions\/([^/]+)$/.exec(path);
  if (one && one[1] !== 'new') return { id: decodeURIComponent(one[1]) };
  return null;
}

// SPA 内链拦截
document.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-link]');
  if (!link) return;
  const href = link.getAttribute('href');
  if (!href || href.startsWith('http')) return;
  e.preventDefault();
  // 去记账页之前记住「从哪来」：记完账要回到这一页（docs/13 §7.2）
  if (href === '/transactions/new' || href.startsWith('/transactions/new?')) {
    rememberComposeSource(currentPath() + window.location.search);
  }
  go(href);
});

window.addEventListener('popstate', render);

/**
 * 桌面快捷键（docs/13 §3.5 + 走查 §6-9）。
 *
 *   n        记一笔（原有）
 *   /        聚焦当前页可见的搜索框；统计页搜索在「更多」里时先展开
 *   g + 键   1.5s 内跳转：h 首页 · t 账单 · a 账户 · s 统计 · b 预算 ·
 *            d 往来 · c 分类 · e 设置
 *
 * 守卫同 `n`：输入态不抢（输入框/文本域/下拉/contenteditable）、
 * 组合键让给浏览器、长按 repeat 不响应。
 */
const GO_PREFIX = {
  h: '/',
  t: '/transactions',
  a: '/accounts',
  s: '/stats',
  b: '/budgets',
  d: '/debts',
  c: '/categories',
  e: '/settings',
};
let goPrefixAt = 0;

function isEditableTarget(el) {
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

/** 当前可见的搜索输入（多个页面各有一枚 type=search） */
function visibleSearchInput() {
  return [...document.querySelectorAll('input[type=search]')].find(
    (el) => el.offsetParent !== null && !el.disabled,
  );
}

/** `/`：聚焦搜索；统计页折叠时先点开「更多」 */
function focusSearch() {
  let input = visibleSearchInput();
  if (!input) {
    const more = document.querySelector('[data-role=more][aria-expanded="false"]');
    if (more) {
      more.click();
      input = visibleSearchInput();
    }
  }
  if (input) {
    input.focus();
    input.select?.();
  }
  return !!input;
}

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (isEditableTarget(document.activeElement)) return;
  const key = e.key.toLowerCase();

  // g 前缀：第二键命中即跳转；未命中/超时自动失效
  if (goPrefixAt) {
    const fresh = Date.now() - goPrefixAt < 1500;
    goPrefixAt = 0;
    if (fresh && GO_PREFIX[key]) {
      e.preventDefault();
      go(GO_PREFIX[key]);
      return;
    }
  }
  if (key === 'g') {
    goPrefixAt = Date.now();
    return;
  }
  if (e.key === '/') {
    if (focusSearch()) e.preventDefault();
    return;
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const el = document.activeElement;
  if (isEditableTarget(el)) return;
  if (currentPath() === '/transactions/new') return;
  rememberComposeSource(currentPath() + window.location.search);
  go('/transactions/new');
});

// 全局兜底：未处理异常不白屏
window.addEventListener('unhandledrejection', (e) => {
  console.error('未处理的异步异常', e.reason);
});

// 主题：首屏配色已由 index.html 的内联脚本落定；
// 这里补上「自动模式下跟随系统实时切换」的监听。
initTheme();

/**
 * Service Worker 注册（docs/09 §四）。
 *
 * 只在**安全上下文**注册：NAS 上若用 http + 局域网 IP 部署，注册会失败 ——
 * 那是预期降级（09 §806 已说明 PWA 能力要求 HTTPS），静默处理即可，
 * 应用本身仍作为普通网页完整可用。
 *
 * 注册时机选 load 之后：首屏渲染不该被 SW 安装阻塞。
 */
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* 不支持或被浏览器策略拒绝：功能降级为普通网页 */
    });
  });
}

/**
 * 软键盘适配（docs/09 §3.3）。
 * 记账页的金额输入会唤起数字键盘，落底的操作栏（`position: fixed`）必须知道
 * 「可视区底边离 layout viewport 底边有多远」，否则提交按钮会被键盘压住。
 *
 * 用 `innerHeight - vv.height - vv.offsetTop` 而不是只看键盘高度：
 * iOS Safari 键盘弹起后用户上下拖动页面时，滚动的是 **visual viewport**
 * （`offsetTop` 变化、`window.scrollY` 不动），只按键盘高度补偿会让操作栏
 * 跟着整个页面一起飘 —— 这正是「调起输入法后保存/取消那排卡片跟着滑动」的
 * 另一半原因。扣掉 `offsetTop`，它才始终钉在**当前可视区**底边之上。
 * Android 键盘弹起时 `innerHeight` 同步缩小，这个式子自然趋近 0，
 * `fixed + 12px` 正好贴在缩小后的可视区底。
 *
 * 只写一个 CSS 变量，布局细节全部留在样式层。
 */
(function trackKeyboardHeight() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  const sync = () => {
    const lift = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    root.style.setProperty('--keyboard-height', `${lift}px`);
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  sync();
})();

render();
