import { useState, type FormEvent } from 'react';
import { BookOpen, Lock } from 'lucide-react';
import { isFirebaseConfigured, loginWithEmail } from '../lib/firebase';

export function LoginView() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await loginWithEmail(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="cr-surface safe-area-pad flex min-h-screen items-center justify-center p-4">
      <div className="cr-card w-full max-w-sm rounded-2xl border p-8 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <div className="cr-btn-primary flex h-11 w-11 items-center justify-center rounded-2xl shadow-xs">
            <BookOpen className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight">Cloud Reader</h1>
            <p className="cr-muted text-xs">私有 Markdown 云端阅读器</p>
          </div>
        </div>

        {!isFirebaseConfigured && (
          <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
            当前环境缺少 <code>VITE_FIREBASE_*</code> 配置，请参考 <code>apps/web/.env.example</code> 完成配置。
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-sm font-medium" htmlFor="email">
              邮箱
            </label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="cr-input w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none transition"
              placeholder="name@example.com"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium" htmlFor="password">
              密码
            </label>
            <input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="cr-input w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none transition"
            />
          </div>

          {error && (
            <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-500">{error}</p>
          )}

          <button
            type="submit"
            disabled={submitting || !isFirebaseConfigured}
            className="cr-btn-primary flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold shadow-xs transition disabled:opacity-50"
          >
            <Lock className="h-4 w-4" />
            {submitting ? '登录中...' : '登录'}
          </button>
        </form>
      </div>
    </div>
  );
}
