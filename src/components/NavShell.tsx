import {
  BarChart3,
  CalendarDays,
  CheckSquare,
  FolderKanban,
  LogOut,
  Plus,
  Settings,
} from 'lucide-react';

export type ActiveTab = 'tasks' | 'calendar' | 'analytics' | 'categories' | 'settings';

interface NavShellProps {
  activeTab: ActiveTab;
  onChangeTab: (tab: ActiveTab) => void;
  onQuickAddTask: () => void;
  onLogout: () => void;
  userEmail: string;
}

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; shortLabel: string; icon: typeof CheckSquare }> = [
  { id: 'tasks', label: 'Daily Tasks', shortLabel: 'Tasks', icon: CheckSquare },
  { id: 'calendar', label: 'Calendar', shortLabel: 'Calendar', icon: CalendarDays },
  { id: 'analytics', label: 'Performance', shortLabel: 'Reports', icon: BarChart3 },
  { id: 'categories', label: 'Categories & Projects', shortLabel: 'Organize', icon: FolderKanban },
  { id: 'settings', label: 'Security & App', shortLabel: 'Settings', icon: Settings },
];

export function NavShell({
  activeTab,
  onChangeTab,
  onQuickAddTask,
  onLogout,
  userEmail,
}: NavShellProps) {
  return (
    <>
      <header className="mobile-topbar">
        <div className="mobile-brand">
          <div className="brand-mark" style={{ inlineSize: 34, blockSize: 34, borderRadius: 10 }} aria-hidden="true">
            <CheckSquare size={18} strokeWidth={2.5} />
          </div>
          <span>MyTasks</span>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onQuickAddTask}>
          <Plus size={16} aria-hidden="true" />
          <span>New Task</span>
        </button>
      </header>

      <aside className="desktop-sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark" aria-hidden="true">
            <CheckSquare size={22} strokeWidth={2.5} />
          </div>
          <div>
            <p className="sidebar-brand-title">MyTasks</p>
            <p className="sidebar-brand-sub">Private Workspace</p>
          </div>
        </div>

        <button type="button" className="btn btn-primary" onClick={onQuickAddTask}>
          <Plus size={18} aria-hidden="true" />
          <span>New Task</span>
        </button>

        <nav aria-label="Primary">
          <ul className="sidebar-nav-list">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isCurrent = activeTab === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="sidebar-nav-btn"
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={() => onChangeTab(item.id)}
                  >
                    <Icon size={18} aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-user-email" title={userEmail}>
            {userEmail}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onLogout}>
            <LogOut size={16} aria-hidden="true" />
            <span>Lock &amp; Sign Out</span>
          </button>
        </div>
      </aside>

      <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
        <ul className="mobile-nav-list">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isCurrent = activeTab === item.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="mobile-nav-btn"
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => onChangeTab(item.id)}
                >
                  <Icon size={20} aria-hidden="true" />
                  <span>{item.shortLabel}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
