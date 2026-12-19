import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Bot,
  Copy,
  DatabaseBackup,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  LogOut,
  Plus,
  Quote as QuoteIcon,
  RefreshCw,
  Shield,
  ShieldOff,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api';
import type { SyncStatus } from '../offline/sync';
import type {
  AdminAiSettings,
  AdminInvite,
  AdminOverview,
  AdminUser,
  AiProvider,
  Quote,
} from '../types';
import { attachLightDismissFallback, closeDialogAnimated } from '../utils/dialog';
import { UserAvatar } from './UserAvatar';

interface AdminViewProps {
  currentUserId: number;
  syncStatus: SyncStatus;
  onRefreshWorkspace: () => void;
  onNotify: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getInviteStatus(inv: AdminInvite): { label: string; tone: string } {
  if (inv.revokedAt) return { label: 'Revoked', tone: 'badge-overdue' };
  if (inv.usesCount >= inv.maxUses) return { label: 'Used', tone: 'badge-success' };
  if (inv.expiresAt && inv.expiresAt <= new Date().toISOString()) {
    return { label: 'Expired', tone: 'badge-due-soon' };
  }
  return { label: 'Active', tone: 'badge-priority-medium' };
}

export function AdminView({
  currentUserId,
  syncStatus,
  onRefreshWorkspace,
  onNotify,
}: AdminViewProps) {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<AdminInvite[]>([]);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [aiSettings, setAiSettings] = useState<AdminAiSettings | null>(null);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [loading, setLoading] = useState(true);

  // AI settings form state
  const [aiProvider, setAiProvider] = useState<AiProvider | ''>('');
  const [aiModel, setAiModel] = useState('');
  const [aiApiKeyDraft, setAiApiKeyDraft] = useState('');
  const [showAiKey, setShowAiKey] = useState(false);
  const [savingAi, setSavingAi] = useState(false);

  // Quote manager form state
  const [editingQuote, setEditingQuote] = useState<Quote | null>(null);
  const [quoteText, setQuoteText] = useState('');
  const [quoteAuthor, setQuoteAuthor] = useState('');
  const [quoteMeaning, setQuoteMeaning] = useState('');
  const [quoteActive, setQuoteActive] = useState(true);
  const [generateAiOnSave, setGenerateAiOnSave] = useState(false);
  const [savingQuote, setSavingQuote] = useState(false);
  const [generatingQuoteId, setGeneratingQuoteId] = useState<string | null>(null);
  const [deletingQuote, setDeletingQuote] = useState<Quote | null>(null);
  const [deletingQuoteBusy, setDeletingQuoteBusy] = useState(false);
  const deleteQuoteDialogRef = useRef<HTMLDialogElement>(null);
  const deleteQuoteTitleId = useId();

  // Create invite state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteNote, setInviteNote] = useState('');
  const [inviteMaxUses, setInviteMaxUses] = useState('1');
  const [inviteExpiryDays, setInviteExpiryDays] = useState('7');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [latestInvite, setLatestInvite] = useState<AdminInvite | null>(null);

  // DB backup/restore state
  const dbFileInputRef = useRef<HTMLInputElement>(null);
  const [backingUpDb, setBackingUpDb] = useState(false);
  const [syncingS3Db, setSyncingS3Db] = useState(false);
  const [confirmS3RestoreOpen, setConfirmS3RestoreOpen] = useState(false);
  const [restoringS3Db, setRestoringS3Db] = useState(false);
  const s3RestoreDialogRef = useRef<HTMLDialogElement>(null);
  const s3RestoreTitleId = useId();
  const [pendingDbFile, setPendingDbFile] = useState<File | null>(null);
  const [restoringDb, setRestoringDb] = useState(false);
  const [restoreBanner, setRestoreBanner] = useState<{ type: 'success' | 'danger'; text: string } | null>(
    null,
  );
  const restoreDialogRef = useRef<HTMLDialogElement>(null);
  const restoreTitleId = useId();

  // Edit user dialog
  const [editingUser, setEditingUser] = useState<AdminUser | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [savingUser, setSavingUser] = useState(false);
  const editUserDialogRef = useRef<HTMLDialogElement>(null);
  const editUserTitleId = useId();

  // Reset password dialog
  const [pwTargetUser, setPwTargetUser] = useState<AdminUser | null>(null);
  const [resetPwValue, setResetPwValue] = useState('');
  const [resettingPw, setResettingPw] = useState(false);
  const resetPwDialogRef = useRef<HTMLDialogElement>(null);
  const resetPwTitleId = useId();

  // Delete user dialog
  const [deletingUser, setDeletingUser] = useState<AdminUser | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const deleteUserDialogRef = useRef<HTMLDialogElement>(null);
  const deleteUserTitleId = useId();

  const loadAdminData = useCallback(async () => {
    if (!syncStatus.online) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [ov, usr, inv, qRes, aiRes] = await Promise.all([
        api.getAdminOverview(),
        api.getAdminUsers(),
        api.getAdminInvites(),
        api.getAdminQuotes(),
        api.getAdminAiSettings(),
      ]);
      setOverview(ov);
      setUsers(usr.users);
      setInvites(inv.invites);
      setQuotes(qRes.quotes);
      setAiConfigured(qRes.aiConfigured);
      setAiSettings(aiRes.settings);
      setAiProvider(aiRes.settings.provider);
      setAiModel(aiRes.settings.model);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not load admin dashboard.');
    } finally {
      setLoading(false);
    }
  }, [syncStatus.online, onNotify]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  // Dialog lifecycle helpers
  useEffect(() => {
    const dialog = editUserDialogRef.current;
    if (!dialog) return;
    if (editingUser && !dialog.open) {
      setEditName(editingUser.displayName);
      setEditEmail(editingUser.email);
      setEditActive(editingUser.isActive);
      dialog.showModal();
    } else if (!editingUser && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [editingUser]);

  useEffect(() => {
    const dialog = editUserDialogRef.current;
    if (!dialog) return;
    const close = () => void closeDialogAnimated(dialog).then(() => setEditingUser(null));
    const onCancel = (e: Event) => {
      e.preventDefault();
      close();
    };
    const cleanup = attachLightDismissFallback(dialog, close);
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      cleanup();
    };
  }, [editingUser]);

  useEffect(() => {
    const dialog = resetPwDialogRef.current;
    if (!dialog) return;
    if (pwTargetUser && !dialog.open) {
      setResetPwValue('');
      dialog.showModal();
    } else if (!pwTargetUser && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [pwTargetUser]);

  useEffect(() => {
    const dialog = resetPwDialogRef.current;
    if (!dialog) return;
    const close = () => void closeDialogAnimated(dialog).then(() => setPwTargetUser(null));
    const onCancel = (e: Event) => {
      e.preventDefault();
      close();
    };
    const cleanup = attachLightDismissFallback(dialog, close);
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      cleanup();
    };
  }, [pwTargetUser]);

  useEffect(() => {
    const dialog = deleteUserDialogRef.current;
    if (!dialog) return;
    if (deletingUser && !dialog.open) {
      dialog.showModal();
    } else if (!deletingUser && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [deletingUser]);

  useEffect(() => {
    const dialog = deleteUserDialogRef.current;
    if (!dialog) return;
    const close = () => void closeDialogAnimated(dialog).then(() => setDeletingUser(null));
    const onCancel = (e: Event) => {
      e.preventDefault();
      close();
    };
    const cleanup = attachLightDismissFallback(dialog, close);
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      cleanup();
    };
  }, [deletingUser]);

  useEffect(() => {
    const dialog = restoreDialogRef.current;
    if (!dialog) return;
    if (pendingDbFile && !dialog.open) {
      dialog.showModal();
    } else if (!pendingDbFile && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [pendingDbFile]);

  useEffect(() => {
    const dialog = restoreDialogRef.current;
    if (!dialog) return;
    const close = () => void closeDialogAnimated(dialog).then(() => setPendingDbFile(null));
    const onCancel = (e: Event) => {
      e.preventDefault();
      close();
    };
    const cleanup = attachLightDismissFallback(dialog, close);
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      cleanup();
    };
  }, [pendingDbFile]);

  useEffect(() => {
    const dialog = deleteQuoteDialogRef.current;
    if (!dialog) return;
    if (deletingQuote && !dialog.open) {
      dialog.showModal();
    } else if (!deletingQuote && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [deletingQuote]);

  useEffect(() => {
    const dialog = deleteQuoteDialogRef.current;
    if (!dialog) return;
    const close = () => void closeDialogAnimated(dialog).then(() => setDeletingQuote(null));
    const onCancel = (e: Event) => {
      e.preventDefault();
      close();
    };
    const cleanup = attachLightDismissFallback(dialog, close);
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      cleanup();
    };
  }, [deletingQuote]);

  useEffect(() => {
    const dialog = s3RestoreDialogRef.current;
    if (!dialog) return;
    if (confirmS3RestoreOpen && !dialog.open) {
      dialog.showModal();
    } else if (!confirmS3RestoreOpen && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [confirmS3RestoreOpen]);

  useEffect(() => {
    const dialog = s3RestoreDialogRef.current;
    if (!dialog) return;
    const close = () => void closeDialogAnimated(dialog).then(() => setConfirmS3RestoreOpen(false));
    const onCancel = (e: Event) => {
      e.preventDefault();
      close();
    };
    const cleanup = attachLightDismissFallback(dialog, close);
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      cleanup();
    };
  }, [confirmS3RestoreOpen]);

  const buildInviteUrl = (token: string) => `${window.location.origin}/?invite=${encodeURIComponent(token)}`;

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onNotify(`Copied ${label} to clipboard.`);
    } catch {
      onNotify(`Could not copy automatically — select and copy ${label}.`);
    }
  };

  const handleCreateInvite = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingInvite(true);
    try {
      const res = await api.createAdminInvite({
        email: inviteEmail.trim() || undefined,
        note: inviteNote.trim() || undefined,
        maxUses: Number(inviteMaxUses) || 1,
        expiresInDays: inviteExpiryDays === 'never' ? undefined : Number(inviteExpiryDays),
      });
      setLatestInvite(res.invite);
      setInviteEmail('');
      setInviteNote('');
      await loadAdminData();
      onNotify('Invitation created. Share the link or invite code.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not create invitation.');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (id: string) => {
    try {
      await api.revokeAdminInvite(id);
      await loadAdminData();
      onNotify('Invitation revoked.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not revoke invitation.');
    }
  };

  const handleSaveUserEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setSavingUser(true);
    try {
      await api.updateAdminUser(editingUser.id, {
        displayName: editName.trim(),
        email: editEmail.trim(),
        isActive: editActive,
      });
      await closeDialogAnimated(editUserDialogRef.current);
      setEditingUser(null);
      await loadAdminData();
      onNotify('User updated.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Failed to update user.');
    } finally {
      setSavingUser(false);
    }
  };

  const handleResetUserPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!pwTargetUser) return;
    setResettingPw(true);
    try {
      await api.resetAdminUserPassword(pwTargetUser.id, resetPwValue);
      await closeDialogAnimated(resetPwDialogRef.current);
      setPwTargetUser(null);
      setResetPwValue('');
      await loadAdminData();
      onNotify(`Password updated for ${pwTargetUser.email}.`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not reset password.');
    } finally {
      setResettingPw(false);
    }
  };

  const handleToggleUserStatus = async (user: AdminUser) => {
    try {
      await api.updateAdminUser(user.id, { isActive: !user.isActive });
      await loadAdminData();
      onNotify(user.isActive ? `Suspended ${user.email}.` : `Reactivated ${user.email}.`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not update user status.');
    }
  };

  const handleRevokeSessions = async (user: AdminUser) => {
    try {
      await api.revokeAdminUserSessions(user.id);
      await loadAdminData();
      onNotify(`Signed out all sessions for ${user.email}.`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not revoke sessions.');
    }
  };

  const handleDeleteUser = async () => {
    if (!deletingUser) return;
    setDeletingBusy(true);
    try {
      await api.deleteAdminUser(deletingUser.id);
      await closeDialogAnimated(deleteUserDialogRef.current);
      setDeletingUser(null);
      await loadAdminData();
      onNotify('User account deleted.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Failed to delete user.');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleDownloadDbBackup = async () => {
    setBackingUpDb(true);
    try {
      const { blob, filename } = await api.downloadSqliteBackup();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`Downloaded full SQLite backup (${filename}).`);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Failed to download database backup.');
    } finally {
      setBackingUpDb(false);
    }
  };

  const handleDbFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoreBanner(null);
    setPendingDbFile(file);
    if (dbFileInputRef.current) dbFileInputRef.current.value = '';
  };

  const confirmRestoreDb = async () => {
    if (!pendingDbFile) return;
    setRestoringDb(true);
    setRestoreBanner(null);
    try {
      const res = await api.restoreSqliteBackup(pendingDbFile);
      await closeDialogAnimated(restoreDialogRef.current);
      setPendingDbFile(null);
      await api.syncNow();
      await loadAdminData();
      onRefreshWorkspace();
      const msg = `Database restored (${res.restoredUsers} users, ${res.restoredTasks} tasks). Safety backup saved on server.`;
      setRestoreBanner({ type: 'success', text: msg });
      onNotify(msg);
    } catch (err) {
      await closeDialogAnimated(restoreDialogRef.current);
      setPendingDbFile(null);
      setRestoreBanner({
        type: 'danger',
        text: err instanceof ApiError ? err.message : 'Database restore failed.',
      });
    } finally {
      setRestoringDb(false);
    }
  };

  const handleSyncDbToS3 = async () => {
    setSyncingS3Db(true);
    setRestoreBanner(null);
    try {
      const res = await api.syncAdminDbToS3();
      await loadAdminData();
      onNotify(
        res.uploaded
          ? `Cloud DB snapshot synced (${res.key}).`
          : `S3 DB sync skipped (${res.reason ?? 'no changes'}).`,
      );
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Failed to sync database to S3.');
    } finally {
      setSyncingS3Db(false);
    }
  };

  const confirmRestoreDbFromS3 = async () => {
    setRestoringS3Db(true);
    setRestoreBanner(null);
    try {
      const res = await api.restoreAdminDbFromS3();
      await closeDialogAnimated(s3RestoreDialogRef.current);
      setConfirmS3RestoreOpen(false);
      await api.syncNow();
      await loadAdminData();
      onRefreshWorkspace();
      const msg = `Database restored from S3 snapshot (${res.restoredUsers} users, ${res.restoredTasks} tasks). Safety backup saved locally.`;
      setRestoreBanner({ type: 'success', text: msg });
      onNotify(msg);
    } catch (err) {
      await closeDialogAnimated(s3RestoreDialogRef.current);
      setConfirmS3RestoreOpen(false);
      setRestoreBanner({
        type: 'danger',
        text: err instanceof ApiError ? err.message : 'S3 database restore failed.',
      });
    } finally {
      setRestoringS3Db(false);
    }
  };

  const handleSaveAiSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingAi(true);
    try {
      const res = await api.updateAdminAiSettings({
        provider: aiProvider,
        model: aiModel.trim(),
        apiKey: aiApiKeyDraft.trim() || undefined,
      });
      setAiSettings(res.settings);
      setAiProvider(res.settings.provider);
      setAiModel(res.settings.model);
      setAiApiKeyDraft('');
      setAiConfigured(Boolean(res.settings.effectiveProvider));
      onRefreshWorkspace();
      onNotify('AI quote explanation settings saved.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Failed to save AI settings.');
    } finally {
      setSavingAi(false);
    }
  };

  const handleClearAiKey = async () => {
    setSavingAi(true);
    try {
      const res = await api.updateAdminAiSettings({ clearApiKey: true });
      setAiSettings(res.settings);
      setAiConfigured(Boolean(res.settings.effectiveProvider));
      onRefreshWorkspace();
      onNotify('Saved API key removed.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not remove API key.');
    } finally {
      setSavingAi(false);
    }
  };

  const resetQuoteForm = () => {
    setEditingQuote(null);
    setQuoteText('');
    setQuoteAuthor('');
    setQuoteMeaning('');
    setQuoteActive(true);
    setGenerateAiOnSave(false);
  };

  const startEditQuote = (q: Quote) => {
    setEditingQuote(q);
    setQuoteText(q.text);
    setQuoteAuthor(q.author);
    setQuoteMeaning(q.meaning);
    setQuoteActive(q.isActive);
    setGenerateAiOnSave(false);
  };

  const handleQuoteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quoteText.trim();
    if (trimmed.length < 3) {
      onNotify('Quote text must be at least 3 characters.');
      return;
    }
    setSavingQuote(true);
    try {
      if (editingQuote) {
        await api.updateAdminQuote(editingQuote.id, {
          text: trimmed,
          author: quoteAuthor.trim(),
          meaning: quoteMeaning.trim(),
          isActive: quoteActive,
        });
        onNotify('Quote updated.');
      } else {
        const res = await api.createAdminQuote({
          text: trimmed,
          author: quoteAuthor.trim(),
          meaning: quoteMeaning.trim(),
          isActive: quoteActive,
          generateAiMeaning: generateAiOnSave && !quoteMeaning.trim(),
        });
        onNotify(
          res.aiWarning
            ? `Quote added (AI meaning skipped: ${res.aiWarning}).`
            : 'Motivational quote added.',
        );
      }
      resetQuoteForm();
      await loadAdminData();
      onRefreshWorkspace();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not save quote.');
    } finally {
      setSavingQuote(false);
    }
  };

  const handleGenerateMeaningForQuote = async (q: Quote) => {
    setGeneratingQuoteId(q.id);
    try {
      const res = await api.generateAdminQuoteMeaning(q.id);
      setQuotes((prev) => prev.map((item) => (item.id === q.id ? res.quote : item)));
      if (editingQuote?.id === q.id) {
        setQuoteMeaning(res.quote.meaning);
      }
      onRefreshWorkspace();
      onNotify('Generated and saved AI explanation.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not generate AI explanation.');
    } finally {
      setGeneratingQuoteId(null);
    }
  };

  const handleToggleQuoteActive = async (q: Quote) => {
    try {
      const res = await api.updateAdminQuote(q.id, { isActive: !q.isActive });
      setQuotes((prev) => prev.map((item) => (item.id === q.id ? res.quote : item)));
      onRefreshWorkspace();
      onNotify(res.quote.isActive ? 'Quote activated.' : 'Quote paused.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not update quote status.');
    }
  };

  const confirmDeleteQuote = async () => {
    if (!deletingQuote) return;
    setDeletingQuoteBusy(true);
    try {
      await api.deleteAdminQuote(deletingQuote.id);
      await closeDialogAnimated(deleteQuoteDialogRef.current);
      if (editingQuote?.id === deletingQuote.id) resetQuoteForm();
      setDeletingQuote(null);
      await loadAdminData();
      onRefreshWorkspace();
      onNotify('Quote deleted.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not delete quote.');
    } finally {
      setDeletingQuoteBusy(false);
    }
  };

  return (
    <>
      <section aria-labelledby="admin-heading" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        <div className="page-header">
          <div>
            <h1 id="admin-heading" className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Shield size={24} aria-hidden="true" />
              <span>Super Admin Area</span>
            </h1>
            <p className="page-subtitle">
              Invite users, manage accounts, and create or restore full SQLite database backups.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!syncStatus.online || loading}
            onClick={() => void loadAdminData()}
          >
            <RefreshCw size={15} className={loading ? 'spin-icon' : undefined} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>

        {!syncStatus.online ? (
          <div className="alert-banner alert-danger" role="status">
            <WifiOff size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              You are offline. Super Admin user management, invitations, and database backups require an active server connection.
            </span>
          </div>
        ) : null}

        {overview ? (
          <div className="kpi-grid">
            <div className="card kpi-card">
              <span className="kpi-label">Registered Users</span>
              <span className="kpi-value">{overview.totalUsers}</span>
              <span className="kpi-sub">{overview.activeUsers} active accounts</span>
            </div>
            <div className="card kpi-card">
              <span className="kpi-label">Total Workspace Tasks</span>
              <span className="kpi-value">{overview.totalTasks}</span>
              <span className="kpi-sub">
                {overview.totalImages} stored images ·{' '}
                {overview.imageStorageMode === 's3'
                  ? `Amazon S3 (${overview.s3Bucket ?? 'S3'} · WebP)`
                  : 'SQLite'}
              </span>
            </div>
            <div className="card kpi-card">
              <span className="kpi-label">Active Invites</span>
              <span className="kpi-value">{overview.activeInvites}</span>
              <span className="kpi-sub">Ready for new signups</span>
            </div>
            <div className="card kpi-card">
              <span className="kpi-label">Database Size &amp; Schema</span>
              <span className="kpi-value">{formatBytes(overview.dbSizeBytes)}</span>
              <span className="kpi-sub" style={{ overflowWrap: 'anywhere' }}>
                Schema v{overview.schemaVersion ?? 1} ·{' '}
                {overview.dbOutsideAppDir ? 'Persistent (outside app dir)' : 'Inside app dir'} ·{' '}
                {overview.dbPath}
              </span>
            </div>
          </div>
        ) : null}

        {overview && overview.dbOutsideAppDir === false ? (
          <div className="alert-banner alert-danger" role="alert">
            <span>
              <strong>Persistence Warning:</strong> SQLite is currently stored inside the deployment directory (<code>{overview.dbPath}</code>). Set <code>MYTASKS_DB_PATH=~/mytasks-data/mytasks.db</code> in Hostinger Environment Variables so auto-deploys never overwrite user data.
            </span>
          </div>
        ) : null}

        <div className="settings-grid">
          {/* Database Backup & Restore */}
          <div className="card settings-card">
            <h2 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <DatabaseBackup size={19} aria-hidden="true" />
              <span>Full Database Backup &amp; Restore</span>
            </h2>
            <p className="field-hint" style={{ margin: 0 }}>
              Download a consistent SQLite snapshot (<code>.db</code>) of all users, tasks, categories, and images, or restore from a previous <code>.db</code> backup file. Legacy single-user databases are automatically upgraded while retaining existing users.
            </p>

            {restoreBanner ? (
              <div className={`alert-banner alert-${restoreBanner.type}`} role="alert">
                <span>{restoreBanner.text}</span>
              </div>
            ) : null}

            <input
              ref={dbFileInputRef}
              type="file"
              accept=".db,.sqlite,.sqlite3,application/x-sqlite3,application/octet-stream"
              className="visually-hidden"
              aria-label="Choose SQLite database backup file to restore"
              onChange={handleDbFileSelected}
            />

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.625rem' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={backingUpDb || !syncStatus.online}
                onClick={() => void handleDownloadDbBackup()}
              >
                <DatabaseBackup size={16} aria-hidden="true" />
                <span>{backingUpDb ? 'Creating Backup…' : 'Backup Database (.db)'}</span>
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                disabled={restoringDb || !syncStatus.online}
                onClick={() => dbFileInputRef.current?.click()}
              >
                <Upload size={16} aria-hidden="true" />
                <span>Restore Database (.db)</span>
              </button>

              {overview?.s3DbSync?.enabled ? (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={syncingS3Db || !syncStatus.online}
                    onClick={() => void handleSyncDbToS3()}
                  >
                    <RefreshCw size={16} className={syncingS3Db ? 'spin-icon' : undefined} aria-hidden="true" />
                    <span>{syncingS3Db ? 'Syncing S3…' : 'Sync DB to S3'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={restoringS3Db || !syncStatus.online}
                    onClick={() => setConfirmS3RestoreOpen(true)}
                  >
                    <span>Restore Latest from S3</span>
                  </button>
                </>
              ) : null}
            </div>

            {overview?.s3DbSync ? (
              <p className="field-hint" style={{ margin: 0 }}>
                {overview.s3DbSync.enabled
                  ? `S3 Cloud DB Auto-Sync active (${overview.s3DbSync.latestKey}).${overview.s3DbSync.lastSyncAt ? ` Last synced ${new Date(overview.s3DbSync.lastSyncAt).toLocaleString()}.` : ''}${overview.s3DbSync.lastError ? ` Error: ${overview.s3DbSync.lastError}` : ''}`
                  : 'S3 Cloud DB Auto-Sync is inactive in this runtime (auto-enables on Linux production with S3 credentials, or set MYTASKS_S3_DB_SYNC=1).'}
              </p>
            ) : null}
          </div>

          {/* Invite Users */}
          <form className="card settings-card" onSubmit={handleCreateInvite}>
            <h2 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Link2 size={19} aria-hidden="true" />
              <span>Invite Anyone to Sign Up</span>
            </h2>
            <p className="field-hint" style={{ margin: 0 }}>
              Generate an invitation link or code. Leave email blank to create an open invite link anyone can use to register.
            </p>

            <div className="two-col">
              <div className="field">
                <label htmlFor="invite-email">Target Email (Optional)</label>
                <input
                  id="invite-email"
                  name="inviteEmail"
                  type="email"
                  className="input"
                  placeholder="anyone@example.com"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="invite-note">Label / Note (Optional)</label>
                <input
                  id="invite-note"
                  name="inviteNote"
                  type="text"
                  className="input"
                  placeholder="e.g., Design team, Personal mobile"
                  maxLength={120}
                  value={inviteNote}
                  onChange={(e) => setInviteNote(e.target.value)}
                />
              </div>
            </div>

            <div className="two-col">
              <div className="field">
                <label htmlFor="invite-max-uses">Max Signups</label>
                <select
                  id="invite-max-uses"
                  className="select"
                  value={inviteMaxUses}
                  onChange={(e) => setInviteMaxUses(e.target.value)}
                >
                  <option value="1">1 person (single use)</option>
                  <option value="5">Up to 5 people</option>
                  <option value="10">Up to 10 people</option>
                  <option value="25">Up to 25 people</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="invite-expiry">Expiration</label>
                <select
                  id="invite-expiry"
                  className="select"
                  value={inviteExpiryDays}
                  onChange={(e) => setInviteExpiryDays(e.target.value)}
                >
                  <option value="1">1 day</option>
                  <option value="7">7 days</option>
                  <option value="30">30 days</option>
                  <option value="never">No expiration</option>
                </select>
              </div>
            </div>

            <button type="submit" className="btn btn-primary" disabled={creatingInvite || !syncStatus.online}>
              <Plus size={16} aria-hidden="true" />
              <span>{creatingInvite ? 'Generating Invite…' : 'Create Invitation'}</span>
            </button>

            {latestInvite ? (
              <div className="invite-box" role="status">
                <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>
                  Latest Invite Ready {latestInvite.email ? `for ${latestInvite.email}` : '(Open Link)'}
                </div>
                <code style={{ fontSize: '0.78rem' }}>{buildInviteUrl(latestInvite.token)}</code>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void copyText(buildInviteUrl(latestInvite.token), 'invite link')}
                  >
                    <Copy size={14} aria-hidden="true" />
                    <span>Copy Invite Link</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void copyText(latestInvite.token, 'invite code')}
                  >
                    <Copy size={14} aria-hidden="true" />
                    <span>Copy Code ({latestInvite.token.slice(0, 8)}…)</span>
                  </button>
                </div>
              </div>
            ) : null}
          </form>
        </div>

        {/* AI Settings & Motivational Quotes Manager */}
        <div className="settings-grid">
          <form className="card settings-card" onSubmit={handleSaveAiSettings}>
            <h2 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Bot size={19} aria-hidden="true" />
              <span>AI Provider for Quote Meanings</span>
            </h2>
            <p className="field-hint" style={{ margin: 0 }}>
              Optionally add an OpenAI, Google Gemini, or Anthropic Claude API key so users and admins can generate explanations for quotes on demand. Leave blank if you only want manual quote descriptions.
            </p>

            <div className="field">
              <label htmlFor="ai-provider-select">AI Provider</label>
              <select
                id="ai-provider-select"
                className="select"
                value={aiProvider}
                onChange={(e) => setAiProvider(e.target.value as AiProvider | '')}
              >
                <option value="">None (Manual meanings only)</option>
                <option value="gemini">Google Gemini</option>
                <option value="openai">OpenAI</option>
                <option value="claude">Anthropic Claude</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="ai-model-input">Model Override (Optional)</label>
              <input
                id="ai-model-input"
                type="text"
                className="input"
                placeholder={
                  aiProvider === 'openai'
                    ? 'Default: gpt-4o-mini'
                    : aiProvider === 'claude'
                      ? 'Default: claude-3-5-haiku-latest'
                      : 'Default: gemini-3.8-flash'
                }
                maxLength={100}
                value={aiModel}
                onChange={(e) => setAiModel(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="ai-key-input">API Key</label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  id="ai-key-input"
                  type={showAiKey ? 'text' : 'password'}
                  className="input"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    aiSettings?.hasApiKey
                      ? `Saved (${aiSettings.apiKeyHint}) — enter new key to replace`
                      : 'Paste Gemini, OpenAI, or Claude API key'
                  }
                  value={aiApiKeyDraft}
                  onChange={(e) => setAiApiKeyDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-icon"
                  aria-label={showAiKey ? 'Hide API key' : 'Show API key'}
                  onClick={() => setShowAiKey((prev) => !prev)}
                >
                  {showAiKey ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                </button>
              </div>
              {aiSettings?.hasApiKey ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <span className="field-hint">
                    Active key stored ({aiSettings.apiKeyHint})
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={savingAi || !syncStatus.online}
                    onClick={() => void handleClearAiKey()}
                  >
                    Remove Saved Key
                  </button>
                </div>
              ) : aiSettings && aiSettings.envFallbackProviders.length > 0 ? (
                <span className="field-hint">
                  Environment key detected for: {aiSettings.envFallbackProviders.join(', ')}.
                </span>
              ) : null}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span className={`badge ${aiConfigured ? 'badge-success' : 'badge-neutral'}`}>
                {aiConfigured
                  ? `AI Ready (${aiSettings?.effectiveProvider ?? 'configured'})`
                  : 'Manual Mode'}
              </span>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={savingAi || !syncStatus.online}
              >
                <span>{savingAi ? 'Saving…' : 'Save AI Settings'}</span>
              </button>
            </div>
          </form>

          <form className="card settings-card" onSubmit={handleQuoteSubmit}>
            <h2 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <QuoteIcon size={19} aria-hidden="true" />
              <span>{editingQuote ? 'Edit Motivational Quote' : 'Add Motivational Quote'}</span>
            </h2>
            <p className="field-hint" style={{ margin: 0 }}>
              Quotes are shown randomly to users each time they open the app. You can write a custom explanation below or generate one with AI.
            </p>

            <div className="field">
              <label htmlFor="quote-text-input">Quote Text</label>
              <textarea
                id="quote-text-input"
                className="textarea"
                style={{ minBlockSize: 78 }}
                placeholder="e.g., Action is the foundational key to all success."
                maxLength={500}
                required
                value={quoteText}
                onChange={(e) => setQuoteText(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="quote-author-input">Author (Optional)</label>
              <input
                id="quote-author-input"
                type="text"
                className="input"
                placeholder="e.g., Pablo Picasso"
                maxLength={120}
                value={quoteAuthor}
                onChange={(e) => setQuoteAuthor(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="quote-meaning-input">Meaning / Explanation (Optional)</label>
              <textarea
                id="quote-meaning-input"
                className="textarea"
                style={{ minBlockSize: 82 }}
                placeholder="Explain what this quote means and how it encourages finishing today's tasks…"
                maxLength={4000}
                value={quoteMeaning}
                onChange={(e) => setQuoteMeaning(e.target.value)}
              />
            </div>

            <label className="checkbox-inline" style={{ minBlockSize: 36 }}>
              <input
                type="checkbox"
                checked={quoteActive}
                onChange={(e) => setQuoteActive(e.target.checked)}
              />
              <span>Active (eligible for random daily display)</span>
            </label>

            {!editingQuote ? (
              <label className="checkbox-inline" style={{ minBlockSize: 36 }}>
                <input
                  type="checkbox"
                  checked={generateAiOnSave}
                  disabled={!aiConfigured || quoteMeaning.trim().length > 0}
                  onChange={(e) => setGenerateAiOnSave(e.target.checked)}
                />
                <span>
                  Auto-generate AI meaning if explanation is blank
                  {!aiConfigured ? ' (configure AI key first)' : ''}
                </span>
              </label>
            ) : null}

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={savingQuote || !syncStatus.online || quoteText.trim().length < 3}
              >
                <Plus size={16} aria-hidden="true" />
                <span>{savingQuote ? 'Saving…' : editingQuote ? 'Save Quote' : 'Add Quote'}</span>
              </button>
              {editingQuote ? (
                <button type="button" className="btn btn-secondary" onClick={resetQuoteForm}>
                  Cancel Edit
                </button>
              ) : null}
            </div>
          </form>
        </div>

        {/* Quotes Library */}
        <div className="card" style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <QuoteIcon size={19} aria-hidden="true" />
              <span>Motivational Quotes Library ({quotes.length})</span>
            </h2>
            <span className="field-hint">
              {quotes.filter((q) => q.isActive).length} active
            </span>
          </div>

          {quotes.length === 0 ? (
            <p className="field-hint" style={{ margin: 0 }}>
              No quotes yet. Add your first motivational quote above.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem' }}>
              {quotes.map((q) => (
                <div key={q.id} className="invite-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <div style={{ minInlineSize: 0, flex: '1 1 18rem' }}>
                      <p style={{ margin: 0, fontWeight: 600 }}>
                        &ldquo;{q.text}&rdquo;
                      </p>
                      {q.author ? (
                        <p className="field-hint" style={{ marginTop: '0.2rem' }}>
                          — {q.author}
                        </p>
                      ) : null}
                      {q.meaning ? (
                        <p style={{ margin: '0.45rem 0 0', fontSize: '0.875rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                          {q.meaning}
                        </p>
                      ) : (
                        <p className="field-hint" style={{ marginTop: '0.35rem' }}>
                          No meaning added yet.
                        </p>
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <span className={`badge ${q.isActive ? 'badge-success' : 'badge-neutral'}`}>
                          {q.isActive ? 'Active' : 'Paused'}
                        </span>
                        <span className="badge badge-neutral">
                          {q.meaningSource === 'ai'
                            ? 'AI Meaning'
                            : q.meaningSource === 'manual'
                              ? 'Manual Meaning'
                              : 'No Meaning'}
                        </span>
                      </div>

                      <div className="admin-actions-row">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => startEditQuote(q)}
                        >
                          <Edit3 size={14} aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={!syncStatus.online || !aiConfigured || generatingQuoteId === q.id}
                          title={!aiConfigured ? 'Configure an AI provider & key first' : 'Generate explanation using AI'}
                          onClick={() => void handleGenerateMeaningForQuote(q)}
                        >
                          <Sparkles size={14} aria-hidden="true" />
                          <span>
                            {generatingQuoteId === q.id
                              ? 'Generating…'
                              : q.meaning
                                ? 'Regenerate AI'
                                : 'AI Meaning'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={!syncStatus.online}
                          onClick={() => void handleToggleQuoteActive(q)}
                        >
                          {q.isActive ? 'Pause' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          aria-label={`Delete quote "${q.text.slice(0, 32)}"`}
                          disabled={!syncStatus.online}
                          onClick={() => setDeletingQuote(q)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Users Management Table */}
        <div className="card" style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 id="admin-users-caption" style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Users size={19} aria-hidden="true" />
              <span>User Accounts ({users.length})</span>
            </h2>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby="admin-users-caption"
            className="table-wrapper"
          >
            <table className="data-table responsive-admin-table">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Role</th>
                  <th scope="col">Status</th>
                  <th scope="col">Tasks</th>
                  <th scope="col">Sessions</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isSelf = u.id === currentUserId;
                  return (
                    <tr key={u.id}>
                      <th scope="row">
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', minInlineSize: 0 }}>
                          <UserAvatar
                            avatarUrl={u.avatarUrl}
                            displayName={u.displayName}
                            email={u.email}
                            size={34}
                          />
                          <div style={{ minInlineSize: 0 }}>
                            <div style={{ fontWeight: 600 }}>
                              {u.displayName || u.email}
                              {isSelf ? ' (You)' : ''}
                            </div>
                            {u.displayName ? (
                              <div className="field-hint" style={{ fontSize: '0.75rem' }}>
                                {u.email}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </th>
                      <td data-label="Role">
                        <span className={`badge ${u.role === 'super_admin' ? 'badge-priority-medium' : 'badge-neutral'}`}>
                          {u.role === 'super_admin' ? 'Super Admin' : 'User'}
                        </span>
                      </td>
                      <td data-label="Status">
                        <span className={`badge ${u.isActive ? 'badge-success' : 'badge-overdue'}`}>
                          {u.isActive ? 'Active' : 'Suspended'}
                        </span>
                      </td>
                      <td data-label="Tasks">
                        {u.completedCount}/{u.taskCount} done
                      </td>
                      <td data-label="Sessions">{u.activeSessionsCount}</td>
                      <td data-label="Actions">
                        <div className="admin-actions-row">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setEditingUser(u)}
                          >
                            <Edit3 size={14} aria-hidden="true" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setPwTargetUser(u)}
                          >
                            <KeyRound size={14} aria-hidden="true" />
                            <span>Password</span>
                          </button>
                          {!isSelf ? (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => void handleToggleUserStatus(u)}
                            >
                              {u.isActive ? <ShieldOff size={14} aria-hidden="true" /> : <UserCheck size={14} aria-hidden="true" />}
                              <span>{u.isActive ? 'Suspend' : 'Activate'}</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => void handleRevokeSessions(u)}
                            title="Sign out all active sessions for this user"
                          >
                            <LogOut size={14} aria-hidden="true" />
                            <span>Kick</span>
                          </button>
                          {!isSelf && u.role !== 'super_admin' ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              aria-label={`Delete ${u.email}`}
                              onClick={() => setDeletingUser(u)}
                            >
                              <Trash2 size={15} aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Invitations List */}
        <div className="card" style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
          <h2 style={{ margin: 0, fontSize: '1.125rem' }}>Invitation History ({invites.length})</h2>
          {invites.length === 0 ? (
            <p className="field-hint" style={{ margin: 0 }}>
              No invitations created yet. Create one above to invite users.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem' }}>
              {invites.map((inv) => {
                const st = getInviteStatus(inv);
                const isActive = st.label === 'Active';
                return (
                  <div key={inv.id} className="invite-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span className={`badge ${st.tone}`}>{st.label}</span>
                        <strong>{inv.email ? inv.email : 'Open invitation'}</strong>
                        {inv.note ? <span className="field-hint">· {inv.note}</span> : null}
                      </div>
                      <span className="field-hint">
                        Uses: {inv.usesCount}/{inv.maxUses}
                        {inv.lastUsedByEmail ? ` · Last used by ${inv.lastUsedByEmail}` : ''}
                      </span>
                    </div>
                    {isActive ? (
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void copyText(buildInviteUrl(inv.token), 'invite link')}
                        >
                          <Copy size={14} aria-hidden="true" />
                          <span>Copy Link</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void copyText(inv.token, 'invite code')}
                        >
                          <Copy size={14} aria-hidden="true" />
                          <span>Copy Code</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleRevokeInvite(inv.id)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          <span>Revoke</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Edit User Dialog */}
      <dialog ref={editUserDialogRef} className="sheet-mobile" aria-labelledby={editUserTitleId} closedby="any">
        <form onSubmit={handleSaveUserEdit}>
          <div className="dialog-header">
            <h1 id={editUserTitleId} className="dialog-title">
              Edit User Account
            </h1>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label="Close edit user dialog"
              onClick={() => void closeDialogAnimated(editUserDialogRef.current).then(() => setEditingUser(null))}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="dialog-body">
            <div className="field">
              <label htmlFor="admin-edit-name">Display Name</label>
              <input
                id="admin-edit-name"
                type="text"
                className="input"
                maxLength={80}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="admin-edit-email">Email</label>
              <input
                id="admin-edit-email"
                type="email"
                className="input"
                required
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
              />
            </div>
            {editingUser && editingUser.id !== currentUserId ? (
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={editActive}
                  onChange={(e) => setEditActive(e.target.checked)}
                />
                <span>Account active (uncheck to suspend access)</span>
              </label>
            ) : null}
          </div>
          <div className="dialog-footer">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void closeDialogAnimated(editUserDialogRef.current).then(() => setEditingUser(null))}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingUser}>
              {savingUser ? 'Saving…' : 'Save User'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Reset User Password Dialog */}
      <dialog ref={resetPwDialogRef} className="sheet-mobile" aria-labelledby={resetPwTitleId} closedby="any">
        <form onSubmit={handleResetUserPassword}>
          <div className="dialog-header">
            <h1 id={resetPwTitleId} className="dialog-title">
              Reset User Password
            </h1>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label="Close reset password dialog"
              onClick={() => void closeDialogAnimated(resetPwDialogRef.current).then(() => setPwTargetUser(null))}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="dialog-body">
            <p style={{ margin: 0 }}>
              Set a new password for <strong>{pwTargetUser?.email}</strong>. This immediately signs out their existing sessions.
            </p>
            <div className="field">
              <label htmlFor="admin-reset-pw">New Password (min 8 characters)</label>
              <input
                id="admin-reset-pw"
                type="password"
                className="input"
                autoComplete="new-password"
                minLength={8}
                required
                value={resetPwValue}
                onChange={(e) => setResetPwValue(e.target.value)}
              />
            </div>
          </div>
          <div className="dialog-footer">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void closeDialogAnimated(resetPwDialogRef.current).then(() => setPwTargetUser(null))}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={resettingPw || resetPwValue.length < 8}>
              {resettingPw ? 'Updating…' : 'Set Password'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Delete User Dialog */}
      <dialog ref={deleteUserDialogRef} aria-labelledby={deleteUserTitleId} closedby="any">
        <div className="dialog-header">
          <h1 id={deleteUserTitleId} className="dialog-title">
            Delete user account?
          </h1>
        </div>
        <div className="dialog-body">
          <p style={{ margin: 0 }}>
            Permanently delete <strong>{deletingUser?.email}</strong> and all of their tasks, categories, projects, and uploaded images? This cannot be undone.
          </p>
        </div>
        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-secondary"
            autoFocus
            onClick={() => void closeDialogAnimated(deleteUserDialogRef.current).then(() => setDeletingUser(null))}
          >
            Cancel
          </button>
          <button type="button" className="btn btn-danger" disabled={deletingBusy} onClick={() => void handleDeleteUser()}>
            {deletingBusy ? 'Deleting…' : 'Delete User'}
          </button>
        </div>
      </dialog>

      {/* Confirm DB Restore Dialog */}
      <dialog ref={restoreDialogRef} aria-labelledby={restoreTitleId} closedby="any">
        <div className="dialog-header">
          <h1 id={restoreTitleId} className="dialog-title">
            Restore SQLite Database?
          </h1>
        </div>
        <div className="dialog-body">
          <p style={{ margin: 0 }}>
            Restore server database from <strong>{pendingDbFile?.name}</strong>? A safety backup of the current database will be saved on the server first. Legacy single-user databases are migrated automatically with existing accounts kept as standard users.
          </p>
        </div>
        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-secondary"
            autoFocus
            onClick={() => void closeDialogAnimated(restoreDialogRef.current).then(() => setPendingDbFile(null))}
          >
            Cancel
          </button>
          <button type="button" className="btn btn-danger" disabled={restoringDb} onClick={() => void confirmRestoreDb()}>
            {restoringDb ? 'Restoring…' : 'Restore Database'}
          </button>
        </div>
      </dialog>

      {/* Confirm S3 DB Restore Dialog */}
      <dialog ref={s3RestoreDialogRef} aria-labelledby={s3RestoreTitleId} closedby="any">
        <div className="dialog-header">
          <h1 id={s3RestoreTitleId} className="dialog-title">
            Restore Latest S3 Cloud Database?
          </h1>
        </div>
        <div className="dialog-body">
          <p style={{ margin: 0 }}>
            Download and restore <code>{overview?.s3DbSync?.latestKey ?? 'mytasks-latest.db'}</code> from S3? A safety backup of the current local database will be saved first.
          </p>
        </div>
        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-secondary"
            autoFocus
            onClick={() =>
              void closeDialogAnimated(s3RestoreDialogRef.current).then(() =>
                setConfirmS3RestoreOpen(false),
              )
            }
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={restoringS3Db}
            onClick={() => void confirmRestoreDbFromS3()}
          >
            {restoringS3Db ? 'Restoring…' : 'Restore from S3'}
          </button>
        </div>
      </dialog>
      {/* Delete Quote Dialog */}
      <dialog ref={deleteQuoteDialogRef} aria-labelledby={deleteQuoteTitleId} closedby="any">
        <div className="dialog-header">
          <h1 id={deleteQuoteTitleId} className="dialog-title">
            Delete motivational quote?
          </h1>
        </div>
        <div className="dialog-body">
          <p style={{ margin: 0 }}>
            {deletingQuote
              ? `Remove "${deletingQuote.text}" from the quotes library? This cannot be undone.`
              : ''}
          </p>
        </div>
        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-secondary"
            autoFocus
            onClick={() =>
              void closeDialogAnimated(deleteQuoteDialogRef.current).then(() =>
                setDeletingQuote(null),
              )
            }
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={deletingQuoteBusy}
            onClick={() => void confirmDeleteQuote()}
          >
            {deletingQuoteBusy ? 'Deleting…' : 'Delete Quote'}
          </button>
        </div>
      </dialog>
    </>
  );
}
