import {
  BookOpen,
  Bot,
  CalendarDays,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  MessagesSquare,
  Monitor,
  Moon,
  Search,
  Settings as SettingsIcon,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { MotionConfig, motion } from 'motion/react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, useApi } from './api.ts';
import { CommandPalette } from './components/CommandPalette.tsx';
import { setClinicTimeZone } from './format.ts';
import { AiCenterPage } from './pages/AiCenter.tsx';
import { AppointmentsPage } from './pages/Appointments.tsx';
import { AuthPage } from './pages/Auth.tsx';
import { ConversationsPage } from './pages/Conversations.tsx';
import { KnowledgePage } from './pages/Knowledge.tsx';
import { LeadsPage } from './pages/Leads.tsx';
import { OutboxPage } from './pages/Outbox.tsx';
import { OverviewPage } from './pages/Overview.tsx';
import { SettingsPage } from './pages/Settings.tsx';
import { navigate, useRoute } from './router.ts';
import { useTheme, type Theme } from './theme.ts';
import type { Me, Role } from './types.ts';
import { Loading, cx, useDialog } from './ui.tsx';

export interface PageProps {
  me: Me;
  can: (minimum: Role) => boolean;
}

const RANK: Record<Role, number> = { VIEWER: 0, STAFF: 1, ADMIN: 2, OWNER: 3 };

const NAV: { path: string; label: string; short?: string; icon: ReactNode }[] = [
  { path: 'overview', label: 'Overview', icon: <LayoutDashboard size={18} /> },
  { path: 'leads', label: 'Leads', icon: <Users size={18} /> },
  { path: 'conversations', label: 'Conversations', short: 'Chats', icon: <MessagesSquare size={18} /> },
  { path: 'appointments', label: 'Appointments', short: 'Visits', icon: <CalendarDays size={18} /> },
  { path: 'knowledge', label: 'Knowledge & AI', icon: <BookOpen size={18} /> },
  { path: 'ai', label: 'AI Center', icon: <Bot size={18} /> },
  { path: 'outbox', label: 'Emails', icon: <Mail size={18} /> },
  { path: 'settings', label: 'Settings', icon: <SettingsIcon size={18} /> },
];

/** The four pages a phone keeps under the thumb; the rest are in the menu. */
const TABS = NAV.slice(0, 4);

const THEMES: { value: Theme; label: string; icon: ReactNode }[] = [
  { value: 'light', label: 'Light', icon: <Sun size={15} /> },
  { value: 'dark', label: 'Dark', icon: <Moon size={15} /> },
  { value: 'system', label: 'Same as this computer', icon: <Monitor size={15} /> },
];

export function App() {
  const me = useApi<Me | { user: null; org: null }>('/auth/me');
  const [signedOut, setSignedOut] = useState(false);

  useEffect(() => {
    const on = () => setSignedOut(true);
    window.addEventListener('leadflow:signed-out', on);
    return () => window.removeEventListener('leadflow:signed-out', on);
  }, []);

  if (me.loading && !me.data) return <Loading label="Opening LeadFlow…" />;
  if (signedOut || !me.data?.user) {
    return (
      <AuthPage
        onSignedIn={() => {
          setSignedOut(false);
          me.reload();
        }}
      />
    );
  }
  setClinicTimeZone(me.data.org.timezone);
  const session = me.data as Me;
  return (
    <Shell
      me={session}
      onSignOut={async () => {
        await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
        setSignedOut(true);
        navigate('/');
      }}
      onOrgChanged={me.reload}
    />
  );
}

function Shell({ me, onSignOut, onOrgChanged }: { me: Me; onSignOut: () => void; onOrgChanged: () => void }) {
  const route = useRoute();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [theme, setTheme] = useTheme();
  const closeSearch = useCallback(() => setSearching(false), []);
  const section = route.path[0] ?? 'overview';
  const can = (minimum: Role) => RANK[me.user.role] >= RANK[minimum];
  const props: PageProps = { me, can };

  useEffect(() => setMenuOpen(false), [section]);
  useEffect(() => {
    document.title = `${NAV.find((n) => n.path === section)?.label ?? 'Overview'} · LeadFlow`;
    window.scrollTo(0, 0);
  }, [section]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName);
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const page = (() => {
    switch (section) {
      case 'leads':
        return <LeadsPage {...props} leadId={route.path[1]} view={route.query.get('view') === 'board' ? 'board' : 'list'} />;
      case 'conversations':
        return <ConversationsPage {...props} conversationId={route.path[1]} />;
      case 'appointments':
        return <AppointmentsPage {...props} startNew={route.query.get('new') === '1'} />;
      case 'knowledge':
        return (
          <KnowledgePage {...props} draftQuestion={route.query.get('new') ?? undefined} openId={route.query.get('edit') ?? undefined} openImport={route.query.get('import') === '1'} />
        );
      case 'ai':
        return <AiCenterPage {...props} tab={route.path[1]} />;
      case 'outbox':
        return <OutboxPage />;
      case 'settings':
        return <SettingsPage {...props} tab={route.path[1]} onOrgChanged={onOrgChanged} />;
      default:
        return <OverviewPage {...props} />;
    }
  })();

  const nav = (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {NAV.map((item) => (
        <a
          key={item.path}
          href={`#/${item.path}`}
          aria-current={section === item.path ? 'page' : undefined}
          className={cx(
            'relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-lamp',
            section === item.path ? 'bg-ink-2 text-paper' : 'text-paper-dim hover:text-paper'
          )}
        >
          {section === item.path && <motion.span layoutId="nav-mark" className="absolute -left-3 h-5 w-1 rounded-r-full bg-lamp" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
          <span className={cx(section === item.path && 'text-lamp')}>{item.icon}</span>
          {item.label}
        </a>
      ))}
    </nav>
  );

  const brand = (
    <div className="flex min-w-0 items-center gap-2.5">
      <svg viewBox="0 0 32 32" className="h-8 w-8 flex-none" aria-hidden="true">
        <rect width="32" height="32" rx="7" className="fill-ink-2" />
        <path d="M8 22c2-7 5-10 8-10s3 3 0 4-3 3 0 3 5-2 8-7" fill="none" strokeWidth="2.3" strokeLinecap="round" className="stroke-lamp" />
      </svg>
      <div className="min-w-0">
        <p className="font-serif text-base font-semibold leading-tight text-paper">LeadFlow</p>
        <p className="truncate text-xs text-paper-dim" title={me.org.name}>
          {me.org.name}
        </p>
      </div>
    </div>
  );

  const footer = (
    <div className="border-t border-ink-line pt-3">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-xs text-paper-dim">Appearance</span>
        <div role="group" aria-label="Appearance" className="flex rounded-lg bg-ink-2 p-0.5">
          {THEMES.map((t) => (
            <button
              key={t.value}
              type="button"
              aria-pressed={theme === t.value}
              aria-label={t.label}
              title={t.label}
              onClick={() => setTheme(t.value)}
              className={cx('grid min-w-8 place-items-center rounded-md p-1.5 focus-visible:outline-2 focus-visible:outline-lamp', theme === t.value ? 'bg-ink-line text-lamp' : 'text-paper-dim hover:text-paper')}
            >
              {t.icon}
            </button>
          ))}
        </div>
      </div>
      <p className="truncate text-sm font-medium text-paper">{me.user.name}</p>
      <p className="truncate text-xs text-paper-dim">
        {me.user.email}, {me.user.role.toLowerCase()}
      </p>
      <button type="button" onClick={onSignOut} className="mt-2 flex items-center gap-2 text-sm text-paper-dim hover:text-paper">
        <LogOut size={16} /> Sign out
      </button>
    </div>
  );

  const searchButton = (
    <button
      type="button"
      onClick={() => setSearching(true)}
      className="flex w-full items-center gap-2.5 rounded-lg border border-ink-line px-3 py-2 text-left text-sm text-paper-dim transition-colors hover:border-paper-dim hover:text-paper focus-visible:outline-2 focus-visible:outline-lamp"
    >
      <Search size={16} /> Search
      <kbd className="ml-auto rounded border border-ink-line px-1.5 font-sans text-xs">{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
    </button>
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen pb-20 lg:pb-0 lg:pl-60">
        <nav aria-label="Skip links">
          <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }} className="sr-only z-[70] rounded-lg bg-teal-700 text-sm font-medium text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:px-4 focus:py-2">
            Skip to the page
          </a>
        </nav>
        <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col justify-between overflow-y-auto bg-ink px-3 py-5 lg:flex">
          <div className="flex flex-col gap-5">
            <div className="px-1">{brand}</div>
            {searchButton}
            {nav}
          </div>
          <div className="mt-6 px-1">{footer}</div>
        </aside>

        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 bg-ink px-4 py-2.5 lg:hidden">
          {brand}
          <div className="flex flex-none items-center gap-1">
            <button type="button" onClick={() => setSearching(true)} className="rounded-md p-2.5 text-paper-dim hover:text-paper" aria-label="Search">
              <Search size={20} />
            </button>
            <button type="button" onClick={() => setMenuOpen(true)} className="rounded-md p-2.5 text-paper-dim hover:text-paper" aria-label="Open menu">
              <Menu size={20} />
            </button>
          </div>
        </header>
        {menuOpen && (
          <PhoneMenu onClose={() => setMenuOpen(false)} footer={footer}>
            {brand}
            {nav}
          </PhoneMenu>
        )}

        <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-6 outline-none sm:px-6 lg:py-8">
          {me.org.isDemo && section === 'overview' && (
            <p className="mb-5 text-sm text-slate-600">
              <b className="font-semibold text-slate-900">This is a sample clinic.</b> Talk to its assistant under{' '}
              <a className="font-medium text-teal-700 underline underline-offset-2" href="#/settings/widget">
                Website chat
              </a>
              , then watch the lead and the visit arrive here.
            </p>
          )}
          <motion.div key={section} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, ease: 'easeOut' }}>
            {page}
          </motion.div>
        </main>

        <nav aria-label="Main pages" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] lg:hidden">
          {TABS.map((item) => (
            <a
              key={item.path}
              href={`#/${item.path}`}
              aria-current={section === item.path ? 'page' : undefined}
              className={cx('relative flex flex-col items-center gap-1 py-2.5 text-xs font-medium', section === item.path ? 'text-teal-800' : 'text-slate-500')}
            >
              {section === item.path && <motion.span layoutId="tab-mark" className="absolute top-0 h-0.5 w-10 rounded-full bg-teal-700" />}
              {item.icon}
              {item.short ?? item.label}
            </a>
          ))}
        </nav>
        {searching && <CommandPalette pages={NAV} canBook={can('STAFF')} onClose={closeSearch} />}
      </div>
    </MotionConfig>
  );
}

function PhoneMenu({ children, footer, onClose }: { children: ReactNode; footer: ReactNode; onClose: () => void }) {
  const ref = useDialog(onClose, true);
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} className="fixed inset-0 z-40 bg-black/45 lg:hidden" onClick={onClose}>
      <motion.div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        initial={{ x: -40 }}
        animate={{ x: 0 }}
        transition={{ type: 'spring', stiffness: 460, damping: 40 }}
        className="relative flex h-full w-72 flex-col justify-between overflow-y-auto bg-ink px-3 py-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col gap-5">
          <button type="button" onClick={onClose} className="absolute right-2 top-3.5 grid min-w-10 place-items-center rounded-md text-paper-dim" aria-label="Close menu">
            <X size={20} />
          </button>
          {children}
        </div>
        <div className="mt-6 px-1">{footer}</div>
      </motion.div>
    </motion.div>
  );
}
