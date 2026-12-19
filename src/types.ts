export type Priority = 'low' | 'medium' | 'high' | 'urgent';
export type TaskStatus = 'pending' | 'completed' | 'rolled_over';
export type AnalyticsPeriod = 'day' | 'week' | 'month' | 'year';
export type ThemePreference = 'system' | 'light' | 'dark';
export type UserRole = 'super_admin' | 'user';
export type AiProvider = 'gemini' | 'openai' | 'claude';
export type QuoteMeaningSource = 'none' | 'manual' | 'ai';

export interface Quote {
  id: string;
  text: string;
  author: string;
  meaning: string;
  meaningSource: QuoteMeaningSource;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAiSettings {
  provider: AiProvider | '';
  model: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  effectiveProvider: AiProvider | null;
  envFallbackProviders: AiProvider[];
}

export interface UserAccount {
  id: number;
  email: string;
  displayName: string;
  role: UserRole;
  avatarImageId: string | null;
  avatarUrl: string | null;
}

export interface AuthStatus {
  initialized: boolean;
  hasSuperAdmin: boolean;
  userCount: number;
  authenticated: boolean;
  user: UserAccount | null;
}

export interface InviteValidation {
  valid: boolean;
  emailLocked?: string | null;
  note?: string;
  error?: string;
}

export interface DbCloudSyncStatus {
  enabled: boolean;
  bucketName: string | null;
  latestKey: string | null;
  lastSyncAt: string | null;
  lastRestoreAt: string | null;
  lastError: string | null;
}

export interface AdminOverview {
  totalUsers: number;
  activeUsers: number;
  totalTasks: number;
  totalImages: number;
  activeInvites: number;
  dbSizeBytes: number;
  dbPath: string;
  dbOutsideAppDir?: boolean;
  schemaVersion?: number;
  imageStorageMode?: 's3' | 'sqlite';
  s3Bucket?: string | null;
  s3DbSync?: DbCloudSyncStatus;
}

export interface AdminUser {
  id: number;
  email: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  avatarImageId: string | null;
  avatarUrl: string | null;
  taskCount: number;
  completedCount: number;
  activeSessionsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminInvite {
  id: string;
  token: string;
  email: string | null;
  note: string;
  maxUses: number;
  usesCount: number;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedByEmail: string | null;
  lastUsedAt: string | null;
}

export interface ImportBackupResult {
  ok: boolean;
  mode: 'merge' | 'replace';
  categoriesImported: number;
  projectsImported: number;
  tasksImported: number;
  imagesImported: number;
}

export interface RestoreDbResult {
  ok: boolean;
  restoredUsers: number;
  restoredTasks: number;
  preservedCurrentAdmin: boolean;
  safetyBackupPath: string | null;
}

export interface Category {
  id: string;
  name: string;
  color: string;
  icon: string;
  sortOrder?: number;
  totalCount?: number;
  pendingCount?: number;
}

export interface TaskCategorySummary {
  id: string;
  name: string;
  color: string;
  icon: string;
}

export interface Project {
  id: string;
  name: string;
  color: string;
  description: string;
  categoryId: string | null;
  category: TaskCategorySummary | null;
  sortOrder?: number;
  totalCount?: number;
  pendingCount?: number;
}

export interface TaskProjectSummary {
  id: string;
  name: string;
  color: string;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  imageId: string | null;
  imageUrl: string | null;
  completionImageId: string | null;
  completionImageUrl: string | null;
  scheduledDate: string;
  deadline: string | null;
  priority: Priority;
  categoryId: string | null;
  category: TaskCategorySummary | null;
  projectId: string | null;
  project: TaskProjectSummary | null;
  estimatedMinutes: number | null;
  autoRollover: boolean;
  status: TaskStatus;
  completedAt: string | null;
  completionNote: string;
  rootTaskId: string | null;
  originDate: string | null;
  carriedFromTaskId: string | null;
  carriedToTaskId: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface DayTasksResponse {
  date: string;
  today: string;
  rolledOverThisCheck: number;
  summary: {
    total: number;
    completed: number;
    pending: number;
    rolledOver: number;
  };
  tasks: Task[];
}

export interface CalendarDayStat {
  date: string;
  total: number;
  completed: number;
  pending: number;
  rolledOver: number;
  completionRate: number;
  incompletionPct: number;
}

export interface CalendarMonthResponse {
  month: string;
  today: string;
  daysInMonth: number;
  firstWeekday: number;
  summary: {
    total: number;
    completed: number;
    pending: number;
    greenDays: number;
    pendingDays: number;
  };
  days: Record<string, CalendarDayStat>;
}

export interface PeriodBucket {
  key: string;
  label: string;
  shortLabel: string;
  startDate: string;
  endDate: string;
  total: number;
  completed: number;
  pending: number;
  rolledOver: number;
  completionRate: number | null;
  onTimeCount: number;
  onTimeEligible: number;
}

export interface CategoryBreakdown {
  categoryId: string | null;
  name: string;
  color: string;
  icon: string;
  total: number;
  completed: number;
  pending: number;
  rolledOver: number;
  completionRate: number | null;
}

export interface ProjectBreakdown {
  projectId: string | null;
  name: string;
  color: string;
  total: number;
  completed: number;
  pending: number;
  rolledOver: number;
  completionRate: number | null;
}

export interface PriorityBreakdown {
  priority: Priority;
  total: number;
  completed: number;
  completionRate: number | null;
}

export interface GrowthAssessment {
  status: 'accelerating' | 'improving' | 'steady' | 'declining' | 'insufficient_data';
  headline: string;
  summary: string;
  currentRate: number | null;
  previousRate: number | null;
  rateDelta: number | null;
  currentCompleted: number;
  previousCompleted: number;
  volumeDelta: number;
  trendSlope: number | null;
  strongestCategory: string | null;
  bottleneckCategory: string | null;
}

export interface AnalyticsReport {
  period: AnalyticsPeriod;
  today: string;
  buckets: PeriodBucket[];
  summary: {
    totalTasks: number;
    completedTasks: number;
    pendingTasks: number;
    rolledOverTasks: number;
    completionRate: number | null;
    onTimeRate: number | null;
    avgCompletedPerActiveBucket: number;
    currentPerfectStreak: number;
    bestPerfectStreak: number;
    activeDaysInWindow: number;
  };
  growth: GrowthAssessment;
  categories: CategoryBreakdown[];
  projects: ProjectBreakdown[];
  priorities: PriorityBreakdown[];
}

export interface ToastItem {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'warning' | 'danger';
  actionLabel?: string;
  onAction?: () => void;
}
