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
  Pencil,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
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
const AUTOMATION_INDICES = [pages.indexOf(Automations), pages.indexOf(Collectors)];
const PRIMARY_NAV_TOP = [pages.indexOf(Dashboard), DAILY_PAGE_INDEX, MONTHLY_PAGE_INDEX];
const PRIMARY_NAV_BOTTOM = [TODO_PAGE_INDEX, GOALS_PAGE_INDEX, BROWSER_PAGE_INDEX];
const ALL_NAV_INDICES = [...PRIMARY_NAV_TOP, ...PRIMARY_NAV_BOTTOM, ...AUTOMATION_INDICES];
const automationExpandedKey = 'dailyPulse.sidebar.automationExpanded';
const customMottoKey = 'dailyPulse.sidebar.customMotto';

const DAILY_MOTTOS = [
  '每天进步一点点，复利会替你说话。',
  '记录不是为了回顾过去，而是为了看清方向。',
  '把复杂的事做简单，把简单的事做持久。',
  '慢一点没关系，只要方向对了就在变强。',
  '今天的复盘，是明天最省力的捷径。',
  '少即是多，先完成一件真正重要的事。',
  '长期主义不是等待，而是每天都交付一点价值。',
  '能写出来的思考，才真正属于你自己。',
  '别和昨天的焦虑纠缠，去赢下今天的一小步。',
  '把时间花在能产生积累的事情上。',
  '行动是治愈内耗最好的解药。',
  '专注当下这一小时，胜过空想一整天。',
  '真正的成长，藏在每一次诚实的复盘里。',
  '先跑通最小闭环，再持续打磨到极致。',
  '保持好奇，保持耐心，保持输出。',
  '每一次踩坑，记下来就变成了护城河。',
  '不要高估一天的变化，也别低估一年的积累。',
  '清晰的目标，能让一半的犹豫自动消失。',
  '与其追赶别人的节奏，不如走稳自己的每一步。',
  '好习惯不是靠意志力硬撑，而是靠系统托底。',
  '今天种下的思考，终会在某天长成能力。',
  '做难而正确的事，时间会站在你这边。',
  '把零散的灵感收拢，让它长成自己的知识树。',
  '完成比完美更重要，迭代比等待更有效。',
  '每天留十分钟给自己，世界会安静很多。',
  '看得见的进步，会给你源源不断的正反馈。',
  '学会对不重要的事说不，才抓得住核心成果。',
  '持续输入，更要持续沉淀和输出。',
  '稳扎稳打的每一天，都在悄悄拉开差距。',
  '愿你今天专注而从容，收获笃定的小确幸。'
] as const;

function mottoIndexForDay(day: string): number {
  let hash = 0;
  for (let i = 0; i < day.length; i += 1) {
    hash = (hash * 31 + day.charCodeAt(i)) >>> 0;
  }
  return hash % DAILY_MOTTOS.length;
}

function readAutomationExpanded(): boolean {
  try {
    return localStorage.getItem(automationExpandedKey) === '1';
  } catch {
    return false;
  }
}

function readCustomMotto(): string {
  try {
    return localStorage.getItem(customMottoKey) ?? '';
  } catch {
    return '';
  }
}

function DailyMottoCard({ day, mini }: { day: string; mini: boolean }) {
  const [offset, setOffset] = useState(0);
  const [custom, setCustom] = useState(readCustomMotto);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  if (mini) {
    return (
      <div className="row brand" title={custom || DAILY_MOTTOS[(mottoIndexForDay(day) + offset) % DAILY_MOTTOS.length]}>
        <Activity />
      </div>
    );
  }

  const activeText = custom.trim() || DAILY_MOTTOS[(mottoIndexForDay(day) + offset) % DAILY_MOTTOS.length];

  function saveDraft() {
    const cleaned = draft.replace(/\s+/g, ' ').trim().slice(0, 60);
    setCustom(cleaned);
    setEditing(false);
    try {
      if (cleaned) localStorage.setItem(customMottoKey, cleaned);
      else localStorage.removeItem(customMottoKey);
    } catch {
      // Storage is optional.
    }
  }

  if (editing) {
    return (
      <div className="motto-card editing">
        <input
          autoFocus
          value={draft}
          maxLength={60}
          placeholder="写一句座右铭（留空恢复每日轮换）"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              saveDraft();
            } else if (e.key === 'Escape') {
              setEditing(false);
            }
          }}
          onBlur={saveDraft}
        />
      </div>
    );
  }

  return (
    <div className="motto-card">
      <div className="motto-head">
        <span className="motto-badge">
          <Activity />
          每日一句
        </span>
        <div className="motto-actions">
          <button
            type="button"
            title="换一句"
            aria-label="换一句每日励志"
            onClick={() => {
              if (custom) {
                setCustom('');
                try { localStorage.removeItem(customMottoKey); } catch { /* ignore */ }
              }
              setOffset((n) => (n + 1) % DAILY_MOTTOS.length);
            }}
          >
            <RefreshCw />
          </button>
          <button
            type="button"
            title="自定义座右铭"
            aria-label="自定义座右铭"
            onClick={() => {
              setDraft(custom);
              setEditing(true);
            }}
          >
            <Pencil />
          </button>
        </div>
      </div>
      <p className="motto-text">{activeText}</p>
    </div>
  );
}

function Desktop() {
  const [automationOpen, setAutomationOpen] = useState(readAutomationExpanded);
  function toggleAutomation() {
    const next = !automationOpen;
    setAutomationOpen(next);
    try {
      localStorage.setItem(automationExpandedKey, next ? '1' : '0');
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
          <DailyMottoCard day={day} mini={mini} />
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
          <nav aria-label="工作区">
            <div className="nav-groups">
              {mini ? (
                ALL_NAV_INDICES.map(navButton)
              ) : (
                <>
                  <div className="nav-section">{PRIMARY_NAV_TOP.map(navButton)}</div>
                  <div className="nav-divider" aria-hidden="true" />
                  <div className="nav-section">{PRIMARY_NAV_BOTTOM.map(navButton)}</div>
                  <div className="nav-divider" aria-hidden="true" />
                  <div className="nav-group">
                    <button
                      className="nav-heading"
                      aria-expanded={automationOpen || AUTOMATION_INDICES.includes(page)}
                      onClick={toggleAutomation}
                    >
                      {automationOpen || AUTOMATION_INDICES.includes(page) ? <ChevronDown /> : <ChevronRight />}
                      自动化与采集
                    </button>
                    {(automationOpen || AUTOMATION_INDICES.includes(page)) &&
                      AUTOMATION_INDICES.map(navButton)}
                  </div>
                </>
              )}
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
            <button
              className="header-ai-btn"
              title={'AI 复盘对话（' + mod + '+J）'}
              onClick={globalChat}
            >
              <Sparkles />
              问 AI
              <small className="header-kbd">{mod}+J</small>
            </button>
            <Action
              className="header-search-btn"
              title={`搜索所有记录（${mod}+K）`}
              run={showSearch}
            >
              <Search />
              <span className="header-search-label">搜索记录…</span>
              <small className="header-kbd">{mod}+K</small>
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
              <Action className="header-vault-btn" run={storageSettings}>飞书基底 · {vault.feishuReady ? '已就绪' : '待配置'}</Action>
            ) : <Action
              className="header-vault-btn"
              title={vault.vaultPath ?? '选择知识库文件夹'}
              run={() =>
                vault.exists && vault.vaultPath
                  ? ipc(api.system.openPath(vault.vaultPath))
                  : choose()
              }
            >
              <FolderOpen />
              {vault.exists ? '打开知识库' : '选择知识库'}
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
