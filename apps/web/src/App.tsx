import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { getCachedSessionHint, logout, subscribeAuth } from './lib/firebase';
import { prewarmApi } from './lib/api';
import {
  applyThemeToDocument,
  loadReaderSettings,
  saveReaderSettings,
  type ReaderSettings,
} from './lib/theme';
import { LoginView } from './components/LoginView';
import { ShelfView } from './components/ShelfView';

const ReaderView = lazy(() =>
  import('./components/ReaderView').then((m) => ({ default: m.ReaderView })),
);

function readRouteParams(): { archiveId: string | null; file: string | null } {
  const params = new URLSearchParams(window.location.search);
  return {
    archiveId: params.get('archive') || null,
    file: params.get('file') || null,
  };
}

export function App() {
  const [cachedHint, setCachedHint] = useState(() => getCachedSessionHint());
  const [user, setUser] = useState<User | null>(null);
  const [authResolved, setAuthResolved] = useState(false);
  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());
  const [route, setRoute] = useState(() => readRouteParams());
  const activeArchiveId = route.archiveId;
  const activeArchiveIdRef = useRef<string | null>(activeArchiveId);
  const backHandlerRef = useRef<(() => boolean) | null>(null);
  const navigatingBackRef = useRef(false);

  useEffect(() => {
    activeArchiveIdRef.current = activeArchiveId;
  }, [activeArchiveId]);

  useEffect(() => {
    applyThemeToDocument(settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    prewarmApi();
    return subscribeAuth((u) => {
      setUser(u);
      setCachedHint(u ? { email: u.email } : null);
      setAuthResolved(true);
    });
  }, []);

  const registerBackHandler = useCallback((handler: (() => boolean) | null) => {
    backHandlerRef.current = handler;
  }, []);

  const handleOpenArchive = useCallback((id: string) => {
    navigatingBackRef.current = false;
    const url = new URL(window.location.href);
    if (url.searchParams.get('archive') !== id) {
      url.searchParams.set('archive', id);
      url.searchParams.delete('file');
      window.history.pushState({ archiveId: id }, '', url.toString());
    }
    setRoute({ archiveId: id, file: null });
  }, []);

  const handleFileChange = useCallback((filePath: string) => {
    const curId = activeArchiveIdRef.current;
    if (!curId || !filePath) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('archive') === curId && url.searchParams.get('file') === filePath) {
      return;
    }
    url.searchParams.set('archive', curId);
    url.searchParams.set('file', filePath);
    window.history.replaceState(window.history.state, '', url.toString());
  }, []);

  const handleBack = useCallback(() => {
    if (navigatingBackRef.current) return;
    const state = window.history.state as { archiveId?: string } | null;
    if (state?.archiveId) {
      navigatingBackRef.current = true;
      window.history.back();
      return;
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has('archive') || url.searchParams.has('file')) {
      url.searchParams.delete('archive');
      url.searchParams.delete('file');
      window.history.replaceState(null, '', url.toString());
    }
    setRoute({ archiveId: null, file: null });
  }, []);

  // Sync browser/PWA history (edge-swipe back, back button) with active archive state.
  useEffect(() => {
    function onPopState() {
      navigatingBackRef.current = false;
      setRoute(readRouteParams());
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Handle Android system edge-swipe / hardware back gesture via Capacitor App plugin.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let disposed = false;
    let removeHandle: { remove: () => Promise<void> } | null = null;
    CapacitorApp.addListener('backButton', () => {
      if (backHandlerRef.current?.()) {
        return;
      }
      if (activeArchiveIdRef.current) {
        handleBack();
        return;
      }
      void CapacitorApp.exitApp();
    }).then((handle) => {
      if (disposed) {
        void handle.remove();
      } else {
        removeHandle = handle;
      }
    });
    return () => {
      disposed = true;
      if (removeHandle) {
        void removeHandle.remove();
      }
    };
  }, [handleBack]);

  function handleChangeSettings(next: ReaderSettings) {
    setSettings(next);
    saveReaderSettings(next);
  }

  // Zero-blocking boot: show cached shelf or login immediately while Firebase verifies session silently.
  const isSignedIn = authResolved ? Boolean(user) : Boolean(cachedHint);
  const displayEmail = user?.email ?? cachedHint?.email ?? null;

  if (!isSignedIn) {
    return <LoginView />;
  }

  if (activeArchiveId) {
    return (
      <Suspense
        fallback={
          <div className="cr-reader-surface cr-muted flex min-h-screen items-center justify-center text-sm">
            正在打开阅读器...
          </div>
        }
      >
        <ReaderView
          archiveId={activeArchiveId}
          initialFile={route.file}
          onFileChange={handleFileChange}
          settings={settings}
          onChangeSettings={handleChangeSettings}
          onBack={handleBack}
          onRegisterBackHandler={registerBackHandler}
        />
      </Suspense>
    );
  }

  return (
    <ShelfView
      userEmail={displayEmail}
      settings={settings}
      onChangeSettings={handleChangeSettings}
      onLogout={() => {
        setCachedHint(null);
        if (window.location.search.includes('archive=') || window.location.search.includes('file=')) {
          const url = new URL(window.location.href);
          url.searchParams.delete('archive');
          url.searchParams.delete('file');
          window.history.replaceState(null, '', url.toString());
        }
        setRoute({ archiveId: null, file: null });
        void logout();
      }}
      onOpenArchive={handleOpenArchive}
      onRegisterBackHandler={registerBackHandler}
    />
  );
}
