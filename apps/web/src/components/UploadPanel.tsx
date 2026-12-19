import { useRef, useState, type DragEvent } from 'react';
import { FolderUp, FileArchive, UploadCloud } from 'lucide-react';
import {
  collectFromDataTransfer,
  collectFromFileList,
  uploadBundle,
  type UploadProgress,
} from '../lib/ingest';
import { formatBytes } from '../lib/paths';

interface UploadPanelProps {
  onUploaded: (archiveId: string) => void;
}

export function UploadPanel({ onUploaded }: UploadPanelProps) {
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);

  const busy = progress !== null && progress.phase !== 'done';

  async function runUpload(
    task: Promise<{
      title: string;
      assets: Awaited<ReturnType<typeof collectFromFileList>>['assets'];
    }>,
  ) {
    setError(null);
    try {
      const { title, assets } = await task;
      const archiveId = await uploadBundle(title, assets, setProgress);
      setTimeout(() => setProgress(null), 800);
      onUploaded(archiveId);
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : '上传失败');
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    void runUpload(collectFromDataTransfer(e.dataTransfer));
  }

  const pct =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.uploadedBytes / progress.totalBytes) * 100))
      : 0;

  return (
    <div className="mb-6">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`rounded-2xl border-2 border-dashed p-6 text-center transition ${
          dragging ? 'cr-badge-pin' : 'cr-card hover:opacity-95'
        }`}
        style={dragging ? { borderColor: 'var(--cr-primary)' } : { borderColor: 'var(--cr-border)' }}
      >
        <div className="cr-badge-pin mx-auto mb-2.5 flex h-11 w-11 items-center justify-center rounded-2xl">
          <UploadCloud className="h-6 w-6" />
        </div>
        <p className="text-sm font-semibold">拖入文件夹、多个 .md 文件或 .zip 压缩包</p>
        <p className="cr-muted mt-1 text-xs">
          自动忽略 .git / node_modules，自动兼容 UTF-8 / GB18030，单包 ≤ 500 文件 / 100 MB
        </p>

        <div className="mt-4 flex flex-wrap justify-center gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => dirInputRef.current?.click()}
            className="cr-btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold shadow-xs transition disabled:opacity-50"
          >
            <FolderUp className="h-4 w-4" />
            选择文件夹
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="cr-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition disabled:opacity-50"
          >
            <FileArchive className="h-4 w-4" />
            选择 .md / .zip
          </button>
        </div>

        <input
          ref={dirInputRef}
          type="file"
          multiple
          hidden
          webkitdirectory=""
          onChange={(e) => {
            if (e.target.files?.length) {
              void runUpload(collectFromFileList(e.target.files));
            }
            e.target.value = '';
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".md,.markdown,.mdx,.zip"
          hidden
          onChange={(e) => {
            if (e.target.files?.length) {
              void runUpload(collectFromFileList(e.target.files));
            }
            e.target.value = '';
          }}
        />

        {progress && (
          <div className="mx-auto mt-4 max-w-md text-left">
            <div className="cr-muted mb-1 flex justify-between text-xs">
              <span>
                {progress.phase === 'preparing' && '正在初始化上传签名...'}
                {progress.phase === 'uploading' &&
                  `上传中 (${progress.completedFiles}/${progress.totalFiles}) ${progress.currentFile ?? ''}`}
                {progress.phase === 'finalizing' && '正在校验并提交文档包...'}
                {progress.phase === 'done' && '上传完成！'}
              </span>
              <span>
                {formatBytes(progress.uploadedBytes)} / {formatBytes(progress.totalBytes)}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-500/20">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${progress.phase === 'done' ? 100 : pct}%`,
                  backgroundColor: 'var(--cr-primary)',
                }}
              />
            </div>
          </div>
        )}

        {error && <p className="mt-3 text-xs text-rose-500">{error}</p>}
      </div>
    </div>
  );
}
