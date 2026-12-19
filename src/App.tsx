import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api, setUnauthorizedHandler } from './api';
import { clearAllOfflineData } from './offline/db';
import {
  initSyncListeners,
  onSyncCompleted,
  pullServerSnapshot,
  refreshSyncMetadata,
  syncNow,
  useSyncStatus,
} from './offline/sync';
import { attachLightDismissFallback, closeDialogAnimated } from './utils/dialog';
import { initAccessibleValidation } from './utils/validation';
import type {
  AuthStatus,
  Category,
  DayTasksResponse,
  Project,
  Quote,
  Task,
  ThemePreference,
  ToastItem,
  UserAccount,
} from './types';
import { currentYearMonthString, todayPlainDateString } from './utils/dates';
import { AuthScreen } from './components/AuthScreen';
import { NavShell, type ActiveTab } from './components/NavShell';
import { TaskView } from './components/TaskView';
import { CalendarView } from './components/CalendarView';
import { AnalyticsView } from './components/AnalyticsView';
import { CategoriesView } from './components/CategoriesView';
import { SettingsView } from './components/SettingsView';
import { AdminView } from './components/AdminView';
import { TaskModal } from './components/TaskModal';
import { RescheduleModal } from './components/RescheduleModal';
import { ImageLightbox } from './components/ImageLightbox';
import { ToastRegion } from './components/ToastRegion';

const TAB_TITLES: Record<ActiveTab, string> = {
  tasks: 'Daily Tasks | MyTasks',
  calendar: 'Calendar | MyTasks',
  analytics: 'Performance Reports | MyTasks',
  categories: 'Categories & Projects | MyTasks',
  settings: 'Profile & Settings | MyTasks',
  admin: 'Super Admin | MyTasks',
};

const VALID_TABS = new Set<ActiveTab>(['tasks', 'calendar', 'analytics', 'categories', 'settings', 'admin']);

function readInitialThemePreference(): ThemePreference {
  try {
    const val = localStorage.getItem('color-scheme');
    if (val === 'light' || val === 'dark') return val;
  } catch {
    // Ignore storage restriction
  }
  return 'system';
}

export function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('tasks');

  const [selectedDate, setSelectedDate] = useState<string>(() => todayPlainDateString());
  const [activeMonth, setActiveMonth] = useState<string>(() => currentYearMonthString());

  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [dayData, setDayData] = useState<DayTasksResponse | null>(null);
  const [loadingDay, setLoadingDay] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // Daily Motivational Quote (random per app opening, dismissible per opening)
  const [sessionQuote, setSessionQuote] = useState<Quote | null>(null);
  const [quoteDismissed, setQuoteDismissed] = useState(false);
  const [aiConfigured, setAiConfigured] = useState(false);
  const quoteInitializedRef = useRef(false);

  // Modals
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [taskModalDefaultDate, setTaskModalDefaultDate] = useState<string>(() => todayPlainDateString());
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [reschedulingTask, setReschedulingTask] = useState<Task | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);
  const [confirmOfflineLogoutOpen, setConfirmOfflineLogoutOpen] = useState(false);
  const logoutConfirmDialogRef = useRef<HTMLDialogElement>(null);
  const logoutConfirmTitleId = useId();

  // Notifications & Sync
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const syncStatus = useSyncStatus();
  const prevOnlineRef = useRef<boolean>(syncStatus.online);
  const shortcutHandledRef = useRef(false);

  // Theme state
  const [themePref, setThemePref] = useState<ThemePreference>(() => readInitialThemePreference());
  const [systemScheme, setSystemScheme] = useState<'light' | 'dark'>(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = (e: MediaQueryListEvent) => {
      setSystemScheme(e.matches ? 'dark' : 'light');
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme') {
        const next: ThemePreference = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'system';
        setThemePref(next);
        const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
        if (meta) meta.content = next === 'system' ? 'light dark' : next;
      }
    };
    mq.addEventListener('change', onSystemChange);
    window.addEventListener('storage', onStorage);
    return () => {
      mq.removeEventListener('change', onSystemChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => initSyncListeners(), []);

  const handleChangeTheme = useCallback((pref: ThemePreference) => {
    setThemePref(pref);
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) {
      meta.content = pref === 'system' ? 'light dark' : pref;
    }
    try {
      if (pref === 'system') localStorage.removeItem('color-scheme');
      else localStorage.setItem('color-scheme', pref);
    } catch {
      // Ignore storage restriction
    }
  }, []);

  const notify = useCallback(
    (message: string, action?: { label: string; run: () => void }, tone: ToastItem['tone'] = 'info') => {
      if (document.querySelector('dialog[open]')) {
        return;
      }
      const id = crypto.randomUUID();
      setToasts([
        {
          id,
          message,
          tone,
          actionLabel: action?.label,
          onAction: action?.run,
        },
      ]);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const lockWorkspace = useCallback(() => {
    void clearAllOfflineData().then(() => refreshSyncMetadata());
    setAuth((prev) => ({
      initialized: prev?.initialized ?? true,
      hasSuperAdmin: prev?.hasSuperAdmin ?? true,
      userCount: prev?.userCount ?? 1,
      authenticated: false,
      user: null,
    }));
    setCategories([]);
    setProjects([]);
    setDayData(null);
    setSessionQuote(null);
    setQuoteDismissed(false);
    setAiConfigured(false);
    quoteInitializedRef.current = false;
    setToasts([]);
    setTaskModalOpen(false);
    setReschedulingTask(null);
    setLightboxImage(null);
    setConfirmOfflineLogoutOpen(false);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(lockWorkspace);
  }, [lockWorkspace]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    return initAccessibleValidation(document);
  }, [auth?.authenticated]);

  useEffect(() => {
    api
      .getAuthStatus()
      .then((status) => {
        setAuth(status);
      })
      .catch(() => {
        setAuth({
          initialized: true,
          hasSuperAdmin: true,
          userCount: 1,
          authenticated: false,
          user: null,
        });
      });
  }, []);

  useEffect(() => {
    if (!auth?.authenticated) return;
    void syncNow({ pullSnapshot: true, notify: false }).then(() => {
      setRefreshTrigger((prev) => prev + 1);
    });
  }, [auth?.authenticated]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    return onSyncCompleted(({ synced, fromBackground }) => {
      setRefreshTrigger((prev) => prev + 1);
      if (synced > 0) {
        notify(
          fromBackground
            ? `Background sync finished (${synced} change${synced === 1 ? '' : 's'}).`
            : `Synced ${synced} offline change${synced === 1 ? '' : 's'} with server.`,
        );
      }
    });
  }, [auth?.authenticated, notify]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = syncStatus.online;
    if (wasOnline && !syncStatus.online) {
      notify('You are offline. Changes will be saved locally and synced automatically.');
    }
  }, [auth?.authenticated, syncStatus.online, notify]);

  useEffect(() => {
    if (!auth?.authenticated || shortcutHandledRef.current) return;
    shortcutHandledRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab') as ActiveTab | null;
    const actionParam = params.get('action');

    if (tabParam && VALID_TABS.has(tabParam)) {
      setActiveTab(tabParam);
    }
    if (actionParam === 'new-task') {
      const today = todayPlainDateString();
      setActiveTab('tasks');
      setSelectedDate(today);
      setEditingTask(null);
      setTaskModalDefaultDate(today);
      setTaskModalOpen(true);
    }
    if (tabParam || actionParam) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [auth?.authenticated]);

  useEffect(() => {
    if (!auth) {
      document.title = 'MyTasks';
    } else if (!auth.authenticated) {
      document.title = auth.initialized ? 'Sign In | MyTasks' : 'Setup | MyTasks';
    } else {
      document.title = TAB_TITLES[activeTab];
    }
  }, [auth, activeTab]);

  useEffect(() => {
    const dialog = logoutConfirmDialogRef.current;
    if (!dialog) return;
    if (confirmOfflineLogoutOpen && !dialog.open) {
      dialog.showModal();
    } else if (!confirmOfflineLogoutOpen && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [confirmOfflineLogoutOpen]);

  useEffect(() => {
    const dialog = logoutConfirmDialogRef.current;
    if (!dialog) return;
    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogAnimated(dialog).then(() => setConfirmOfflineLogoutOpen(false));
    };
    const cleanup = attachLightDismissFallback(dialog, () => {
      void closeDialogAnimated(dialog).then(() => setConfirmOfflineLogoutOpen(false));
    });
    const handleClose = () => {
      dialog.returnValue = '';
      if (confirmOfflineLogoutOpen) setConfirmOfflineLogoutOpen(false);
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      cleanup();
    };
  }, [confirmOfflineLogoutOpen]);

  const loadOrganization = useCallback(async () => {
    const [catRes, projRes] = await Promise.all([api.getCategories(), api.getProjects()]);
    setCategories(catRes.categories);
    setProjects(projRes.projects);
  }, []);

  const loadDayTasks = useCallback(async (date: string) => {
    setLoadingDay(true);
    try {
      const res = await api.getTasksForDate(date);
      setDayData(res);
    } finally {
      setLoadingDay(false);
    }
  }, []);

  const triggerGlobalRefresh = useCallback(() => {
    setRefreshTrigger((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (!auth?.authenticated) return;
    void loadOrganization();
  }, [auth?.authenticated, refreshTrigger, loadOrganization]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    void loadDayTasks(selectedDate);
  }, [auth?.authenticated, selectedDate, refreshTrigger, loadDayTasks]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    let cancelled = false;

    const loadOpeningQuote = async () => {
      if (!quoteInitializedRef.current) {
        quoteInitializedRef.current = true;
        let lastId: string | null = null;
        try {
          lastId = localStorage.getItem('mytasks_last_quote_id');
        } catch {
          // Ignore storage restrictions
        }
        try {
          const res = await api.getRandomQuote(lastId);
          if (cancelled) return;
          setAiConfigured(res.aiConfigured);
          if (res.quote) {
            setSessionQuote(res.quote);
            try {
              localStorage.setItem('mytasks_last_quote_id', res.quote.id);
            } catch {
              // Ignore storage restrictions
            }
          }
        } catch {
          // Non-blocking: quote is optional enhancement
        }
        return;
      }

      try {
        const res = await api.getQuotes();
        if (cancelled) return;
        setAiConfigured(res.aiConfigured);
        setSessionQuote((prev) => {
          if (!prev) {
            const first = res.quotes[Math.floor(Math.random() * res.quotes.length)] ?? null;
            return first;
          }
          const updated = res.quotes.find((q) => q.id === prev.id);
          return updated ?? (res.quotes[0] ?? null);
        });
      } catch {
        // Ignore transient errors
      }
    };

    void loadOpeningQuote();
    return () => {
      cancelled = true;
    };
  }, [auth?.authenticated, refreshTrigger]);

  const handleExplainQuote = useCallback(async (quoteId: string) => {
    const res = await api.explainQuote(quoteId);
    setSessionQuote((prev) => (prev && prev.id === quoteId ? res.quote : prev));
  }, []);

  const handleAuthenticated = (user: UserAccount) => {
    const today = todayPlainDateString();
    setSelectedDate(today);
    setActiveMonth(today.slice(0, 7));
    setActiveTab('tasks');
    setAuth({
      initialized: true,
      hasSuperAdmin: true,
      userCount: 1,
      authenticated: true,
      user,
    });
    void pullServerSnapshot().then(() => triggerGlobalRefresh());
  };

  const performLogout = async () => {
    try {
      await api.logout();
    } finally {
      lockWorkspace();
    }
  };

  const requestLogout = () => {
    if (syncStatus.pendingCount > 0) {
      setConfirmOfflineLogoutOpen(true);
      return;
    }
    void performLogout();
  };

  const handleManualSync = async () => {
    const result = await api.syncNow();
    if (result.skippedOffline) {
      notify('Still offline. Changes remain queued locally.');
      return;
    }
    triggerGlobalRefresh();
    if (result.synced > 0) {
      notify(`Synced ${result.synced} offline change${result.synced === 1 ? '' : 's'}.`);
    } else if (result.remaining === 0) {
      notify('Up to date with server.');
    }
  };

  // Strict blank private loading / auth gate
  if (!auth) {
    return <main className="auth-viewport" aria-busy="true" />;
  }

  if (!auth.authenticated || !auth.user) {
    return (
      <AuthScreen
        hasSuperAdmin={auth.hasSuperAdmin}
        userCount={auth.userCount}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const openNewTaskModal = (date: string) => {
    setEditingTask(null);
    setTaskModalDefaultDate(date);
    setTaskModalOpen(true);
  };

  const openEditTaskModal = (task: Task) => {
    setEditingTask(task);
    setTaskModalDefaultDate(task.scheduledDate);
    setTaskModalOpen(true);
  };

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>

      <NavShell
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        onQuickAddTask={() => openNewTaskModal(selectedDate)}
        onLogout={requestLogout}
        user={auth.user}
        syncStatus={syncStatus}
        onSyncNow={() => void handleManualSync()}
        onOpenSyncSettings={() => setActiveTab('settings')}
      />

      <main id="main-content" className="app-main" tabIndex={-1}>
        <div className="app-container">
          {activeTab === 'tasks' ? (
            <TaskView
              selectedDate={selectedDate}
              onChangeDate={(date) => {
                setSelectedDate(date);
                setActiveMonth(date.slice(0, 7));
              }}
              dayData={dayData}
              loading={loadingDay}
              categories={categories}
              projects={projects}
              quote={sessionQuote}
              quoteDismissed={quoteDismissed}
              aiConfigured={aiConfigured}
              onDismissQuote={() => setQuoteDismissed(true)}
              onExplainQuote={handleExplainQuote}
              onRefresh={triggerGlobalRefresh}
              onNewTask={openNewTaskModal}
              onEditTask={openEditTaskModal}
              onRescheduleTask={(task) => setReschedulingTask(task)}
              onPreviewImage={(url, title) => setLightboxImage({ url, title })}
              onNotify={(msg, action) => notify(msg, action)}
            />
          ) : null}

          {activeTab === 'calendar' ? (
            <CalendarView
              activeMonth={activeMonth}
              onChangeMonth={setActiveMonth}
              selectedDate={selectedDate}
              onSelectDate={setSelectedDate}
              onNewTaskForDate={openNewTaskModal}
              onOpenInTasksTab={(date) => {
                setSelectedDate(date);
                setActiveTab('tasks');
              }}
              refreshTrigger={refreshTrigger}
            />
          ) : null}

          {activeTab === 'analytics' ? <AnalyticsView refreshTrigger={refreshTrigger} /> : null}

          {activeTab === 'categories' ? (
            <CategoriesView
              categories={categories}
              projects={projects}
              onRefresh={triggerGlobalRefresh}
              onNotify={(msg) => notify(msg)}
            />
          ) : null}

          {activeTab === 'settings' ? (
            <SettingsView
              user={auth.user}
              themePreference={themePref}
              systemScheme={systemScheme}
              syncStatus={syncStatus}
              onSyncNow={() => void handleManualSync()}
              onRefreshData={triggerGlobalRefresh}
              onChangeTheme={handleChangeTheme}
              onUserUpdated={(updatedUser) =>
                setAuth((prev) => (prev ? { ...prev, user: updatedUser } : prev))
              }
              onLogout={requestLogout}
              onLoggedOutAll={lockWorkspace}
              onNotify={(msg) => notify(msg)}
            />
          ) : null}

          {activeTab === 'admin' && auth.user.role === 'super_admin' ? (
            <AdminView
              currentUserId={auth.user.id}
              syncStatus={syncStatus}
              onRefreshWorkspace={triggerGlobalRefresh}
              onNotify={(msg) => notify(msg)}
            />
          ) : null}
        </div>
      </main>

      <TaskModal
        open={taskModalOpen}
        editingTask={editingTask}
        defaultDate={taskModalDefaultDate}
        categories={categories}
        projects={projects}
        onClose={() => {
          setTaskModalOpen(false);
          setEditingTask(null);
        }}
        onSaved={(savedTask, isEdit) => {
          setTaskModalOpen(false);
          setEditingTask(null);
          setSelectedDate(savedTask.scheduledDate);
          setActiveMonth(savedTask.scheduledDate.slice(0, 7));
          triggerGlobalRefresh();
          notify(isEdit ? `Updated "${savedTask.title}"` : `Added "${savedTask.title}"`);
        }}
        onCategoryCreated={(cat) => {
          setCategories((prev) => [...prev, cat]);
          notify(`Created category "${cat.name}"`);
        }}
        onProjectCreated={(proj) => {
          setProjects((prev) => [...prev, proj]);
          notify(`Created project "${proj.name}"`);
        }}
      />

      <RescheduleModal
        task={reschedulingTask}
        onClose={() => setReschedulingTask(null)}
        onRescheduled={(updated) => {
          setReschedulingTask(null);
          setSelectedDate(updated.scheduledDate);
          setActiveMonth(updated.scheduledDate.slice(0, 7));
          triggerGlobalRefresh();
          notify(`Rescheduled "${updated.title}" to ${updated.scheduledDate}`);
        }}
      />

      <ImageLightbox
        imageUrl={lightboxImage?.url ?? null}
        title={lightboxImage?.title ?? ''}
        onClose={() => setLightboxImage(null)}
      />

      <dialog ref={logoutConfirmDialogRef} aria-labelledby={logoutConfirmTitleId} closedby="any">
        <div className="dialog-header">
          <h1 id={logoutConfirmTitleId} className="dialog-title">
            Unsynced offline changes
          </h1>
        </div>
        <div className="dialog-body">
          <p style={{ margin: 0 }}>
            You have {syncStatus.pendingCount} pending offline change{syncStatus.pendingCount === 1 ? '' : 's'} not yet sent to the server. Signing out clears local offline storage on this device.
          </p>
        </div>
        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-secondary"
            autoFocus
            onClick={() =>
              void closeDialogAnimated(logoutConfirmDialogRef.current).then(() =>
                setConfirmOfflineLogoutOpen(false),
              )
            }
          >
            Stay Signed In
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() =>
              void closeDialogAnimated(logoutConfirmDialogRef.current).then(() => performLogout())
            }
          >
            Discard &amp; Sign Out
          </button>
        </div>
      </dialog>

      <ToastRegion toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
