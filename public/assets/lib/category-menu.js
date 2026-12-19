/**
 * 把「记一笔」的三级分类面板挂到气泡卡片里（预算批量工具用）。
 *
 * 为什么不直接复用 `pickTriggerHtml()`：那个面板是 `position:absolute`，
 * 靠 `.mega-host` 定位。预算的分类额度一行住在居中 modal 里，`.ov-body`
 * 是滚动容器，内联面板会被裁掉；而 `openPopover` 用视口坐标 + fixed，
 * 既不占弹窗层（预算页最多两层、第二层只放危险确认），也不会被裁。
 * 桌面锚定触发按钮，窄屏由 CSS 变成视口居中的卡片（不贴底）。
 *
 * 面板内部仍是 `lib/type-cat-picker.js` 的同一份标记与同一套草稿态：
 * 类型 → 一级分类 → 二级分类，搜索跨全部类型。这里只负责「宿主 + 接线」，
 * 业务值（选了哪个分类、选完写到哪）全由调用方通过 value / onPick 决定。
 */
import { createTypeCatPicker, pickPanelHtml } from './type-cat-picker.js';
import { openPopover } from './overlay.js';

/** 与记账页第一列完全一致，包含无分类的「转账」 */
export const CAT_MENU_TYPES = ['expense', 'income', 'transfer', 'receivable', 'payable'];

/**
 * @param {object} cfg
 * @param {HTMLElement} cfg.anchor     触发按钮（气泡按它定位）
 * @param {string} cfg.labelId         面板 aria-labelledby 指向的元素 id
 * @param {(t:string)=>Array} cfg.treesOf   某类型的一级分类树
 * @param {(t:string)=>Array} cfg.flatCats  某类型的二级分类扁平表
 * @param {()=>{recordType:string, categoryId:string|null}} cfg.value
 * @param {(type:string, categoryId:string|null)=>void} cfg.onPick
 * @param {number} [cfg.width]
 */
export function openCategoryMenu(cfg) {
  const anchor = cfg.anchor;
  const pop = openPopover(anchor, pickPanelHtml({ labelId: cfg.labelId, hidden: false }), {
    width: cfg.width ?? 620,
    align: 'start',
    closeOnScroll: false,
    center: true,
    onClose: () => anchor.setAttribute('aria-expanded', 'false'),
  });
  if (!pop?.root) return null;
  pop.root.classList.add('ov-pop--menu', 'ov-pop--cat');
  pop.root.setAttribute('role', 'dialog');
  pop.root.setAttribute('aria-label', '选择分类');
  anchor.setAttribute('aria-expanded', 'true');

  const picker = createTypeCatPicker({
    host: pop.root,
    types: CAT_MENU_TYPES,
    treesOf: cfg.treesOf,
    flatCats: cfg.flatCats,
    value: cfg.value,
    onPick: cfg.onPick,
  });
  picker.onOpen();

  pop.root.addEventListener('input', (e) => {
    if (!e.target.matches('[data-role=cat-search]')) return;
    picker.setQuery(e.target.value ?? '');
    picker.paintPanel();
  });
  pop.root.querySelector('[data-role=cat-clear]')?.addEventListener('click', () => {
    cfg.onPick(cfg.value().recordType, null);
  });

  return { root: pop.root, close: pop.close, picker };
}
