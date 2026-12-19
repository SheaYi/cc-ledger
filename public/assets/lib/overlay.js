/**
 * 预算页统一浮层原语（docs/16 §2 交互承载规范）。
 *
 * 三类承载物（**没有侧边栏 / 抽屉**）：
 *   · modal    视口内水平、垂直居中的弹窗，承载全部二级内容（第一层）
 *   · popover  锚定在触发按钮旁的气泡卡片，放就地控件与短解释（不占层）
 *   · collapse 页面内折叠，放规则与方法说明（不占层）
 *
 * 层级纪律：弹窗栈深最多 2 层，且**第 2 层只允许危险操作的二次确认**。
 * 这条约束必须写在原语里而不是靠调用方自觉 —— 只要有一个页面忘了，
 * 用户就会在「弹窗里点开弹窗、又点开弹窗」之后找不到返回路径，
 * 而每一层单独看都是合理的。confirmAction 是唯一允许开在第 2 层的入口。
 *
 * 全站唯一的二次确认入口：ui.js 里旧的 confirmDialog（自建 .modal）已下线，
 * 所有删除 / 清空 / 归档等危险操作一律走 confirmAction —— 只有它进本模块的
 * 层栈管理，Esc / 遮罩 / 焦点归还才与全站一致。
 */
import { esc, h, icon, toast } from '../ui.js';

const MAX_LAYERS = 2;
/** 与 tokens.css --d-state 同长；退场动画跑完再把节点摘掉 */
const EXIT_MS = 160;
/** 栈里存的是 modal / confirm 两种「占层」浮层；popover 与折叠不占层 */
const stack = [];
let titleSeq = 0;

let popCurrent = null;

function closePopover() {
  if (!popCurrent) return;
  /* 先摘掉再回调：onClose 里若又开了一个气泡，不会被这里二次关掉 */
  const cur = popCurrent;
  popCurrent = null;
  cur.root.remove();
  document.removeEventListener('pointerdown', cur.onDown, true);
  document.removeEventListener('keydown', cur.onKey, true);
  window.removeEventListener('scroll', cur.onScroll, true);
  window.removeEventListener('resize', cur.onScroll, true);
  cur.onClose?.();
}

/** 栈深守卫：返回 true 表示可以继续打开 */
function guard(kind) {
  if (stack.length >= MAX_LAYERS) {
    toast('最多只能打开两层浮层，请先关闭当前弹窗', 'default');
    return false;
  }
  if (stack.length === 1 && kind !== 'confirm') {
    toast('第二层只用于危险操作的二次确认', 'default');
    return false;
  }
  return true;
}

/**
 * 打开一个占层浮层：永远是视口内水平、垂直居中的 modal。
 *
 * 返回的 handle 上带 body / foot 两个容器与 setBody / setFoot，
 * 这样「预览 → 结果」切换不需要关掉再开一层（那会瞬间撞到 2 层上限）。
 */
export function openLayer({
  kind = 'modal',
  title = '',
  body = '',
  foot = '',
  wide = false,
  onClose = null,
  onEscape = null,
} = {}) {
  if (!guard(kind)) return null;
  const layerIndex = stack.length;
  const isConfirm = kind === 'confirm';
  const titleId = `ov-title-${++titleSeq}`;

  const root = h(`
    <div class="ov-modal${wide ? ' ov-modal--wide' : ''}" role="dialog" aria-modal="true"
         ${isConfirm ? 'aria-label="确认操作"' : `aria-labelledby="${titleId}"`}>
      <div class="ov-modal__scrim" data-role="scrim"></div>
      <div class="ov-modal__panel${isConfirm ? ' ov-modal__panel--confirm' : ''}" tabindex="-1">
        ${
          isConfirm
            ? ''
            : `<div class="ov-head">
                 <h3 class="ov-title" id="${titleId}">${esc(title)}</h3>
                 <button class="btn btn--icon" type="button" data-role="close" aria-label="关闭">${icon('close', 18)}</button>
               </div>`
        }
        <div class="ov-body" data-role="body">${body}</div>
        <div class="ov-foot" data-role="foot">${foot}</div>
      </div>
    </div>
  `);
  root.style.zIndex = String(70 + layerIndex * 10);

  const prevFocus = document.activeElement;
  let closed = false;
  const entry = { root, kind, close: null, onKey: null };

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', entry.onKey, true);
    /* 先出栈、再交还焦点：退场动画期间这一层已经「不存在」了 */
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    if (prevFocus && document.contains(prevFocus)) prevFocus.focus({ preventScroll: true });
    onClose?.();
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      root.remove();
      return;
    }
    /* 摘掉 .ov-modal 再挂退场类：正在退场的层不能被 .ov-modal 选择器命中，
       否则「关掉一个、马上开下一个」会查到上一层残留的表单字段（静默错）。
       .ov-modal--closing 与 .ov-modal 共用同一套网格定位，视觉上不跳。 */
    root.classList.remove('ov-modal');
    root.classList.add('ov-modal--closing');
    root.style.pointerEvents = 'none';
    setTimeout(() => root.remove(), EXIT_MS);
  };
  entry.close = close;
  entry.onKey = (e) => {
    /* 只让栈顶响应 Escape，否则一次按键会把两层一起关掉 */
    if (e.key === 'Escape' && stack[stack.length - 1] === entry) {
      e.preventDefault();
      e.stopPropagation();
      if (onEscape) onEscape();
      else close();
    }
  };

  root.querySelector('[data-role=scrim]').addEventListener('click', () => close());
  root.querySelector('[data-role=close]')?.addEventListener('click', () => close());
  document.addEventListener('keydown', entry.onKey, true);
  document.body.appendChild(root);
  stack.push(entry);

  const bodyEl = root.querySelector('[data-role=body]');
  const footEl = root.querySelector('[data-role=foot]');
  const handle = {
    root,
    body: bodyEl,
    foot: footEl,
    close,
    setBody: (html) => {
      bodyEl.innerHTML = html;
    },
    setFoot: (html) => {
      footEl.innerHTML = html;
    },
    /** 把一段 HTML 追加进 body，并返回刚插入的首个元素集合 */
    appendBody: (html) => {
      const tpl = document.createElement('template');
      tpl.innerHTML = html.trim();
      const nodes = [...tpl.content.children];
      nodes.forEach((n) => bodyEl.appendChild(n));
      return nodes;
    },
  };
  /* 焦点默认落在面板，避免弹窗打开后 Tab 仍停在背后的页面上 */
  root.querySelector('.ov-modal__panel')?.focus();
  return handle;
}

export const openModal = (opts = {}) => openLayer({ ...opts, kind: 'modal' });

/**
 * 危险操作二次确认（唯一允许出现在第 2 层）。
 * 默认焦点给「取消」：破坏性操作的默认值必须是不动手。
 */
export function confirmAction({ title = '确认操作', lines = [], confirmText = '确认', danger = true } = {}) {
  return new Promise((resolve) => {
    const body = `
      <div class="stack stack--sm">
        ${lines
          .map(
            (line) =>
              `<p class="${line.strong ? 'tt-body-strong' : 'tt-caption text-muted'}">${esc(line.text ?? line)}</p>`,
          )
          .join('')}
      </div>`;
    const foot = `
      <button class="btn btn--secondary btn--sm" type="button" data-role="cancel">取消</button>
      <button class="btn ${danger ? 'btn--danger' : 'btn--primary'} btn--sm" type="button" data-role="ok">${esc(confirmText)}</button>`;
    const head = `<div class="ov-head ov-head--confirm"><h3 class="ov-title">${esc(title)}</h3></div>`;
    let settle = () => {};
    const layer = openLayer({
      kind: 'confirm',
      body: head + body,
      foot,
      /* Escape 必须把 Promise 落地，否则「按 Esc 取消」会让调用方永远挂着 */
      onEscape: () => settle(false),
    });
    if (!layer) {
      resolve(false);
      return;
    }
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
      layer.close();
    };
    settle = done;
    layer.root.querySelector('[data-role=cancel]').addEventListener('click', () => done(false));
    layer.root.querySelector('[data-role=ok]').addEventListener('click', () => done(true));
    layer.root.querySelector('[data-role=scrim]').addEventListener('click', () => done(false));
    layer.root.querySelector('[data-role=cancel]').focus();
  });
}

/**
 * 锚定气泡卡片。不占弹窗层；同一时刻只允许一个。
 * 位置用视口坐标 + fixed，避免被祖先 overflow 裁掉（项目里踩过这个坑）。
 * `center: true` 给「就地选择控件」用：桌面照旧锚定，窄屏由 CSS 变成
 * 视口居中的卡片 + 暗底遮罩（不占层，因此不会撞 2 层上限）。
 */
export function openPopover(anchor, html, { width = 280, align = 'start', onClose = null, closeOnScroll = true, center = false } = {}) {
  closePopover();
  if (!anchor) return { close: () => {} };
  /* center 只影响窄屏：桌面仍锚定在触发按钮旁，≤1023px 由 CSS 铺成居中卡片。
     挂 class 而不是读媒体查询，resize 时不必重建气泡。 */
  const root = h(`<div class="ov-pop${center ? ' ov-pop--center' : ''}" role="tooltip">${html}</div>`);
  root.style.width = `${width}px`;
  document.body.appendChild(root);
  const rect = anchor.getBoundingClientRect();
  const w = root.getBoundingClientRect().width;
  let left = align === 'end' ? rect.right - w : rect.left;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  const below = rect.bottom + 8;
  const above = rect.top - root.getBoundingClientRect().height - 8;
  const top = below + root.getBoundingClientRect().height <= window.innerHeight ? below : Math.max(8, above);
  root.style.left = `${left}px`;
  root.style.top = `${top}px`;

  const state = {
    root,
    onClose,
    onDown: (e) => {
      /* 窄屏居中卡片的外壳铺满视口，点外壳本身就是点遮罩：按「点外部」收起。
         只认 e.target === root，卡片内部的点击不受影响。 */
      if (e.target === root && root.classList.contains('ov-pop--center')) {
        closePopover();
        return;
      }
      if (!root.contains(e.target) && !anchor.contains(e.target)) closePopover();
    },
    onKey: (e) => {
      if (e.key === 'Escape') closePopover();
    },
    /* 菜单型气泡里自带滚动区（三级分类面板的三列、定位列表各自滚），
       内层滚动事件同样会经过 window 捕获阶段 —— 默认「一滚就关」会把
       用户正在滚的菜单当场收起，表现就是「弹出来不能上下滑动」。
       这道守卫写在原语里，不靠每个调用方记得传 closeOnScroll:false；
       closeOnScroll:false 仍是「任何滚动都不关」的更强语义，两者叠加不冲突。
       页面 / 弹窗内容区滚动照旧收起气泡，resize 一律关掉避免挂在旧坐标上。 */
    onScroll: (e) => {
      if (e.type === 'scroll') {
        /* e.target 可能是 window（合成 scroll 事件），Node.contains 收非 Node
           参数会抛 TypeError，先用 nodeType 兜住再判断是否气泡内部 */
        const t = e.target;
        if (t?.nodeType && (t === root || root.contains(t))) return;
        if (!closeOnScroll) return;
      }
      closePopover();
    },
  };
  popCurrent = state;
  /* 延迟一帧再挂捕获监听，否则本次点击的 pointerdown 会立刻把气泡关掉 */
  setTimeout(() => {
    if (popCurrent !== state) return;
    document.addEventListener('pointerdown', state.onDown, true);
    document.addEventListener('keydown', state.onKey, true);
    window.addEventListener('scroll', state.onScroll, true);
    window.addEventListener('resize', state.onScroll, true);
  }, 0);
  return { root, close: closePopover };
}

/** 页面内折叠：一段标题 + 可展开的正文。不占浮层层 */
export function collapseHtml({ title, subtitle = '', body = '', open = false, iconName = '' } = {}) {
  return `
    <section class="ov-collapse" data-ov-collapse>
      <button class="ov-collapse__head" type="button" data-role="toggle" aria-expanded="${open ? 'true' : 'false'}">
        <span class="ov-collapse__label">
          ${iconName ? `<span class="ov-collapse__icon">${icon(iconName, 16)}</span>` : ''}
          <span class="tt-body-strong">${esc(title)}</span>
          ${subtitle ? `<span class="tt-fine-print text-muted">${esc(subtitle)}</span>` : ''}
        </span>
        <span class="ov-collapse__chev">${icon('chevron-down', 16)}</span>
      </button>
      <div class="ov-collapse__body" data-role="body"${open ? '' : ' hidden'}>${body}</div>
    </section>`;
}

/** 给容器里所有折叠区接上开关（innerHTML 重绘后要重新调一次） */
export function initCollapses(root) {
  if (!root) return;
  root.querySelectorAll('[data-ov-collapse]').forEach((box) => {
    const btn = box.querySelector('[data-role=toggle]');
    const body = box.querySelector('[data-role=body]');
    if (!btn || !body || btn.dataset.wired === '1') return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      const next = body.hidden;
      body.hidden = !next;
      btn.setAttribute('aria-expanded', String(next));
      box.classList.toggle('is-open', next);
    });
  });
}

/** 关掉预算页残留的全部浮层（切页 / 卸载时调用） */
export function closeAllOverlays() {
  closePopover();
  [...stack].reverse().forEach((s) => s.close());
}

export const overlayDepth = () => stack.length;
