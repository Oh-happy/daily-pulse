import { workspaceKey } from './lib/review-context';
import { clearReviewSessions, overlayShortcut, ReviewChatDrawer, type ChatTarget } from './components/ReviewChatDrawer';
import { Component, useCallback, useEffect, useLayoutEffect, type FocusEvent, useRef, useState, type ReactNode } from 'react';
import type { DeepLinkUiEvent } from '@shared/types';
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
  NotebookPen,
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
import { Daily as ReviewPage, Monthly as GrowthPage } from './pages/Reviews';
import Automations from './pages/AutomationsPage';
import Collectors from './pages/CollectorsPage';
import Preferences from './pages/SettingsPage';
import { HybridPlanSync, FeishuPlansBoard, TableToolbar } from './components/FeishuPlansBoard';
import GoalsPage from './pages/GoalsPage';
import BrowserPage from './pages/BrowserPage';
import KnowledgePage from './pages/KnowledgePage';
import { QuickNoteModal } from './components/Notes';
import { MemoDrawer } from './components/MemoDrawer';
import { GlobalSearchModal } from './components/GlobalSearch';
import { ensurePipelineProgressSubscription } from './lib/pipeline-progress-store';
import { initSlidingIndicators } from './lib/sliding-indicator';
import { validDate } from './lib/roadmap';
import type { WorkdeskTodoTarget } from './lib/workdesk-tasks';
import type { WorkdeskReminderNotice } from '@shared/types/workdesk';
import { WorkdeskReminderBanner } from './components/WorkdeskReminderBanner';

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
// Keep the opener across modal switches, including the drawer exit animation.
export function useModalBackground(active: boolean) {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!active && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, [active]);
  return {
    ...(active ? { inert: '' } : {}),
    onFocusCapture(event: FocusEvent<HTMLElement>) {
      if (!active) opener.current = event.target;
    }
  };
}

export function useReviewChat() {
  const sequence = useRef(0);
  const [request, setRequest] = useState<{ target: ChatTarget; token: number }>();
  function openChat(target?: ChatTarget) {
    setRequest(target && { target, token: ++sequence.current });
  }
  function renderChat(workspace?: string) {
    if (!request) return null;
    const { target, token } = request;
    return <ReviewChatDrawer key={JSON.stringify([workspace, target.scene, target.key])}
      target={target} requestToken={token}
      close={() => setRequest(current => current === request ? undefined : current)} />;
  }
  return { chat: request, openChat, renderChat };
}

export function Toast() {
  const [message, setMessage] = useState('');
  const [closing, setClosing] = useState(false);
  const timer = useRef<number>();
  const dismiss = useCallback(() => {
    window.clearTimeout(timer.current);
    setClosing(true);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    timer.current = window.setTimeout(() => setMessage(''), reduced ? 140 : 180);
  }, []);
  useEffect(() => {
    function show(e: Event) {
      window.clearTimeout(timer.current);
      setMessage((e as CustomEvent<string>).detail);
      setClosing(false);
      timer.current = window.setTimeout(dismiss, 4800);
    }
    window.addEventListener('notice', show);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener('notice', show);
    };
  }, [dismiss]);
  return message ? (
    <button className="toast" role="status" data-state={closing ? 'closing' : 'open'} onClick={dismiss}>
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
const pages = [Dashboard, ReviewPage, GrowthPage, Automations, Collectors, Preferences, TodoPage, GoalsPage, BrowserPage, KnowledgePage];
const SETTINGS_PAGE_INDEX = pages.indexOf(Preferences);
const BROWSER_PAGE_INDEX = pages.indexOf(BrowserPage);
const KNOWLEDGE_PAGE_INDEX = pages.indexOf(KnowledgePage);
const REVIEW_PAGE_INDEX = pages.indexOf(ReviewPage);
const GROWTH_PAGE_INDEX = pages.indexOf(GrowthPage);
const TODO_PAGE_INDEX = pages.indexOf(TodoPage);
const GOALS_PAGE_INDEX = pages.indexOf(GoalsPage);
const names = [
  '今日概览',
  '复盘总结',
  '成长档案',
  '定时任务',
  '采集与追踪',
  '系统设置',
  '待办事项',
  '目标与计划',
  '阅读空间',
  '知识笔记'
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
  Globe,
  NotebookPen
];
const AUTOMATION_INDICES = [pages.indexOf(Automations), pages.indexOf(Collectors)];
const PRIMARY_NAV_TOP = [pages.indexOf(Dashboard), REVIEW_PAGE_INDEX, GROWTH_PAGE_INDEX];
const PRIMARY_NAV_BOTTOM = [TODO_PAGE_INDEX, GOALS_PAGE_INDEX, BROWSER_PAGE_INDEX, KNOWLEDGE_PAGE_INDEX];
const ALL_NAV_INDICES = [...PRIMARY_NAV_TOP, ...PRIMARY_NAV_BOTTOM, ...AUTOMATION_INDICES];
const automationExpandedKey = 'dailyPulse.sidebar.automationExpanded';
const customMottoKey = 'dailyPulse.sidebar.customMotto';

const DAILY_MOTTOS: readonly { text: string; author: string }[] = [
  { text: '千里之行，始于足下。', author: '老子' },
  { text: '不积跬步，无以至千里；不积小流，无以成江海。', author: '荀子' },
  { text: '吾日三省吾身。', author: '曾子' },
  { text: '知行合一，致良知。', author: '王阳明' },
  { text: '物来顺应，未来不迎，当时不杂，既过不恋。', author: '曾国藩' },
  { text: '路漫漫其修远兮，吾将上下而求索。', author: '屈原' },
  { text: '博观而约取，厚积而薄发。', author: '苏轼' },
  { text: '学而不思则罔，思而不学则殆。', author: '孔子' },
  { text: '业精于勤，荒于嬉；行成于思，毁于随。', author: '韩愈' },
  { text: '苟日新，日日新，又日新。', author: '《礼记·大学》' },
  { text: '每天醒来都比前一天更聪明一点点。', author: '查理·芒格' },
  { text: '凡事预则立，不预则废。', author: '《礼记·中庸》' },
  { text: '未经审视的人生不值得过。', author: '苏格拉底' },
  { text: '卓越不是一种行为，而是一种习惯。', author: '亚里士多德' },
  { text: '效率是把事情做对，效能是做对的事情。', author: '彼得·德鲁克' },
  { text: '种一棵树最好的时间是十年前，其次是现在。', author: '丹比萨·莫约' },
  { text: '持续做正确的事，时间就是你最好的朋友。', author: '沃伦·巴菲特' },
  { text: '日拱一卒，功不唐捐。', author: '胡适' },
  { text: '读书破万卷，下笔如有神。', author: '杜甫' },
  { text: '纸上得来终觉浅，绝知此事要躬行。', author: '陆游' },
  { text: '世上本没有路，走的人多了，也便成了路。', author: '鲁迅' },
  { text: '非淡泊无以明志，非宁静无以致远。', author: '诸葛亮' },
  { text: '合抱之木，生于毫末；九层之台，起于累土。', author: '老子' },
  { text: '人无远虑，必有近忧。', author: '孔子' },
  { text: '既然选择了远方，便只顾风雨兼程。', author: '汪国真' },
  { text: '把精力集中在少数真正重要的事情上。', author: '史蒂夫·乔布斯' },
  { text: '一个人能走多远，取决于他每天如何对待小事。', author: '稻盛和夫' },
  { text: '你无法管理你无法衡量的东西。', author: '彼得·德鲁克' },
  { text: '今天的准备，决定明天的从容。', author: '本杰明·富兰克林' },
  { text: '凡是过去，皆为序章。', author: '莎士比亚' },
  { text: '人间有味是清欢。', author: '苏轼' },
  { text: '竹杖芒鞋轻胜马，谁怕？一蓑烟雨任平生。', author: '苏轼' },
  { text: '行到水穷处，坐看云起时。', author: '王维' },
  { text: '长风破浪会有时，直挂云帆济沧海。', author: '李白' },
  { text: '众里寻他千百度，蓦然回首，那人却在，灯火阑珊处。', author: '辛弃疾' },
  { text: '采菊东篱下，悠然见南山。', author: '陶渊明' },
  { text: '一定要爱着点什么，恰似草木对光阴的钟情。', author: '汪曾祺' },
  { text: '生如夏花之绚烂，死如秋叶之静美。', author: '泰戈尔' },
  { text: '世界以痛吻我，要我报之以歌。', author: '泰戈尔' },
  { text: '从明天起，做一个幸福的人。', author: '海子' },
  { text: '慢慢走，欣赏啊！', author: '朱光潜' },
  { text: '少年辛苦终身事，莫向光阴惰寸功。', author: '杜荀鹤' },
  { text: '会当凌绝顶，一览众山小。', author: '杜甫' },
  { text: '沉舟侧畔千帆过，病树前头万木春。', author: '刘禹锡' },
  { text: '山重水复疑无路，柳暗花明又一村。', author: '陆游' },
  { text: '试玉要烧三日满，辨材须待七年期。', author: '白居易' },
  { text: '千磨万击还坚劲，任尔东西南北风。', author: '郑板桥' },
  { text: '不以物喜，不以己悲。', author: '范仲淹' },
  { text: '以清净心看世界，以欢喜心过生活。', author: '林清玄' },
  { text: '人生如逆旅，我亦是行人。', author: '苏轼' }
];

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

  const dailyQuote = DAILY_MOTTOS[(mottoIndexForDay(day) + offset) % DAILY_MOTTOS.length];

  if (mini) {
    return (
      <div className="row brand" title={custom || `${dailyQuote.text} —— ${dailyQuote.author}`}>
        <Activity />
      </div>
    );
  }

  const activeText = custom.trim() || dailyQuote.text;
  const activeAuthor = custom.trim() ? '' : dailyQuote.author;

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
      {activeAuthor && <small className="motto-author">—— {activeAuthor}</small>}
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
  const [todoTarget, setTodoTarget] = useState<{ date?: string; index?: number; token: number; workdesk?: WorkdeskTodoTarget }>();
  const [reviewTarget, setReviewTarget] = useState<{
    period?: string;
    query?: string;
    token: number;
  }>();
  const [growthTarget, setGrowthTarget] = useState<{
    section?: string;
    period?: string;
    query?: string;
    token: number;
  }>();
  const [goalsTarget, setGoalsTarget] = useState<{ goalId?: string; token: number }>();
  const { chat, openChat, renderChat } = useReviewChat();
  const [memoOpen, setMemoOpen] = useState(false);
  const [memoRequest, setMemoRequest] = useState(0);
  const [taskReminders, setTaskReminders] = useState<WorkdeskReminderNotice[]>([]);
  const pendingBrowserUrl = useRef<string>();
  useEffect(() => {
    if (page === BROWSER_PAGE_INDEX && pendingBrowserUrl.current) {
      window.dispatchEvent(new CustomEvent('browser:open', {detail: pendingBrowserUrl.current}));
      pendingBrowserUrl.current = undefined;
    }
  }, [page]);
  function showSearch() {
    openChat(undefined);
    setMemoOpen(false);
    setSearchOpen(true);
  }
  function globalChat() {
    setSearchOpen(false);
    setMemoOpen(false);
    const key = today();
    openChat({scene:'global', key, title:key + ' · 今日概览'});
  }
  function showMemo() {
    openChat(undefined);
    setSearchOpen(false);
    setMemoRequest(value => value + 1);
    setMemoOpen(true);
  }
  const [searchOpen, setSearchOpen] = useState(false);
  const background = useModalBackground(memoOpen || !!chat || searchOpen);
  const todoTokenRef = useRef(0);
  const reviewTokenRef = useRef(0);
  const growthTokenRef = useRef(0);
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
    ensurePipelineProgressSubscription(refresh, api.pipeline.onProgress);
  }, [refresh]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const shortcut = overlayShortcut(e);
      if (!shortcut) return;
      e.preventDefault();
      if (shortcut === 'j') globalChat();
      else showSearch();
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
      setMemoOpen(false);
      setTaskReminders([]);
      setTodoTarget(undefined);
    }
    lastWorkspace.current = workspace;
  }, [workspace]);
  const ready = !!settings && !!vault;
  const openBrowserRef = useRef(openBrowser);
  openBrowserRef.current = openBrowser;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!ready) return;
    const handle = (event: DeepLinkUiEvent) => {
      if (event.kind === 'open-url') {
        setSearchOpen(false);
        setMemoOpen(false);
        openBrowserRef.current(event.url);
        if (event.message) notify(event.message);
        return;
      }
      if (event.refresh) refreshRef.current();
      notify(event.message);
    };
    const off = api.system.onDeepLinkEvent(handle);
    void ipc(api.system.consumePendingDeepLinks())
      .then((events) => events.forEach(handle))
      .catch(() => {});
    return off;
  }, [ready]);
  useEffect(() => {
    // Subscribe while Desktop is bootstrapping as well; catch-up notifications
    // may arrive before the asynchronous workspace/settings reads finish.
    const offReminders = api.workdesk?.onReminder?.(notices => {
      setTaskReminders(previous => [...new Map([...previous, ...notices].map(item => [
        ('eventId' in item ? 'event:' + item.eventId : 'task:' + item.planId) + ':' + item.triggerAt, item
      ])).values()].slice(-30));
      refresh();
    });
    const offOpen = api.workdesk?.onOpenTask?.(planId => openWorkdeskTodo({ view: 'tasks', planId }));
    const offEvent = api.workdesk?.onOpenEvent?.(eventId => openWorkdeskTodo({ view: 'tasks', kind: 'event', eventId }));
    return () => { offReminders?.(); offOpen?.(); offEvent?.(); };
  }, [page, workspace, refresh]);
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
      setReviewTarget(undefined);
      setGrowthTarget(undefined);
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
  function openWorkdeskTodo(target: WorkdeskTodoTarget) {
    if (page !== TODO_PAGE_INDEX && !canLeave()) return false;
    setTodoTarget({ token: ++todoTokenRef.current, workdesk: target });
    if (page !== TODO_PAGE_INDEX) {
      setPage(TODO_PAGE_INDEX);
      document.querySelector('main')?.scrollTo(0, 0);
    }
    return true;
  }
  function openReport(period?: string, query?: string) {
    if (page !== REVIEW_PAGE_INDEX && !canLeave()) return;
    setReviewTarget({ period, query, token: ++reviewTokenRef.current });
    if (page !== REVIEW_PAGE_INDEX) {
      setPage(REVIEW_PAGE_INDEX);
      document.querySelector('main')?.scrollTo(0, 0);
    }
  }
  function openDaily(date?: string, query?: string) {
    openReport(date && validDate(date) ? date : day, query);
  }
  function openMonthly(month?: string, query?: string, section?: string) {
    const targetMonth = month && validDate(month + '-01') ? month : day.slice(0, 7);
    if (!section) return openReport(targetMonth, query);
    if (page !== GROWTH_PAGE_INDEX && !canLeave()) return;
    growthTokenRef.current += 1;
    setGrowthTarget({ period: targetMonth, query, section, token: growthTokenRef.current });
    if (page !== GROWTH_PAGE_INDEX) {
      setPage(GROWTH_PAGE_INDEX);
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
      setReviewTarget(undefined);
      setGrowthTarget(undefined);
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
        openWorkdeskTodo,
        openDaily,
        openWeekly: openReport,
        openMonthly,
        openGoals,
        openMemo: showMemo,
        openBrowser,
        openChat: target => { setSearchOpen(false); setMemoOpen(false); openChat(target); },
        choose,
        day
      }}
    >
      <div className={'shell ' + (hidden ? 'rail-hidden' : rail)}>
        <aside {...background} aria-hidden={hidden}>
          <DailyMottoCard day={day} mini={mini} />
          <button
            className="capture"
            title="随手记"
            onClick={showMemo}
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
                    return activeProfile.name + (activeProfile.provider === 'cli' && activeProfile.cli.model?.trim() ? ` · ${activeProfile.cli.model.trim()}` : '');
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
                  return ai.cli.tool + ' CLI' + (ai.cli.model?.trim() ? ` · ${ai.cli.model.trim()}` : '');
                })()}
              </small>
              <small>{next ? '下次任务 · ' + formatCountdown(next - time) : '暂无计划任务'}</small>
            </section>
          )}
        </aside>
        <button {...background} className="rail-handle" aria-expanded={!hidden}
          aria-label={hidden ? '展开侧边栏' : '收起侧边栏'}
          title={hidden ? '展开侧边栏' : '收起侧边栏'}
          onClick={() => setRail(hidden ? 'full' : 'hidden')}>
          {hidden ? <ChevronRight /> : <ChevronLeft />}
        </button>
        <main {...background}>
          <div className="workspace-chrome">
          <header className="row app-top-header">
            <button title={rail === 'full' ? '切换为图标导航' : '展开完整导航'} aria-expanded={rail === 'full'} onClick={() => setRail(rail === 'full' ? 'mini' : 'full')}>
              <PanelLeft />
            </button>
            <b className="header-page-title">{names[page]}</b>
            <div id="dp-header-slot" className="header-slot" />
            <span className="grow" />
            <Action
              className="header-search-btn"
              title={`搜索所有记录（${mod}+K）`}
              run={showSearch}
            >
              <Search />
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
              <Action className="header-vault-btn" title={vault.feishuReady ? "飞书基底已就绪" : "配置飞书基底"} run={storageSettings}><FolderOpen /></Action>
            ) : <Action
              className="header-vault-btn"
              title={vault.exists ? '打开知识库' : '选择知识库文件夹'}
              run={() =>
                vault.exists && vault.vaultPath
                  ? ipc(api.system.openPath(vault.vaultPath))
                  : choose()
              }
            >
              <FolderOpen />
            </Action>}
            <button
              className="header-ai-btn" aria-label="问 AI"
              title={'AI 复盘对话（' + mod + '+J）'}
              onClick={globalChat}
            >
              <Sparkles />
              <span>问 AI</span>
            </button>
          </header>
          </div>
          <div className="content">
            <WorkdeskReminderBanner notices={taskReminders} open={target => {
              if (openWorkdeskTodo(target)) setTaskReminders([]);
            }} dismiss={() => setTaskReminders([])} />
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
              {page === TODO_PAGE_INDEX ? (
                <TodoPage
                  key={workspace}
                  initialDate={todoTarget?.date}
                  focusIndex={todoTarget?.index}
                  focusToken={todoTarget?.token}
                  target={todoTarget?.workdesk}
                  remoteTasks={storageMode === 'feishu' ? <><h1>未来计划</h1><TableToolbar archive={false} /><FeishuPlansBoard /></> : undefined}
                />
              ) : page === REVIEW_PAGE_INDEX ? (
                <ReviewPage
                  key={vault.vaultPath}
                  focusPeriod={reviewTarget?.period}
                  focusQuery={reviewTarget?.query}
                  focusToken={reviewTarget?.token}
                />
              ) : page === GROWTH_PAGE_INDEX ? (
                <GrowthPage
                  key={vault.vaultPath}
                  focusPeriod={growthTarget?.period}
                  focusSection={growthTarget?.section}
                  focusQuery={growthTarget?.query}
                  focusToken={growthTarget?.token}
                />
              ) : page === GOALS_PAGE_INDEX ? (
                <GoalsPage
                  key={vault.vaultPath}
                  focusGoalId={goalsTarget?.goalId}
                  focusToken={goalsTarget?.token}
                />
              ) : page === BROWSER_PAGE_INDEX ? (
                <BrowserPage searchOpen={searchOpen || !!chat || memoOpen} />
              ) : (
                <Page key={vault.vaultPath} searchOpen={searchOpen} />
              )}
            </Boundary>
          </div>
        </main>
        {workspace === lastWorkspace.current && renderChat(workspace)}
        {searchOpen && <GlobalSearchModal onClose={() => setSearchOpen(false)} />}
        {memoOpen && <MemoDrawer openRequest={memoRequest} close={() => setMemoOpen(false)} />}
      </div>
    </Workspace.Provider>
  );
}
export default function App() {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const sync = () => setHash(location.hash);
    window.addEventListener('hashchange', sync);
    const stopIndicators = initSlidingIndicators();
    return () => {
      window.removeEventListener('hashchange', sync);
      stopIndicators();
    };
  }, []);
  return (
    <Boundary>
      <Toast />
      {hash.startsWith('#/quick-note') ? <QuickNoteModal /> : <Desktop />}
    </Boundary>
  );
}
