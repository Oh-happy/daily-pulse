import { buildSync } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/ui', () => ({
  useSpace: () => ({ settings: { 'vault.config': {} }, vault: { vaultPath: '/test' }, day: '2026-12-29' })
}));
vi.mock('../../../src/renderer/components/ReadingLibrary', () => ({}));
vi.mock('../../../src/renderer/components/Markdown', () => ({}));

vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const ReviewChatDrawerPath = '../../../src/renderer/components/ReviewChatDrawer';
const { ReviewChatDrawer } = await import(ReviewChatDrawerPath);
const DailyHabitsCardPath = '../../../src/renderer/components/DailyHabitsCard';
const { DailyHabitsCard } = await import(DailyHabitsCardPath);

it('renders both chat layers open before effects or browser APIs run', () => {
  const html = renderToStaticMarkup(React.createElement(ReviewChatDrawer, {
    target: { scene: 'daily', title: '今日', key: '2026-12-29' },
    requestToken: 1, close: vi.fn()
  }));
  expect(html).toContain('class="shade chat-shade" data-state="open"');
  expect(html).toContain('class="review-chat" data-state="open"');
});

it('keeps the right chevron decorative and exposes the expanded habits region', () => {
  const html = renderToStaticMarkup(React.createElement(DailyHabitsCard));
  expect(html).toContain('aria-expanded="true"');
  expect(html).toMatch(/<svg[^>]*chevron-right[^>]*habits-chevron[^>]*aria-hidden="true"/);
  expect(html).toContain('class="habits-content" data-open="true" aria-hidden="false"');
});

it('keeps search results interactive and collapses habits immediately under reduced motion', () => {
  const css = readFileSync('src/renderer/styles/globals.css', 'utf8');
  expect(css).toMatch(/\.shade:has\(> \.search-modal\), \.search-modal \{\s*transition: none !important;\s*animation: none !important/);
  expect(css).not.toMatch(/\.search-modal \*[^{}]*\{[^}]*transition: none !important/);
  expect(css).toMatch(/\.search-hit \{[^}]*background 0\.12s ease,\s*border-color 0\.12s ease/);
  expect(css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'))).toContain('.habits-content { transition: opacity 120ms var(--ease-out); }');
});

// Use the project's Chromium runtime to exercise native focus and event capture.
it('checks habits geometry, toast replacement and modal isolation in Chromium with both motion preferences', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-overlay-'));
  try {
    const bundle = buildSync({
      stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
        import { overlayShortcut } from './src/renderer/components/ReviewChatDrawer';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { GlobalSearchModal } from './src/renderer/components/GlobalSearch';
        import { MemoDrawer } from './src/renderer/components/MemoDrawer';
        import { useState } from 'react';
        import { Toast, useReviewChat, useModalBackground } from './src/renderer/App';
        import { Workspace } from './src/renderer/components/ui';
        import { DailyHabitsCard } from './src/renderer/components/DailyHabitsCard';
        export async function run() {
          let now = 0, id = 0, escaped = 0, open, search, memo, removeMemo, closes = 0;
          const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
          const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
          const timers = new Map();
          window.setTimeout = (fn, ms) => {
            timers.set(++id, { fn, at: now + ms });
            return id;
          };
          window.clearTimeout = key => timers.delete(key);
          function tick(ms) {
            now += ms;
            for (const [key, timer] of timers) if (timer.at <= now) {
              timers.delete(key);
              flushSync(timer.fn);
            }
          }
          const check = (ok, name) => { if (!ok) throw Error(name); };
          const find = selector => document.querySelector(selector);
          const key = (key, options = {}) => {
            const e = new KeyboardEvent('keydown', { key, bubbles:true, cancelable:true, ...options });
            flushSync(() => document.activeElement.dispatchEvent(e));
            return e.defaultPrevented;
          };
          function Host() {
            const chat = useReviewChat();
            const [request, setRequest] = useState(0);
            memo = () => setRequest(n => n + 1);
            removeMemo = () => setRequest(0);
            const [searching, setSearching] = useState(false);
            search = () => { chat.openChat(undefined); setSearching(true); };
            const background = useModalBackground(searching || !!request || !!chat.chat);
            open = name => { setSearching(false); chat.openChat({ scene:'goal', key:name, title:name, body:'context', steps:[] }); };
            return <Workspace.Provider value={{vault:{vaultPath:'/test'}, settings:{'vault.config':{}}, day:'2026-12-29'}}>
              <Toast/><aside {...background}/><button {...background} className="rail-handle"/>
              <main {...background}><DailyHabitsCard/></main>{chat.renderChat('test')}
              {searching && <GlobalSearchModal onClose={() => setSearching(false)}/>}
              {!!request && <MemoDrawer openRequest={request} close={() => { closes++; removeMemo(); }}/> }
            </Workspace.Provider>;
          }
          window.addEventListener('keydown', e => {
            if (e.key === 'Escape') escaped++;
            if (overlayShortcut(e) === 'j') open('A');
            if (overlayShortcut(e) === 'k') search();
          });
          const root = createRoot(document.body.appendChild(document.createElement('div')));
          flushSync(() => root.render(<Host/>));
          const notice = detail => flushSync(() => window.dispatchEvent(new CustomEvent('notice',{detail})));
          notice('old');
          tick(4800);
          check(find('.toast').dataset.state === 'closing', 'toast exit');
          notice('new');
          tick(200);
          check(find('.toast').textContent === 'new' && find('.toast').dataset.state === 'open', 'toast replaced');
          const toggle = find('.habits-toggle');
          const region = find('.habits-content');
          const height = () => region.getBoundingClientRect().height;
          check(height() > 0, 'expanded habits height');
          if (reduced) {
            const style = getComputedStyle(region);
            const arrow = getComputedStyle(find('.habits-chevron'));
            check(style.transitionProperty === 'opacity' && style.transitionDuration === '0.12s', 'opacity only');
            check(arrow.transitionProperty === 'none' && arrow.transform === 'matrix(0, 1, -1, 0, 0, 0)', 'static expanded arrow');
          }
          toggle.focus();
          flushSync(() => toggle.click());
          check(find('.habits-content').inert, 'collapsed region inert');
          if (!reduced) await Promise.all(region.getAnimations().map(animation => animation.finished));
          check(height() === 0, 'collapsed height ' + height() + ' reduced=' + reduced);
          const isolated = () => ['aside', '.rail-handle', 'main'].every(selector => find(selector).inert);
          function checkTabs(selector) {
            const dialog = find(selector);
            const controls = [...dialog.querySelectorAll('button:enabled,input:enabled,textarea:enabled,select:enabled,a[href]')]
              .filter(node => !node.closest('[inert],[aria-hidden=true],[hidden]'));
            const first = controls[0], last = controls.at(-1);
            first.focus();
            check(key('Tab',{shiftKey:true}) && document.activeElement === last, selector + ' reverse wrap');
            check(key('Tab') && document.activeElement === first, selector + ' forward wrap');
          }
          flushSync(memo);
          await frame();
          check(isolated() && !find('.memo-drawer').closest('[inert]'), 'memo background inert');
          checkTabs('.memo-drawer');
          key('Escape');
          const shade = find('.memo-shade');
          check(shade.dataset.state === 'closing' && isolated(), 'memo exit isolation');
          toggle.focus();
          check(document.activeElement !== toggle, 'inert blocks focus');
          const hit = document.elementFromPoint(10, 10);
          check(hit === shade, 'closing shade receives hit');
          flushSync(() => hit.click());
          tick(70);
          flushSync(memo);
          await frame();
          tick(210);
          check(!closes && shade.dataset.state === 'open' && isolated(), 'memo reopened');
          key('Escape');
          tick(210);
          check(closes === 1 && !find('.memo-shade') && !find('main').inert && document.activeElement === toggle, 'memo restored');
          flushSync(memo);
          key('Escape');
          flushSync(removeMemo);
          tick(210);
          check(closes === 1 && !isolated(), 'memo unmount cancels close');
          flushSync(search);
          check(isolated() && find('.search-modal').contains(document.activeElement), 'search focus');
          key('Escape');
          check(!find('.search-modal') && !isolated() && document.activeElement === toggle, 'search restored');
          escaped = 0;
          key('j',{metaKey:true});
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const input = find('.review-chat textarea');
          check(input === document.activeElement, 'initial focus');
          check(isolated(), 'chat inert');
          checkTabs('.review-chat');
          input.focus();
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'draft');
          flushSync(() => input.dispatchEvent(new Event('input',{bubbles:true})));
          check(!find('.review-chat .primary').disabled, 'ready to submit');
          check(!key('Escape',{isComposing:true}) && !key('Escape',{keyCode:229}), 'IME default');
          check(find('.review-chat').dataset.state === 'open' && !escaped, 'IME isolated');
          check(key('Escape') && !escaped, 'Escape isolated');
          check(document.activeElement === find('.review-chat'), 'exit focus');
          check(!key('Escape',{isComposing:true}) && !key('Escape',{keyCode:229}) && !escaped, 'closing IME Escape');
          check(!key('Enter',{isComposing:true}) && !key('Tab',{keyCode:229}), 'closing IME defaults');
          check(key('Enter') && key('Tab') && key('Escape'), 'exit blocks keyboard');
          find('.review-chat .primary').click();
          check(!window.sent, 'no send during exit');
          tick(100);
          key('j',{ctrlKey:true});
          tick(210);
          check(input === document.activeElement && input.value === 'draft' && find('.review-chat').dataset.state === 'open', 'same target reopened');
          key('Escape');
          for (let i = 0; i < 2; i++) {
            key('k',{metaKey:true});
            check(!find('.review-chat') && find('.search-modal').contains(document.activeElement), 'instant search');
            tick(210);
            check(find('.search-modal').contains(document.activeElement), 'search keeps focus');
            key('j',{ctrlKey:true});
            check(!find('.search-modal') && document.activeElement === find('.review-chat textarea'), 'chat owns focus');
          }
          const requests = [];
          let cancelled = 0;
          window.dailyPulse.reviewChat.cancel = () => cancelled++;
          window.dailyPulse.reviewChat.send = () => new Promise((resolve,reject) => requests.push({resolve,reject}));
          const type = value => {
            const field = find('.review-chat textarea');
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,value);
            flushSync(() => field.dispatchEvent(new Event('input',{bubbles:true})));
          };
          const settle = async () => { await frame(); await frame(); };
          await settle();
          for (const success of [true,false]) {
            type('old');
            key('Enter');
            const old = requests.shift();
            check(old && find('.review-chat textarea').disabled, 'sending old');
            key('Escape');
            key('j',{metaKey:true});
            await settle();
            type('fresh');
            if (success) key('Enter');
            if (success) old.resolve({ok:true,data:{reply:'stale'}});
            else old.reject(Error('stale'));
            await settle();
            const field = find('.review-chat textarea');
            check(!find('.review-chat').textContent.includes('stale') && !find('.review-chat [role=alert]'), 'stale result');
            if (success) {
              check(field.disabled && find('.chat-turn.user').textContent === 'fresh', 'new send still pending');
              requests.shift().resolve({ok:true,data:{reply:'current'}});
              await settle();
              check(!field.disabled && find('.chat-turn.assistant').textContent.includes('current'), 'new reply retained');
            } else check(field.value === 'fresh' && !field.disabled && find('.chat-turn.assistant').textContent.includes('current'), 'fresh draft and history');
          }
          check(cancelled === 2, 'one cancellation per exit');
          key('Escape');
          flushSync(() => open('B'));
          tick(210);
          check(find('.review-chat h2').textContent === 'B' && document.activeElement === find('.review-chat textarea'), 'different target survives');
          key('Escape');
          tick(210);
          check(!find('.review-chat') && document.activeElement === toggle, 'restored focus ' + document.activeElement.outerHTML.slice(0,150) + ' inert=' + isolated() + ' chat=' + !!find('.review-chat'));
          root.unmount();
          return 'overlay-ok-' + reduced;
        }
      ` },
      alias: { '@shared': resolve('src/shared') }, loader: { '.css': 'empty' },
      bundle: true, write: false, jsx: 'automatic', format: 'iife', globalName: 'overlay',
      define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error'
    }).outputFiles[0].text;
    const main = join(dir, 'main.cjs');
    writeFileSync(main, `
      const { app, BrowserWindow } = require('electron');
      app.setPath('userData', __dirname);
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ show:false, webPreferences:{backgroundThrottling:false} });
        win.webContents.debugger.attach();
        for (const value of ['no-preference', 'reduce']) {
          await win.loadURL('about:blank');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled:true });
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{name:'prefers-reduced-motion', value}]
          });
          await win.webContents.insertCSS(${JSON.stringify(readFileSync('src/renderer/styles/globals.css', 'utf8'))});
          console.log(await win.webContents.executeJavaScript(${JSON.stringify(
            'window.dailyPulse={markdown:{onFileChanged:()=>()=>{}},notes:{onChanged:()=>()=>{},list:async()=>({ok:true,data:[]})},reviewChat:{send(){window.sent=true}}};' + bundle + '\noverlay.run()'
          )}));
        }
        app.exit(0);
      }).catch(error => { console.error(error); app.exit(1); });
    `);
    const electron = createRequire(import.meta.url)('electron');
    const output = execFileSync(electron, [main], { encoding: 'utf8', timeout: 15000 });
    expect(output).toContain('overlay-ok-false');
    expect(output).toContain('overlay-ok-true');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 25000);
