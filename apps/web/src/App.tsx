import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { logout, subscribeAuth } from './lib/firebase';
import { LoginView } from './components/LoginView';
import { ShelfView } from './components/ShelfView';
import { ReaderView } from './components/ReaderView';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [activeArchiveId, setActiveArchiveId] = useState<string | null>(() => {
    const param = new URLSearchParams(window.location.search).get('archive');
    return param || null;
  });

  useEffect(() => {
    return subscribeAuth((u) => {
      setUser(u);
      setAuthReady(true);
    });
  }, []);

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        正在初始化...
      </div>
    );
  }

  if (!user) {
    return <LoginView />;
  }

  if (activeArchiveId) {
    return (
      <ReaderView
        archiveId={activeArchiveId}
        onBack={() => setActiveArchiveId(null)}
      />
    );
  }

  return (
    <ShelfView
      userEmail={user.email}
      onLogout={() => void logout()}
      onOpenArchive={(id) => setActiveArchiveId(id)}
    />
  );
}
