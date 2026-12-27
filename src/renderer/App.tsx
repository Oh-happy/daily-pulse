import { workspaceKey } from './lib/review-context';
import { clearReviewSessions, ReviewChatDrawer, type ChatTarget } from './components/ReviewChatDrawer';
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  BookOpen,
  CalendarClock,
  CalendarCheck2,
  ChartNoAxesCombined,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  FolderOpen,
  Globe,
  LayoutGrid,
  PanelLeft,
  PenLine,
  Search,
  Settings,
  Target,
  WifiOff
} from 'lucide-react';
import {
  Workspace,
  Action,
  api,
  canLeave,
  ipc,
  mod,
  notify,
  today,
  Toggle,
  useRead,
  useSyncStatus,
  syncLabels,
  useTick
} from './components/ui';
import TodoPage from './pages/TodoPage';
import Dashboard from './pages/DashboardPage';
import { Daily, Monthly } from './pages/Reviews';
import Automations from './pages/AutomationsPage';
import Collectors from './pages/CollectorsPage';
import Preferences from './pages/SettingsPage';
import { HybridPlanSync, FeishuPlansBoard, TableToolbar } from './components/FeishuPlansBoard';
import GoalsPage from './pages/GoalsPage';
import BrowserPage from './pages/BrowserPage';
import { QuickNoteModal } from './components/Notes';
import { GlobalSearchModal } from './components/GlobalSearch';
import { validDate } from './lib/roadmap';

class Boundary extends Component<{ children: ReactNode }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  render() {
    return this.state.broken ? (
      <section>
        <WifiOff />
        暂时无法显示此视图，请检查应用连接。
        <button onClick={() => location.reload()}>重新加载</button>
      </section>
    ) : (
      this.props.children
    );
  }
}
function Toast() {
  const [message, set] = useState('');
  useEffect(() => {
    let timer: number;
    function show(e: Event) {
      clearTimeout(timer);
      set((e as CustomEvent).detail);
      timer = window.setTimeout(() => set(''), 4800);
    }
    window.addEventListener('notice', show);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('notice', show);
    };
  }, []);
  return message ? (
    <button className="toast" role="status" onClick={() => set('')}>
      {message}
    </button>
  ) : null;
}
function formatCountdown(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60000));
  if (totalMinutes < 60) return `${totalMinutes} 分钟后`;
  if (totalMinutes < 1440) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${hours} 小时 ${minutes} 分后` : `${hours} 小时后`;
  }
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  return hours > 0 ? `${days} 天 ${hours} 小时后` : `${days} 天后`;
}
const pages = [Dashboard, Daily, Monthly, Automations, Collectors, Preferences, TodoPage, GoalsPage, BrowserPage];
const SETTINGS_PAGE_INDEX = pages.indexOf(Preferences);
const BROWSER_PAGE_INDEX = pages.indexOf(BrowserPage);
const DAILY_PAGE_INDEX = pages.indexOf(Daily);
const MONTHLY_PAGE_INDEX = pages.indexOf(Monthly);
const TODO_PAGE_INDEX = pages.indexOf(TodoPage);
const GOALS_PAGE_INDEX = pages.indexOf(GoalsPage);
const names = [
  '今日概览',
  '每日总结',
  '月度成长',
  '定时任务',
  '采集与追踪',
  '系统设置',
  '待办事项',
  '目标与计划',
  '阅读空间'
];
const icons = [
  LayoutGrid,
  BookOpen,
  ChartNoAxesCombined,
  CalendarClock,
  Database,
  Settings,
  CalendarCheck2,
  Target,
  Globe
];
const navGroups = [
  { id: 'reviews', title: '日常复盘', indices: [pages.indexOf(Dashboard), DAILY_PAGE_INDEX, MONTHLY_PAGE_INDEX] },
  { id: 'planning', title: '规划与阅读', indices: [TODO_PAGE_INDEX, GOALS_PAGE_INDEX, BROWSER_PAGE_INDEX] },
  { id: 'system', title: '系统与采集', indices: [pages.indexOf(Automations), pages.indexOf(Collectors)] }
];
const collapsedGroupsKey = 'dailyPulse.sidebar.collapsedGroups';

function readCollapsedGroups(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(collapsedGroupsKey) ?? '[]');
    return Array.isArray(saved) ? navGroups.map(({ id }) => id).filter((id) => saved.includes(id)) : [];
  } catch {
    return [];
  }
}

function Desktop() {
  const [collapsedGroups, setCollapsedGroups] = useState(readCollapsedGroups);
  function toggleGroup(id: string) {
    const next = collapsedGroups.includes(id)
      ? collapsedGroups.filter((key) => key !== id)
      : [...collapsedGroups, id];
    setCollapsedGroups(next);
    try {
      localStorage.setItem(collapsedGroupsKey, JSON.stringify(next));
    } catch {
      // Keep navigation usable when storage is unavailable.
    }
  }
  const [page, setPage] = useState(0),
    [version, bump] = useState(0);
  const [rail, setRail] = useState<'full' | 'mini' | 'hidden'>(() => {
    try {
      const saved = localStorage.getItem('dailyPulse.sidebar.mode');
      if (saved === 'mini' || saved === 'hidden') return saved;
    } catch { /* Storage is optional. */ }
    return 'full';
  });
  const mini = rail === 'mini';
  const hidden = rail === 'hidden';
  useEffect(() => {
    try { localStorage.setItem('dailyPulse.sidebar.mode', rail); } catch { /* Session only. */ }
  }, [rail]);
  const [todoTarget, setTodoTarget] = useState<{ date?: string; index?: number; token: number }>();
  const [dailyTarget, setDailyTarget] = useState<{
    period?: string;
    query?: string;
    token: number;
  }>();
  const [monthlyTarget, setMonthlyTarget] = useState<{
    section?: string;
    period?: string;
    query?: string;
    token: number;
  }>();
  const [goalsTarget, setGoalsTarget] = useState<{ goalId?: string; token: number }>();
  const [chat, openChat] = useState<ChatTarget>();
  const pendingBrowserUrl = useRef<string>();
  useEffect(() => {
    if (page === BROWSER_PAGE_INDEX && pendingBrowserUrl.current) {
      window.dispatchEvent(new CustomEvent('browser:open', {detail: pendingBrowserUrl.current}));
      pendingBrowserUrl.current = undefined;
    }
  }, [page]);
  function showSearch() {
    openChat(undefined);
    setSearchOpen(true);
  }
  function globalChat() {
    setSearchOpen(false);
    const key = today();
    openChat({scene:'global', key, title:key + ' · 今日概览'});
  }
  const [searchOpen, setSearchOpen] = useState(false);
  const todoTokenRef = useRef(0);
  const dailyTokenRef = useRef(0);
  const monthlyTokenRef = useRef(0);
  const goalsTokenRef = useRef(0);
  const refresh = useCallback(() => bump((n) => n + 1), []);
  const time = useTick(30000),
    day = today();
  const settings = useRead(api.settings.getAll, [version]),
    vault = useRead(api.markdown.getVaultStatus, [version]);
  const jobs = useRead(api.scheduler.listJobs, [version, time]) ?? [],
    tracker = useRead(api.appTracker.getStatus, [version, time]);
  const storageMode = vault?.storageMode ?? 'local';
  const syncEnabled = storageMode !== 'feishu' && !!vault?.exists && !!settings?.['vault.config'].gitSync?.enabled;
  const sync = useSyncStatus(version, syncEnabled);
  const warning = sync?.state === 'conflict' || sync?.state === 'error';
  const theme = settings?.['system.config'].theme;
  useEffect(() => {
    if (theme) {
      document.documentElement.dataset.theme = theme;
    }
  }, [theme]);
  useEffect(() => {
    const off = api.scheduler.onRunUpdated(refresh);
    window.addEventListener('focus', refresh);
    return () => {
      off();
      window.removeEventListener('focus', refresh);
    };
  }, []);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        globalChat();
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        showSearch();
      }
    }
    window.addEventListener('keydown', onKey);
    const off = api.reviewChat.onOpen(target => target === 'search' ? showSearch() : globalChat());
    return () => { off(); window.removeEventListener('keydown', onKey); };
  }, []);
  const workspace = settings && vault ? workspaceKey(vault.vaultPath, settings['vault.config']) : undefined;
  const lastWorkspace = useRef(workspace);
  useEffect(() => {
    if (!workspace) return;
    if (lastWorkspace.current && workspace !== lastWorkspace.current) {
      clearReviewSessions();
      openChat(undefined);
    }
    lastWorkspace.current = workspace;
  }, [workspace]);
  const ready = !!settings && !!vault;
  const next = jobs
    .filter((j) => j.enabled && j.nextRunAt)
    .map((j) => Date.parse(j.nextRunAt!))
    .sort((a, b) => a - b)[0];
  if (!ready || !settings || !vault)
    return (
      <section>
        正在连接本地工作区… <button onClick={refresh}>重试</button>
      </section>
    );
  const sys = settings['system.config'];
  const ai = settings['ai.config'];
  const Page = pages[page];
  function navButton(index: number) {
    const Icon = icons[index];
    return (
      <button title={names[index]} key={index} aria-current={index === page} onClick={() => go(index)}>
        <Icon />
        {!mini && names[index]}
      </button>
    );
  }
  function storageSettings() {
    if (page === SETTINGS_PAGE_INDEX) window.dispatchEvent(new Event('vault-settings'));
    else if (canLeave()) {
      sessionStorage.setItem('vault-settings', '1');
      setPage(SETTINGS_PAGE_INDEX);
    }
  }
  function go(i: number) {
    if (i !== page && canLeave()) {
      setTodoTarget(undefined);
      setDailyTarget(undefined);
      setMonthlyTarget(undefined);
      setGoalsTarget(undefined);
      setPage(i);
      document.querySelector('main')?.scrollTo(0, 0);
    }
  }
  function openTodo(date?: string, index?: number) {
    if (page !== TODO_PAGE_INDEX && !canLeave()) return;
    const targetDate = date && validDate(date) ? date : undefined;
    todoTokenRef.current += 1;
    setTodoTarget({ date: targetDate, index, token: todoTokenRef.current });
    if (page !== TODO_PAGE_INDEX) {
      setPage(TODO_PAGE_INDEX);
      document.querySelector('main')?.scrollTo(0, 0);
    }
  }
  function openDaily(date?: string, query?: string) {
    const targetDate = date && validDate(date) ? date : undefined;
    if (page !== DAILY_PAGE_INDEX && !canLeave()) return;
    dailyTokenRef.current += 1;
    setDailyTarget({ period: targetDate, query, token: dailyTokenRef.current });
    if (page !== DAILY_PAGE_INDEX) {
      setPage(DAILY_PAGE_INDEX);
      document.querySelector('main')?.scrollTo(0, 0);
    }
  }
  function openMonthly(month?: string, query?: string, section?: string) {
    const targetMonth = month && /^\d{4}-\d{2}$/.test(month) ? month : undefined;
    if (page !== MONTHLY_PAGE_INDEX && !canLeave()) return;
    monthlyTokenRef.current += 1;
    setMonthlyTarget({ period: targetMonth, query, section, token: monthlyTokenRef.current });
    if (page !== MONTHLY_PAGE_INDEX) {
      setPage(MONTHLY_PAGE_INDEX);
      document.querySelector('main')?.scrollTo(0, 0);
    }
  }
  function openGoals(goalId?: string) {
    if (page !== GOALS_PAGE_INDEX && !canLeave()) return;
    goalsTokenRef.current += 1;
    setGoalsTarget({ goalId, token: goalsTokenRef.current });
    if (page !== GOALS_PAGE_INDEX) {
      setPage(GOALS_PAGE_INDEX);
      document.querySelector('main')?.scrollTo(0, 0);
    }
  }
  function openBrowser(url: string) {
    if (page !== BROWSER_PAGE_INDEX && !canLeave()) return;
    // Native WebContentsView is opened only after the browser page is mounted.
    openChat(undefined);
    if (page === BROWSER_PAGE_INDEX) window.dispatchEvent(new CustomEvent('browser:open', { detail: url }));
    else pendingBrowserUrl.current = url;
    if (page !== BROWSER_PAGE_INDEX) {
      setPage(BROWSER_PAGE_INDEX);
      document.querySelector('main')?.scrollTo(0, 0);
    }
  }
  async function choose() {
    if (!canLeave()) return;
    const vaultPath = await ipc(
      api.system.selectDirectory({ title: '选择本地目录或 Obsidian Vault' })
    );
    if (vaultPath) {
      await ipc(
        api.settings.updateSection('vault.config', { ...settings!['vault.config'], vaultPath })
      );
      setTodoTarget(undefined);
      setDailyTarget(undefined);
      setMonthlyTarget(undefined);
      setGoalsTarget(undefined);
      refresh();
      notify('知识库已连接');
    }
  }
  return (
    <Workspace.Provider
      value={{
        settings,
        vault,
        storageMode,
        storageReady: vault.effectiveReady ?? vault.exists,
        jobs,
        tracker,
        version,
        refresh,
        go,
        openTodo,
        openDaily,
        openMonthly,
        openGoals,
        openBrowser,
        openChat: target => { setSearchOpen(false); openChat(target); },
        choose,
        day
      }}
    >
      <div className={'shell ' + (hidden ? 'rail-hidden' : rail)}>
        <aside aria-hidden={hidden}>
          <div className="row brand">
            <Activity />
            {!mini && 'DailyPulse'}
          </div>
          <button
            className="capture"
            title="随手记"
            onClick={() => {
              void ipc(api.system.openQuickNoteWindow()).catch(() => notify('无法打开随手记'));
            }}
          >
            <PenLine />
            {!mini && (
              <>
                随手记
                <small>
                  {sys.quickNoteShortcut
                    .replace('CommandOrControl', mod)
                    .replace('Shift', mod === '⌘' ? '⇧' : 'Shift')}
                </small>
              </>
            )}
          </button>
          <button
            className="search-side"
            title={`搜索所有记录（${mod}+K）`}
            onClick={showSearch}
          >
            <Search />
            {!mini && (
              <>
                搜索
                <small>{mod}+K</small>
              </>
            )}
          </button>
          <nav aria-label="工作区">
            <div className="nav-groups">
              {mini ? navGroups.flatMap(({ indices }) => indices.map(navButton)) :
                navGroups.map(({ id, title, indices }) => {
                  const expanded = !collapsedGroups.includes(id);
                  return (
                    <div key={id} className="nav-group">
                      <button className="nav-heading" aria-expanded={expanded} onClick={() => toggleGroup(id)}>
                        {expanded ? <ChevronDown /> : <ChevronRight />}
                        {title}
                      </button>
                      {expanded && indices.map(navButton)}
                    </div>
                  );
                })}
            </div>
            <div className="nav-settings">{navButton(SETTINGS_PAGE_INDEX)}</div>
          </nav>
          {!mini && (
            <section className="status">
              <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                <span
                  className="dot"
                  data-state={tracker?.running ? 'running' : tracker?.enabled ? 'paused' : 'off'}
                  aria-hidden="true"
                />
                <Toggle
                  label={
                    tracker?.running
                      ? 'App 追踪运行中'
                      : tracker?.enabled
                        ? '追踪已暂停'
                        : 'App 追踪已关闭'
                  }
                  value={!!tracker?.enabled}
                  set={async (b) => {
                    await ipc(api.appTracker.setEnabled(b));
                    refresh();
                  }}
                />
              </div>
              <small>
                引擎 ·{' '}
                {(() => {
                  const activeProfile =
                    ai.activeProfileId && Array.isArray(ai.profiles)
                      ? ai.profiles.find((p) => p.id === ai.activeProfileId)
                      : undefined;
                  if (activeProfile) {
                    return activeProfile.name;
                  }
                  if (ai.activeProvider === 'magpie') {
                    return 'Magpie · ' + (ai.magpie.selectedModel || '本机');
                  }
                  if (ai.activeProvider === 'cc_switch') {
                    return (
                      'CC-Switch · ' +
                      (ai.ccSwitch?.model || ai.ccSwitch?.providerId || '未选择')
                    );
                  }
                  if (ai.activeProvider === 'api') {
                    return ai.api.vendor + ' API';
                  }
                  return ai.cli.tool + ' CLI';
                })()}
              </small>
              <small>{next ? '下次任务 · ' + formatCountdown(next - time) : '暂无计划任务'}</small>
            </section>
          )}
        </aside>
        <button className="rail-handle" aria-expanded={!hidden}
          aria-label={hidden ? '展开侧边栏' : '收起侧边栏'}
          title={hidden ? '展开侧边栏' : '收起侧边栏'}
          onClick={() => setRail(hidden ? 'full' : 'hidden')}>
          {hidden ? <ChevronRight /> : <ChevronLeft />}
        </button>
        <main>
          <header className="row">
            <button title={rail === 'full' ? '切换为图标导航' : '展开完整导航'} aria-expanded={rail === 'full'} onClick={() => setRail(rail === 'full' ? 'mini' : 'full')}>
              <PanelLeft />
            </button>
            工作区 <ChevronRight />
            <b>{names[page]}</b>
            <span className="grow" />
            <button title={'AI 对话（' + mod + '+J）'} onClick={globalChat}>问 AI</button>
            <Action
              className="search-trigger"
              title={`搜索所有记录（${mod}+K）`}
              run={showSearch}
            >
              <Search />
              搜索
              <small className="search-kbd">{mod}+K</small>
            </Action>
            {syncEnabled && sync && (
              <Action
                className={warning ? 'notice warn' : ''}
                disabled={sync.state === 'syncing'}
                run={async () => {
                  if (warning || sync.state === 'unconfigured') {
                    if (!canLeave()) return;
                    if (page === SETTINGS_PAGE_INDEX) window.dispatchEvent(new Event('vault-settings'));
                    else {
                      sessionStorage.setItem('vault-settings', '1');
                      setPage(SETTINGS_PAGE_INDEX);
                    }
                    return;
                  }
                  notify((await ipc(api.vaultSync.syncNow())).message);
                }}
              >
                {syncLabels[sync.state]}
              </Action>
            )}
            {storageMode === 'hybrid' && <>
              <HybridPlanSync />
              <em title={vault.feishuErrorMessage}>飞书双写 · {vault.feishuReady ? '就绪' : '待配置'}</em>
            </>}
            {storageMode === 'feishu' ? (
              <Action run={storageSettings}>飞书基底 · {vault.feishuReady ? '已就绪' : '待配置'}</Action>
            ) : <Action
              title={vault.vaultPath ?? '选择目录'}
              run={() =>
                vault.exists && vault.vaultPath
                  ? ipc(api.system.openPath(vault.vaultPath))
                  : choose()
              }
            >
              <FolderOpen />
              {vault.exists ? '打开 Vault' : '未连接'}
            </Action>}
          </header>
          <div className="content">
            {storageMode === 'feishu' && !vault.feishuReady && (
              <div className="notice row">纯飞书基底尚未配置完成，请前往系统设置完成知识库与存储基底配置。
                <Action run={storageSettings}>前往设置</Action>
              </div>
            )}
            {storageMode !== 'feishu' && !vault.exists && (
              <div className="notice row">
                <span className="grow">
                  选择本地 Markdown 目录开始复盘，也可使用现有 Obsidian Vault。
                </span>
                <Action className="primary" run={choose}>
                  选择知识库
                </Action>
              </div>
            )}
            <Boundary key={page === SETTINGS_PAGE_INDEX ? page : storageMode + page}>
              {page === TODO_PAGE_INDEX && storageMode === 'feishu' ? (
                <><h1>未来计划</h1><TableToolbar archive={false} /><FeishuPlansBoard /></>
              ) : page === TODO_PAGE_INDEX ? (
                <TodoPage
                  key={vault.vaultPath}
                  initialDate={todoTarget?.date}
                  focusIndex={todoTarget?.index}
                  focusToken={todoTarget?.token}
                />
              ) : page === DAILY_PAGE_INDEX ? (
                <Daily
                  key={vault.vaultPath}
                  focusPeriod={dailyTarget?.period}
                  focusQuery={dailyTarget?.query}
                  focusToken={dailyTarget?.token}
                />
              ) : page === MONTHLY_PAGE_INDEX ? (
                <Monthly
                  key={vault.vaultPath}
                  focusPeriod={monthlyTarget?.period}
                  focusSection={monthlyTarget?.section}
                  focusQuery={monthlyTarget?.query}
                  focusToken={monthlyTarget?.token}
                />
              ) : page === GOALS_PAGE_INDEX ? (
                <GoalsPage
                  key={vault.vaultPath}
                  focusGoalId={goalsTarget?.goalId}
                  focusToken={goalsTarget?.token}
                />
              ) : page === BROWSER_PAGE_INDEX ? (
                <BrowserPage searchOpen={searchOpen || !!chat} />
              ) : (
                <Page key={vault.vaultPath} searchOpen={searchOpen} />
              )}
            </Boundary>
          </div>
        </main>
        {chat && workspace === lastWorkspace.current && <ReviewChatDrawer key={JSON.stringify([workspace,chat.scene,chat.key])}
          target={chat} close={() => openChat(undefined)} />}
        {searchOpen && <GlobalSearchModal onClose={() => setSearchOpen(false)} />}
      </div>
    </Workspace.Provider>
  );
}
export default function App() {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const sync = () => setHash(location.hash);
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  return (
    <Boundary>
      <Toast />
      {hash.startsWith('#/quick-note') ? <QuickNoteModal /> : <Desktop />}
    </Boundary>
  );
}
