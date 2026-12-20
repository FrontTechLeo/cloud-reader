import { useState } from 'react';
import { Check, Folder, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  DEFAULT_COLLECTION_ID,
  createCollection,
  deleteCollection,
  updateCollection,
  type Collection,
} from '../lib/api';

interface CollectionManagerModalProps {
  open: boolean;
  collections: Collection[];
  onChanged: (deletedId?: string) => Promise<void> | void;
  onClose: () => void;
}

export function CollectionManagerModal({
  open,
  collections,
  onChanged,
  onClose,
}: CollectionManagerModalProps) {
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleCreate() {
    const name = newName.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createCollection(name, newDesc.trim());
      setNewName('');
      setNewDesc('');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建集合失败');
    } finally {
      setBusy(false);
    }
  }

  function startEdit(c: Collection) {
    setEditingId(c.id);
    setEditName(c.name);
    setEditDesc(c.description || '');
    setError(null);
  }

  async function handleSaveEdit(id: string) {
    const name = editName.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateCollection(id, name, editDesc.trim());
      setEditingId(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新集合失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(c: Collection) {
    if (c.id === DEFAULT_COLLECTION_ID || busy) return;
    if (
      !window.confirm(
        `确定删除集合「${c.name}」吗？集合内的文档包不会丢失，会自动移回「默认」集合。`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await deleteCollection(c.id);
      if (editingId === c.id) setEditingId(null);
      await onChanged(c.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除集合失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="cr-card cr-border flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cr-border flex items-center justify-between border-b px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Folder className="h-4 w-4" style={{ color: 'var(--cr-primary)' }} />
            <span>管理集合</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cr-muted rounded-lg p-1 hover:bg-slate-500/10"
            title="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="cr-border border-b p-4">
          <div className="flex flex-col gap-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={newName}
                maxLength={40}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreate();
                }}
                placeholder="新集合名称（如：Go 学习、项目文档）"
                className="cr-input min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
              />
              <button
                type="button"
                disabled={busy || !newName.trim()}
                onClick={() => void handleCreate()}
                className="cr-btn-primary inline-flex shrink-0 items-center gap-1 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                新建
              </button>
            </div>
            <input
              type="text"
              value={newDesc}
              maxLength={200}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="集合备注（可选）"
              className="cr-input w-full rounded-xl border px-3 py-1.5 text-xs outline-none"
            />
          </div>
          {error && <p className="mt-2 text-xs text-rose-500">{error}</p>}
        </div>

        <ul className="flex-1 space-y-2 overflow-y-auto p-4">
          {collections.map((c) => {
            const isDefault = c.id === DEFAULT_COLLECTION_ID;
            const isEditing = editingId === c.id;
            return (
              <li
                key={c.id}
                className="cr-border rounded-xl border px-3 py-2.5 text-xs"
              >
                {isEditing ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={editName}
                      maxLength={40}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSaveEdit(c.id);
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      className="cr-input w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                    />
                    <input
                      type="text"
                      value={editDesc}
                      maxLength={200}
                      onChange={(e) => setEditDesc(e.target.value)}
                      placeholder="集合备注（可选）"
                      className="cr-input w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="cr-border rounded-lg border px-2.5 py-1 hover:bg-slate-500/10"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={busy || !editName.trim()}
                        onClick={() => void handleSaveEdit(c.id)}
                        className="cr-btn-primary inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold">{c.name}</span>
                        {isDefault && (
                          <span className="cr-badge-temp shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold">
                            内置
                          </span>
                        )}
                      </div>
                      {c.description && (
                        <p className="cr-muted mt-0.5 line-clamp-2 text-[11px]">
                          {c.description}
                        </p>
                      )}
                    </div>
                    {!isDefault && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => startEdit(c)}
                          title="编辑集合"
                          className="cr-muted rounded-lg p-1 hover:bg-slate-500/10"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(c)}
                          title="删除集合"
                          className="cr-muted rounded-lg p-1 hover:bg-rose-500/10 hover:text-rose-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
