import { useSyncExternalStore } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export interface PwaInstallState {
  standalone: boolean;
  canInstallPrompt: boolean;
  isIos: boolean;
  isSecureContext: boolean;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let initialized = false;
const listeners = new Set<() => void>();

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
}

function detectIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

function detectSecureContext(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname;
  return window.isSecureContext || host === 'localhost' || host === '127.0.0.1';
}

function createSnapshot(): PwaInstallState {
  return {
    standalone: detectStandalone(),
    canInstallPrompt: deferredPrompt !== null,
    isIos: detectIos(),
    isSecureContext: detectSecureContext(),
  };
}

let snapshot: PwaInstallState = createSnapshot();

function notifyListeners(): void {
  snapshot = createSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

export function initPwaInstallTracking(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const mq = window.matchMedia('(display-mode: standalone)');
  mq.addEventListener('change', notifyListeners);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notifyListeners();
  });

  notifyListeners();
}

export async function triggerPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable';
  const promptEvent = deferredPrompt;
  await promptEvent.prompt();
  const choice = await promptEvent.userChoice;
  if (choice.outcome === 'accepted') {
    deferredPrompt = null;
    notifyListeners();
  }
  return choice.outcome;
}

function subscribe(listener: () => void): () => void {
  initPwaInstallTracking();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): PwaInstallState {
  return snapshot;
}

export function usePwaInstall(): PwaInstallState & {
  triggerInstall: typeof triggerPwaInstall;
} {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    ...state,
    triggerInstall: triggerPwaInstall,
  };
}
