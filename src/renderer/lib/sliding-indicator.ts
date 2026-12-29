const SELECTOR = '.editorial-seg, .tabs';

function isWrappedTabs(container: HTMLElement): boolean {
  if (!container.classList.contains('tabs')) return false;
  const buttons = Array.from(container.children).filter(
    (el): el is HTMLButtonElement => el.tagName === 'BUTTON'
  );
  if (buttons.length < 2) return false;
  const firstTop = buttons[0].offsetTop;
  return buttons.some((btn) => Math.abs(btn.offsetTop - firstTop) > 4);
}

function removeIndicator(container: HTMLElement) {
  const existing = container.querySelector<HTMLElement>(':scope > .seg-indicator');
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
  indicator.style.transform = `translateX(${left}px)`;
  indicator.style.width = `${width}px`;
  container.dataset.hasIndicator = 'true';

  if (isNew) {
    requestAnimationFrame(() => {
      if (container.isConnected && container.dataset.hasIndicator === 'true') {
        container.dataset.indicatorReady = 'true';
      }
    });
  }
}

/**
 * Enhances all `.editorial-seg` segmented controls and single-row `.tabs` bars
 * with a GPU-composited sliding indicator (`transform: translateX`).
 * Gracefully degrades when SSR or `prefers-reduced-motion: reduce` is active.
 */
export function initSlidingIndicators(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};

  const observed = new Set<HTMLElement>();
  let frame = 0;

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (entry.target instanceof HTMLElement) {
              syncContainer(entry.target);
            }
          }
        })
      : null;

  const syncAll = () => {
    frame = 0;
    const current = new Set(Array.from(document.querySelectorAll<HTMLElement>(SELECTOR)));
    for (const el of observed) {
      if (!current.has(el)) {
        resizeObserver?.unobserve(el);
        observed.delete(el);
      }
    }
    for (const el of current) {
      if (!observed.has(el)) {
        observed.add(el);
        resizeObserver?.observe(el);
      }
      syncContainer(el);
    }
  };

  const scheduleSync = () => {
    if (frame) return;
    frame = requestAnimationFrame(syncAll);
  };

  const mutationObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (
        record.type === 'attributes' &&
        record.target instanceof HTMLElement &&
        record.target.parentElement?.matches(SELECTOR)
      ) {
        syncContainer(record.target.parentElement);
        continue;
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
    attributeFilter: ['aria-pressed']
  });

  window.addEventListener('resize', scheduleSync, { passive: true });
  scheduleSync();

  return () => {
    if (frame) cancelAnimationFrame(frame);
    mutationObserver.disconnect();
    resizeObserver?.disconnect();
    observed.clear();
    window.removeEventListener('resize', scheduleSync);
  };
}
