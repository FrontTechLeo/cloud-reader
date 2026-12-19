import { lazy, Suspense, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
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

export function App() {
  const [cachedHint, setCachedHint] = useState(() => getCachedSessionHint());
  const [user, setUser] = useState<User | null>(null);
  const [authResolved, setAuthResolved] = useState(false);
  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());
  const [activeArchiveId, setActiveArchiveId] = useState<string | null>(() => {
    const param = new URLSearchParams(window.location.search).get('archive');
    return param || null;
  });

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
          settings={settings}
          onChangeSettings={handleChangeSettings}
          onBack={() => setActiveArchiveId(null)}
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
        void logout();
      }}
      onOpenArchive={(id) => setActiveArchiveId(id)}
    />
  );
}
