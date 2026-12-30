const SEG_SELECTOR = '.editorial-seg, .tabs, .memo-category';
const SIDEBAR_NAV_SELECTOR = 'aside > nav';

function isWrappedTabs(container: HTMLElement): boolean {
  if (!container.classList.contains('tabs')) return false;
  const buttons = Array.from(container.children).filter(
    (el): el is HTMLButtonElement => el.tagName === 'BUTTON'
  );
  if (buttons.length < 2) return false;
  const firstTop = buttons[0].offsetTop;
  return buttons.some((btn) => Math.abs(btn.offsetTop - firstTop) > 4);
}

function removeIndicator(container: HTMLElement, cls = 'seg-indicator') {
  const existing = container.querySelector<HTMLElement>(`:scope > .${cls}`);
  if (existing) existing.remove();
  delete container.dataset.hasIndicator;
  delete container.dataset.indicatorReady;
}

function syncContainer(container: HTMLElement) {
  if (!container.isConnected || container.offsetParent === null) return;
  if (isWrappedTabs(container)) {
    removeIndicator(container);
    return;
  }
  const active = container.querySelector<HTMLButtonElement>(":scope > button[aria-pressed='true']");
  if (!active || active.offsetWidth === 0) {
    removeIndicator(container);
    return;
  }

  let indicator = container.querySelector<HTMLElement>(':scope > .seg-indicator');
  const isNew = !indicator;
  if (!indicator) {
    indicator = document.createElement('span');
    indicator.className = 'seg-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    container.prepend(indicator);
  }

  const left = active.offsetLeft;
  const width = active.offsetWidth;
  const prevLeft = Number(indicator.dataset.prevLeft);
  const moved = !isNew && Number.isFinite(prevLeft) && Math.abs(left - prevLeft) > 6;
  indicator.dataset.prevLeft = String(left);
  indicator.style.transform = `translateX(${left}px)`;
  indicator.style.width = `${width}px`;
  if (moved) {
    delete indicator.dataset.stretching;
    void indicator.offsetWidth;
    indicator.dataset.stretching = '1';
  }
  if (active.dataset.category) indicator.dataset.category = active.dataset.category;
  else delete indicator.dataset.category;
  container.dataset.hasIndicator = 'true';

  if (isNew) {
    requestAnimationFrame(() => {
      if (container.isConnected && container.dataset.hasIndicator === 'true') {
        container.dataset.indicatorReady = 'true';
      }
    });
  }
}

function syncSidebarNav(nav: HTMLElement) {
  if (!nav.isConnected || nav.offsetParent === null) return;
  const active = nav.querySelector<HTMLButtonElement>("button[aria-current='true']");
  if (!active || active.offsetHeight === 0) {
    removeIndicator(nav, 'nav-rail-indicator');
    return;
  }

  const navRect = nav.getBoundingClientRect();
  const btnRect = active.getBoundingClientRect();
  if (navRect.height === 0 || btnRect.height === 0) return;

  let indicator = nav.querySelector<HTMLElement>(':scope > .nav-rail-indicator');
  const isNew = !indicator;
  if (!indicator) {
    indicator = document.createElement('span');
    indicator.className = 'nav-rail-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    nav.append(indicator);
  }

  const insetY = Math.min(8, Math.floor(btnRect.height * 0.24));
  const top = Math.round(btnRect.top - navRect.top + insetY);
  const height = Math.max(14, Math.round(btnRect.height - insetY * 2));
  indicator.style.transform = `translateY(${top}px)`;
  indicator.style.height = `${height}px`;
  nav.dataset.hasIndicator = 'true';

  if (isNew) {
    requestAnimationFrame(() => {
      if (nav.isConnected && nav.dataset.hasIndicator === 'true') {
        nav.dataset.indicatorReady = 'true';
      }
    });
  }
}

/**
 * Enhances all `.editorial-seg` segmented controls, single-row `.tabs` bars,
 * and the desktop sidebar `aside > nav` with GPU-composited sliding indicators.
 * Gracefully degrades when SSR or `prefers-reduced-motion: reduce` is active.
 */
export function initSlidingIndicators(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};

  const observed = new Set<HTMLElement>();
  const scrollBound = new Set<HTMLElement>();
  const spotlightBound = new Map<HTMLElement, { move: (e: PointerEvent) => void; leave: () => void }>();
  let frame = 0;

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (!(entry.target instanceof HTMLElement)) continue;
            if (entry.target.matches(SIDEBAR_NAV_SELECTOR)) syncSidebarNav(entry.target);
            else syncContainer(entry.target);
          }
        })
      : null;

  const onNavScroll = () => scheduleSync();

  const syncAll = () => {
    frame = 0;
    const segs = Array.from(document.querySelectorAll<HTMLElement>(SEG_SELECTOR));
    const navs = Array.from(document.querySelectorAll<HTMLElement>(SIDEBAR_NAV_SELECTOR));
    const current = new Set([...segs, ...navs]);

    for (const el of observed) {
      if (!current.has(el)) {
        resizeObserver?.unobserve(el);
        observed.delete(el);
      }
    }
    for (const el of segs) {
      if (!observed.has(el)) {
        observed.add(el);
        resizeObserver?.observe(el);
      }
      syncContainer(el);
    }
    for (const nav of navs) {
      if (!observed.has(nav)) {
        observed.add(nav);
        resizeObserver?.observe(nav);
      }
      const scroller = nav.querySelector<HTMLElement>('.nav-groups');
      if (scroller && !scrollBound.has(scroller)) {
        scrollBound.add(scroller);
        scroller.addEventListener('scroll', onNavScroll, { passive: true });
      }
      if (!spotlightBound.has(nav)) {
        const move = (e: PointerEvent) => {
          if (e.pointerType !== 'mouse') return;
          const rect = nav.getBoundingClientRect();
          nav.style.setProperty('--spot-x', `${Math.round(e.clientX - rect.left)}px`);
          nav.style.setProperty('--spot-y', `${Math.round(e.clientY - rect.top)}px`);
          nav.style.setProperty('--spot-opacity', '1');
        };
        const leave = () => {
          nav.style.setProperty('--spot-opacity', '0');
        };
        nav.addEventListener('pointermove', move, { passive: true });
        nav.addEventListener('pointerleave', leave, { passive: true });
        spotlightBound.set(nav, { move, leave });
      }
      syncSidebarNav(nav);
    }
  };

  function scheduleSync() {
    if (frame) return;
    frame = requestAnimationFrame(syncAll);
  }

  const mutationObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes' && record.target instanceof HTMLElement) {
        if (record.attributeName === 'aria-pressed' && record.target.parentElement?.matches(SEG_SELECTOR)) {
          syncContainer(record.target.parentElement);
          continue;
        }
        if (record.attributeName === 'aria-current') {
          const nav = record.target.closest<HTMLElement>(SIDEBAR_NAV_SELECTOR);
          if (nav) {
            syncSidebarNav(nav);
            continue;
          }
        }
      }
      if (record.type === 'childList') {
        scheduleSync();
        return;
      }
    }
  });

  mutationObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-pressed', 'aria-current']
  });

  window.addEventListener('resize', scheduleSync, { passive: true });
  scheduleSync();

  return () => {
    if (frame) cancelAnimationFrame(frame);
    mutationObserver.disconnect();
    resizeObserver?.disconnect();
    observed.clear();
    for (const scroller of scrollBound) scroller.removeEventListener('scroll', onNavScroll);
    scrollBound.clear();
    for (const [nav, handlers] of spotlightBound) {
      nav.removeEventListener('pointermove', handlers.move);
      nav.removeEventListener('pointerleave', handlers.leave);
    }
    spotlightBound.clear();
    window.removeEventListener('resize', scheduleSync);
  };
}
