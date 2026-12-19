/**
 * 预算「类型 + 定位」合并选择器。
 *
 * 与记一笔的 `type-cat-picker.js` 是同一套 Mega Menu 语法：触发按钮用
 * `.pick-trigger`，面板里的行用 `.mega__item` / `.mega__navitem`，最终可选值用
 * `.option-chip`，底部用 `.mega__foot`。用户刚在记账页学会的操作，在这里不该失灵。
 *
 * 差别只在决策链的内容：记账是「类型 → 一级分类 → 二级分类」，预算是
 * 「预算类型 → 定位方式（总预算 / 一级分类）→ 二级分类」。两者都落在同一个
 * 弹窗菜单里完成，不再各开一个下拉框。
 *
 * 面板走 `overlay.js` 的 openPopover：**不占弹窗层**（预算页最多两层、第二层
 * 只放危险确认），且是 fixed 定位，不会被居中弹窗 `.ov-body` 的 overflow 裁掉。
 *
 * 数据纪律：模块只回传 `{ budgetKind, categoryId }`，写进表单里同名隐藏字段，
 * 提交时的 payload 拼装与字段级校验仍由调用方原样负责。
 */
import { esc, icon, lucide } from '../ui.js';
import { openPopover } from './overlay.js';

/** 预算类型：与后端 budgetKind 的三个取值一一对应 */
export const BUDGET_KINDS = [
  { key: 'expense', label: '支出预算', hint: '控制花钱，超出额度即超支', icon: 'wallet', tone: 'expense' },
  { key: 'income', label: '收入预算', hint: '达成目标，超额是有利差异', icon: 'trending-up', tone: 'income' },
  { key: 'savings', label: '储蓄预算', hint: '存下多少，超额是有利差异', icon: 'piggy-bank', tone: 'savings' },
];

/** 「总预算」在第二列里是一个可直接落定的定位项，不是分类树的一支 */
export const SCOPE_TOTAL = '__total__';

/**
 * 触发按钮的标记。表单行自己渲染 label，所以这里刻意不带 `.field__label`，
 * 避免和「每行标签与输入框水平对齐」的栅格重复占一列。
 */
export function budgetScopeTriggerHtml({ labelId = 'bdg-scope-label' } = {}) {
  return `
    <div class="mega-host bsp-host" data-bsp-host>
      <button class="pick-trigger bsp-trigger" type="button" data-bsp-trigger
              aria-haspopup="menu" aria-expanded="false" aria-labelledby="${esc(labelId)}">
        <span class="pick-trigger__icon" data-bsp-icon></span>
        <span class="pick-trigger__text">
          <span class="pick-trigger__label" data-bsp-label></span>
          <span class="pick-trigger__sub" data-bsp-sub></span>
        </span>
        <span class="pick-trigger__chev">${icon('chevron-down', 16)}</span>
      </button>
    </div>`;
}

/**
 * 建一个选择器实例。
 *
 * @param {object} cfg
 * @param {HTMLElement} cfg.trigger  触发按钮
 * @param {Array} cfg.cats           二级分类扁平表 [{id,name,icon,parentId,parentName}]（旧调用方 / 无分流时回退）
 * @param {Object} [cfg.catsByKind]  按预算类型分流的分类表 {expense,income,savings}；
 *                                   提供后每种类型只看自己的分类树，杜绝收支混用
 * @param {()=>{budgetKind:string, categoryId:string|null}} cfg.value 当前值
 * @param {(v:{budgetKind:string, categoryId:string|null})=>void} cfg.onPick 选中回传
 * @param {number} [cfg.width]      面板宽度（默认 360）
 */
export function createBudgetScopePicker(cfg) {
  const trigger = cfg.trigger;
  const cats = cfg.cats ?? [];
  /** 收支分流表：{ expense:[...], income:[...], savings:[...] }。
      未提供时回退到统一的 cats，保持旧调用方不变。 */
  const byKind = cfg.catsByKind ?? null;
  /* 三列级联布局（类型 / 一级 / 二级）需要更宽，与批量分配三级面板同宽 */
  const width = cfg.width ?? 620;
  const $ = (sel) => trigger.querySelector(sel);

  /** 当前预算类型能看到哪一支分类树 —— 收入绝不落到支出分类上 */
  const catsOf = (kind) => (byKind ? (byKind[kind] ?? []) : cats);

  /** 按一级分类分组，保留原顺序（分类树本来就是用户排好的） */
  const parentsOf = (list) => {
    const groups = [];
    for (const c of list) {
      const pid = c.parentId ?? c.parentName;
      let p = groups.find((x) => x.id === pid);
      if (!p) {
        p = { id: pid, name: c.parentName, kids: [] };
        groups.push(p);
      }
      p.kids.push(c);
    }
    return groups;
  };

  let pop = null;
  let draftParent = SCOPE_TOTAL;
  let query = '';

  /** 在「当前类型」的分类树里找已选分类；类型切换后旧分类自然不再命中 */
  const currentCat = () => {
    const v = cfg.value();
    return catsOf(v.budgetKind).find((c) => c.id === v.categoryId) ?? null;
  };

  /** 每次展开都从「现在的选择」重新出发，别把上次只看没选的中间态带进来 */
  const resetDraft = () => {
    const cur = currentCat();
    draftParent = cur ? (cur.parentId ?? cur.parentName) : SCOPE_TOTAL;
    query = '';
  };

  const paintTrigger = () => {
    const v = cfg.value();
    const kind = BUDGET_KINDS.find((k) => k.key === v.budgetKind) ?? BUDGET_KINDS[0];
    const cat = currentCat();
    trigger.setAttribute('data-kind', kind.key);
    const iconSlot = $('[data-bsp-icon]');
    if (iconSlot) {
      iconSlot.innerHTML = lucide(cat?.icon || kind.icon, 18)
        + `<span class="bsp-kind-dot" aria-hidden="true"></span>`;
    }
    const label = $('[data-bsp-label]');
    if (label) label.textContent = cat ? cat.name : '总预算';
    const sub = $('[data-bsp-sub]');
    if (sub) sub.textContent = cat ? `${kind.label} · ${cat.parentName}` : `${kind.label} · 整个账本`;
  };

  const close = () => {
    if (pop?.root?.isConnected) pop.close();
    pop = null;
    trigger.setAttribute('aria-expanded', 'false');
  };

  const isOpen = () => Boolean(pop?.root?.isConnected);

  const catChip = (c, tagged = false) => {
    const on = !tagged && c.id === cfg.value().categoryId;
    return `
      <button class="option-chip" type="button" role="menuitemradio" aria-checked="${on}"
              data-bsp-cat="${esc(c.id)}" title="${esc(`${c.parentName} › ${c.name}`)}">
        ${c.icon ? lucide(c.icon, 14) : ''}<span>${esc(c.name)}</span>
        ${tagged ? `<span class="option-chip__badge">${esc(c.parentName)}</span>` : ''}
      </button>`;
  };

  const bodyHtml = () => {
    const v = cfg.value();
    const q = query.trim().toLowerCase();
    const kind = BUDGET_KINDS.find((k) => k.key === v.budgetKind) ?? BUDGET_KINDS[0];
    const cats = catsOf(v.budgetKind);
    const parents = parentsOf(cats);
    const typeName = kind.label.replace('预算', '');

    /* 第一列：预算类型（记账三级面板同款，但只有预算的三类，带各自语义色） */
    const kindCol = `
      <div class="bsp__col bsp__col--type mega__col mega__col--type" data-bsp-col="type">
        <p class="mega__col-title">预算类型</p>
        <div class="mega__list">${BUDGET_KINDS.map((k) => {
          const on = k.key === v.budgetKind;
          return `
          <button class="mega__item bsp__kind--${k.tone}${on ? ' is-on' : ''}" type="button" role="menuitemradio"
                  aria-checked="${on}" data-bsp-kind="${esc(k.key)}">
            <span class="mega__item-icon">${lucide(k.icon, 17)}</span>
            <span class="mega__item-text">
              <span class="mega__item-name">${esc(k.label)}</span>
              <span class="mega__item-hint">${esc(k.hint)}</span>
            </span>
            ${on ? `<span class="mega__item-mark">${lucide('check', 16)}</span>` : ''}
          </button>`;
        }).join('')}</div>
      </div>`;

    /* 搜索态：三列让位，整幅宽度交给当前类型的命中结果（不跨类型，守住收支分流） */
    if (q) {
      const hits = cats.filter(
        (c) => c.name.toLowerCase().includes(q) || String(c.parentName ?? '').toLowerCase().includes(q),
      );
      return `<div class="bsp__panes mega__panes" data-bsp-panes data-mode="search">
        ${kindCol}
        <div class="bsp__col bsp__col--leaf mega__col mega__col--leaf" data-bsp-col="leaf">
          <p class="mega__col-title">${esc(kind.label)} · 命中 ${hits.length} 个分类</p>
          <div class="mega__grid">${hits.length
            ? hits.map((c) => catChip(c, true)).join('')
            : `<p class="mega__empty">没有匹配的${esc(typeName)}分类</p>`}</div>
        </div>
      </div>`;
    }

    /* 编辑一条「总预算」时定位不可改：第二列给出明确说明，不再放开定位 */
    if (cfg.lockScope) {
      return `<div class="bsp__panes mega__panes" data-bsp-panes data-mode="leaf-less">
        ${kindCol}
        <div class="bsp__col bsp__col--parent mega__col mega__col--parent" data-bsp-col="parent">
          <p class="mega__col-title">定位</p>
          <p class="mega__empty">总预算的定位固定为整个账本，编辑时不可改动。</p>
        </div>
      </div>`;
    }

    /* 第二列：总预算（可直接落定）+ 一级分类导航 */
    const totalOn = draftParent === SCOPE_TOTAL;
    const parentCol = `
      <div class="bsp__col bsp__col--parent mega__col mega__col--parent" data-bsp-col="parent">
        <p class="mega__col-title">定位 · ${esc(typeName)}分类</p>
        <div class="mega__list">
          <button class="mega__navitem${totalOn ? ' is-on' : ''}" type="button"
                  role="menuitemradio" aria-checked="${totalOn}" data-bsp-total>
            <span class="mega__navitem-icon">${lucide('target', 16)}</span>
            <span class="mega__navitem-name">总预算（整个账本）</span>
            ${totalOn && !cfg.value().categoryId ? `<span class="mega__item-mark">${lucide('check', 16)}</span>` : ''}
          </button>
          ${parents.length ? parents.map((p) => `
          <button class="mega__navitem${p.id === draftParent ? ' is-on' : ''}" type="button"
                  role="menuitem" aria-checked="${p.id === draftParent}" data-bsp-parent="${esc(p.id)}">
            <span class="mega__navitem-icon">${lucide('layers', 16)}</span>
            <span class="mega__navitem-name">${esc(p.name)}</span>
            <span class="mega__navitem-count">${p.kids.length}</span>
          </button>`).join('') : `<p class="mega__empty">该类型暂无分类，去「分类」页添加后即可按分类定位。</p>`}
        </div>
      </div>`;

    /* 第三列：当前一级分类下的二级 chips */
    const pane = parents.find((p) => p.id === draftParent);
    const leafCol = `
      <div class="bsp__col bsp__col--leaf mega__col mega__col--leaf" data-bsp-col="leaf">
        <p class="mega__col-title">${pane ? esc(pane.name) : '二级分类'}</p>
        ${pane
          ? `<div class="mega__grid">${pane.kids.map((c) => catChip(c)).join('')}</div>`
          : `<p class="mega__empty">一笔总约束，覆盖整个账本，不按${esc(typeName)}分类拆分。</p>`}
      </div>`;

    return `<div class="bsp__panes mega__panes" data-bsp-panes data-mode="cascade">
      ${kindCol}${parentCol}${leafCol}
    </div>`;
  };

  const menuHtml = () => `
    <div class="bsp" role="menu" aria-label="预算类型与定位">
      ${cfg.lockScope ? '' : `<div class="bsp__head">
        <span class="bsp__search-ico">${lucide('search', 15)}</span>
        <input class="bsp__search" type="search" data-bsp-search
               placeholder="搜索当前类型的分类" autocomplete="off" enterkeyhint="search" />
      </div>`}
      <div class="bsp__body" data-bsp-body>${bodyHtml()}</div>
      <div class="mega__foot">
        <span class="mega__hint">标签 / 专项项目请在表单下方补「归集标签」「专项项目名」</span>
        <button class="mega__clear" type="button" data-bsp-done>完成</button>
      </div>
    </div>`;

  const paintBody = () => {
    const body = pop?.root?.querySelector('[data-bsp-body]');
    if (!body) return;
    /* 改预算类型 / 换一级分类会重绘整个定位列表。不留住 scrollTop，刚滚到
       底部的分类会被弹回顶部，用户感觉同样是「滑不下去」。 */
    const top = body.scrollTop;
    body.innerHTML = bodyHtml();
    body.scrollTop = Math.min(top, Math.max(0, body.scrollHeight - body.clientHeight));
  };

  const commit = (patch) => {
    const prevKind = cfg.value().budgetKind;
    const nextKind = patch.budgetKind ?? prevKind;
    let nextCategory = cfg.lockScope || patch.categoryId === undefined
      ? cfg.value().categoryId
      : patch.categoryId;
    /* 收支分流的关键纪律：切换类型后，若已选分类不在新类型的分类树里，
       必须清掉，否则会存下「收入预算 + 支出分类」这种错配脏数据。
       探针在新建流程里切 income 时 categoryId 为空，不受影响。 */
    if (nextCategory && !catsOf(nextKind).some((c) => c.id === nextCategory)) {
      nextCategory = null;
    }
    /* 类型切换后，旧的一级分类分组属于另一支树，定位视图退回总预算 */
    if (patch.budgetKind && patch.budgetKind !== prevKind) draftParent = SCOPE_TOTAL;
    cfg.onPick({ budgetKind: nextKind, categoryId: nextCategory });
    paintTrigger();
    paintBody();
  };

  const open = () => {
    resetDraft();
    const handle = openPopover(trigger, menuHtml(), {
      width,
      align: 'start',
      /* 窄屏是视口居中卡片，桌面仍锚定在触发按钮旁；两者都不占弹窗层 */
      center: true,
      /* 菜单自带 .bsp__body 滚动区：定位列表长时用户要上下滑。原语已有
         「气泡内部滚动不收起」的兜底，这里仍显式声明，与三级分类菜单一致。 */
      closeOnScroll: false,
      onClose: () => {
        pop = null;
        trigger.setAttribute('aria-expanded', 'false');
      },
    });
    pop = handle;
    pop.root.classList.add('ov-pop--menu');
    pop.root.setAttribute('role', 'dialog');
    trigger.setAttribute('aria-expanded', 'true');

    pop.root.addEventListener('input', (e) => {
      if (!e.target.matches('[data-bsp-search]')) return;
      query = e.target.value ?? '';
      paintBody();
    });

    pop.root.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.bspKind) {
        commit({ budgetKind: btn.dataset.bspKind });
        return;
      }
      if (btn.hasAttribute('data-bsp-total')) {
        draftParent = SCOPE_TOTAL;
        commit({ categoryId: null });
        close();
        return;
      }
      if (btn.dataset.bspParent) {
        draftParent = btn.dataset.bspParent;
        paintBody();
        return;
      }
      if (btn.dataset.bspCat) {
        commit({ categoryId: btn.dataset.bspCat });
        close();
        return;
      }
      if (btn.hasAttribute('data-bsp-done')) close();
    });
  };

  trigger.addEventListener('click', () => {
    if (isOpen()) close();
    else open();
  });

  paintTrigger();
  return { paintTrigger, close, isOpen, open };
}
