import { useCallback, useEffect, useState } from 'react';
import { api, setUnauthorizedHandler } from './api';
import { initAccessibleValidation } from './utils/validation';
import type {
  AuthStatus,
  Category,
  DayTasksResponse,
  Project,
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
import { TaskModal } from './components/TaskModal';
import { RescheduleModal } from './components/RescheduleModal';
import { ImageLightbox } from './components/ImageLightbox';
import { ToastRegion } from './components/ToastRegion';

const TAB_TITLES: Record<ActiveTab, string> = {
  tasks: 'Daily Tasks | MyTasks',
  calendar: 'Calendar | MyTasks',
  analytics: 'Performance Reports | MyTasks',
  categories: 'Categories & Projects | MyTasks',
  settings: 'Security & Settings | MyTasks',
};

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

  // Modals
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [taskModalDefaultDate, setTaskModalDefaultDate] = useState<string>(() => todayPlainDateString());
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [reschedulingTask, setReschedulingTask] = useState<Task | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);

  // Notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);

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
      // Avoid background toast spam while a blocking modal dialog is open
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
    setAuth((prev) => ({
      initialized: prev?.initialized ?? true,
      authenticated: false,
      user: null,
    }));
    setCategories([]);
    setProjects([]);
    setDayData(null);
    setToasts([]);
    setTaskModalOpen(false);
    setReschedulingTask(null);
    setLightboxImage(null);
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
        setAuth({ initialized: true, authenticated: false, user: null });
      });
  }, []);

  useEffect(() => {
    if (!auth) {
      document.title = 'MyTasks';
    } else if (!auth.authenticated) {
      document.title = auth.initialized ? 'Sign In | MyTasks' : 'Setup | MyTasks';
    } else {
      document.title = TAB_TITLES[activeTab];
    }
  }, [auth, activeTab]);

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

  const handleAuthenticated = (user: UserAccount) => {
    const today = todayPlainDateString();
    setSelectedDate(today);
    setActiveMonth(today.slice(0, 7));
    setActiveTab('tasks');
    setAuth({ initialized: true, authenticated: true, user });
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } finally {
      lockWorkspace();
    }
  };

  // Strict blank private loading / auth gate
  if (!auth) {
    return <main className="auth-viewport" aria-busy="true" />;
  }

  if (!auth.authenticated || !auth.user) {
    return <AuthScreen initialized={auth.initialized} onAuthenticated={handleAuthenticated} />;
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
        onLogout={handleLogout}
        userEmail={auth.user.email}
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
              onChangeTheme={handleChangeTheme}
              onUserUpdated={(updatedUser) =>
                setAuth((prev) => (prev ? { ...prev, user: updatedUser } : prev))
              }
              onLogout={handleLogout}
              onLoggedOutAll={lockWorkspace}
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

      <ToastRegion toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
