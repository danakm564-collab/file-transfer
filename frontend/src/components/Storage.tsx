import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { VaultSessionSummary } from '../../../shared/types';
import {
  clearRecent,
  download,
  hasStorage,
  historyEvent,
  listLocal,
  readLocal,
  recent,
  removeLocal,
  type LocalEntry,
} from '../services/localVault';
import { formatBytes } from '../services/fileTransfer';
import { newKey, seal, unseal, zipFolder } from '../services/packages';
import { providers, authorize, uploadPersonal, type Provider } from '../services/personal';

export function useAwake(active: boolean) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let stop = false,
      lock: WakeLockSentinel | undefined;
    async function sync() {
      if (document.hidden || stop || (lock && !lock.released)) return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (stop) await next.release();
        else lock = next;
      } catch {
        /* System power settings take precedence. */
      }
    }
    void sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      stop = true;
      document.removeEventListener('visibilitychange', sync);
      void lock?.release();
    };
  }, [active]);
}

export function SendExtras({ send }: { send: (files: File[]) => void }) {
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  return (
    <div className="ps-tools">
      <label className="btn btn-glass btn-sm ps-folder">
        Kirim folder ZIP
        <input
          type="file"
          multiple
          aria-label="Pilih folder"
          ref={(el) => {
            el?.setAttribute('webkitdirectory', '');
          }}
          onChange={async (e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (!files.length) return;
            setMessage('Mengemas folder…');
            try {
              send([await zipFolder(files)]);
              setMessage('');
            } catch {
              setMessage('Folder gagal dikemas.');
            }
          }}
        />
      </label>
      <details>
        <summary>Teks atau tautan</summary>
        <textarea
          placeholder="Tempel teks di sini"
          aria-label="Teks untuk dikirim"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="btn obsidian-btn btn-sm"
          disabled={!text.trim()}
          onClick={() => {
            send([new File([text], 'pesan-' + Date.now() + '.txt', { type: 'text/plain' })]);
            setText('');
          }}
        >
          Kirim teks
        </button>
      </details>
      {message && <span role="status">{message}</span>}
    </div>
  );
}

function PdfPreview({ file }: { file: File }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let stopped = false;
    let task: import('pdfjs-dist').PDFDocumentLoadingTask | undefined;
    async function render() {
      if (file.size > 50 * 1024 * 1024) throw Error();
      const [pdf, worker, data] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        file.arrayBuffer(),
      ]);
      if (stopped) return;
      pdf.GlobalWorkerOptions.workerSrc = worker.default;
      task = pdf.getDocument({ data, maxImageSize: 16000000, enableXfa: false });
      const first = await (await task.promise).getPage(1);
      if (stopped || !canvas.current) return;
      const dims = first.getViewport({ scale: 1 });
      const viewport = first.getViewport({ scale: 1200 / Math.max(dims.height, dims.width) });
      canvas.current.width = viewport.width;
      canvas.current.height = viewport.height;
      await first.render({ canvas: canvas.current, viewport }).promise;
    }
    void render().catch(() => {
      if (!stopped) setError(true);
    });
    return () => {
      stopped = true;
      void task?.destroy();
    };
  }, [file]);
  return error ? (
    <small>Pratinjau tidak tersedia. Batas PDF 50 MiB.</small>
  ) : (
    <canvas ref={canvas} style={{ maxWidth: '100%' }} aria-label="Halaman pertama PDF" />
  );
}

function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    if (file.type === 'text/plain') void file.slice(0, 65536).text().then(setText);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  if (!url) return null;
  if (/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type)) return <img alt={file.name} src={url} />;
  if (file.type.startsWith('video/')) return <video controls src={url} />;
  if (file.type.startsWith('audio/')) return <audio controls src={url} />;
  if (file.type === 'application/pdf') return <PdfPreview file={file} />;
  if (file.type === 'text/plain')
    return (
      <>
        <textarea readOnly aria-label="Teks" value={text} />
        {file.size > 65536 && <small>Cuplikan 64 KiB pertama</small>}
      </>
    );
  return <small>Pratinjau belum tersedia untuk format ini.</small>;
}

export function Library({
  send,
  vault,
}: {
  send?: (files: File[]) => void;
  vault: VaultSessionSummary | null;
}) {
  const [files, setFiles] = useState<LocalEntry[]>([]);
  const [events, setEvents] = useState(recent);
  const [preview, setPreview] = useState<{ id: string; file: File }>();
  const [message, setMessage] = useState('');
  const [secret, setSecret] = useState('');
  const [opened, setOpened] = useState<File>();
  useEffect(() => {
    let generation = 0;
    const update = () => {
      const next = ++generation;
      setEvents(recent());
      void listLocal()
        .then((rows) => {
          if (generation === next) setFiles(rows);
        })
        .catch(() => setMessage('Penyimpanan lokal tidak dapat dibaca.'));
    };
    update();
    window.addEventListener('private-share-change', update);
    window.addEventListener('focus', update);
    return () => {
      generation++;
      window.removeEventListener('private-share-change', update);
      window.removeEventListener('focus', update);
    };
  }, []);
  async function action(entry: LocalEntry, fn: (file: File) => void) {
    try {
      fn(await readLocal(entry));
    } catch {
      setMessage('File tidak tersedia lagi pada perangkat ini.');
    }
  }
  return (
    <details className="ps-panel">
      <summary>Penyimpanan & riwayat · {files.length} file lokal</summary>
      <div className="ps-stack">
        <p className="quiet-copy">
          {hasStorage()
            ? 'Local Vault · ' +
              formatBytes(files.reduce((n, f) => n + f.size, 0)) +
              ' di browser ini. Unduh salinan sebelum menghapus data situs.'
            : 'Browser ini hanya mendukung unduhan sementara. Unduh sebelum menutup halaman.'}
        </p>
        {vault && (
          <p>
            Cloud Vault · {formatBytes(vault.usedBytes)} / {formatBytes(vault.quotaBytes)}
          </p>
        )}
        {files.map((f) => (
          <div key={f.id} className="ps-entry">
            <strong>{f.name}</strong> · {formatBytes(f.size)}
            <div className="ps-actions">
              <button
                onClick={() =>
                  preview?.id === f.id
                    ? setPreview(undefined)
                    : action(f, (file) => setPreview({ id: f.id, file }))
                }
              >
                {preview?.id === f.id ? 'Tutup' : 'Lihat'}
              </button>
              <button onClick={() => action(f, (file) => download(file, f.name))}>Unduh</button>
              {send && (
                <button onClick={() => action(f, (file) => send([file]))}>Kirim ulang</button>
              )}
              <button
                onClick={async () => {
                  if (confirm('Hapus salinan lokal ' + f.name + '?')) {
                    setPreview(undefined);
                    await removeLocal(f.id).catch(() => setMessage('Gagal menghapus file.'));
                  }
                }}
              >
                Hapus lokal
              </button>
            </div>
            {preview?.id === f.id && <Preview key={f.id} file={preview.file} />}
          </div>
        ))}
        <details>
          <summary>Buka file terenkripsi (.age)</summary>
          <div className="ps-stack">
            <input
              aria-label="Kunci dari pengirim"
              type="password"
              autoComplete="off"
              placeholder="Tempel kunci dari pengirim"
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value);
                setOpened(undefined);
              }}
            />
            <input
              type="file"
              accept=".age"
              aria-label="Pilih file age"
              disabled={!secret.trim()}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setOpened(undefined);
                setMessage('Membuka file…');
                try {
                  setOpened(await unseal(file, secret));
                  setMessage('');
                } catch {
                  setMessage('Kunci tidak cocok atau file rusak.');
                }
              }}
            />
            {opened && (
              <button
                className="btn obsidian-btn"
                onClick={() => {
                  download(opened, opened.name);
                  setOpened(undefined);
                  setSecret('');
                }}
              >
                Unduh {opened.name}
              </button>
            )}
          </div>
        </details>
        <details>
          <summary>Kelola file di akun cloud</summary>
          <div className="ps-actions">
            <a target="_blank" rel="noreferrer" href="https://drive.google.com/drive/my-drive">
              Google Drive
            </a>
            <a target="_blank" rel="noreferrer" href="https://onedrive.live.com/">
              OneDrive
            </a>
            <a target="_blank" rel="noreferrer" href="https://www.dropbox.com/home">
              Dropbox
            </a>
          </div>
        </details>
        <details>
          <summary>Riwayat perangkat · {events.length}</summary>
          {events.map((entry, i) => (
            <p className="ps-entry" key={i}>
              {entry.name} · {entry.action} · {formatBytes(entry.size)} ·{' '}
              {new Date(entry.time).toLocaleString('id-ID')}
            </p>
          ))}
          <button className="btn btn-glass btn-sm" onClick={clearRecent}>
            Hapus riwayat
          </button>
        </details>
        {'Notification' in window && (
          <button
            className="btn btn-glass"
            onClick={async () => {
              setMessage(
                (await Notification.requestPermission()) === 'granted'
                  ? 'Notifikasi aktif saat halaman di latar belakang.'
                  : 'Notifikasi belum diizinkan.',
              );
            }}
          >
            Aktifkan notifikasi transfer
          </button>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}

export function KeyControl({ value, update }: { value: string; update: (value: string) => void }) {
  const [msg, setMsg] = useState('');
  if (!value)
    return (
      <button
        className="btn btn-glass"
        onClick={async () => {
          try {
            update(await newKey());
          } catch {
            setMsg('Enkripsi memerlukan browser modern dan HTTPS.');
          }
        }}
      >
        {msg || 'Buat kunci enkripsi'}
      </button>
    );
  return (
    <div className="ps-stack">
      <p className="quiet-copy">
        Kirim kunci lewat kanal terpisah. Simpan sebelum berganti mode atau menutup halaman. Nama
        file tetap terlihat.
      </p>
      <input
        readOnly
        aria-label="Kunci rahasia"
        type="password"
        value={value}
        onFocus={(e) => e.target.select()}
      />
      <button
        className="btn btn-glass"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setMsg('Kunci disalin');
          } catch {
            download(new Blob([value]), 'kunci-private-share.txt');
            setMsg('Kunci diunduh');
          }
        }}
      >
        {msg || 'Salin kunci'}
      </button>
    </div>
  );
}

export function Personal({ tabs }: { tabs: ReactNode }) {
  const [provider, choose] = useState<Provider>('Google Drive');
  const [token, setToken] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [file, setFile] = useState<File>();
  const [link, setLink] = useState('');
  const [links, setLinks] = useState<{ name: string; link: string; provider: Provider }[]>([]);
  useAwake(busy);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setMsg('');
    try {
      await task();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Gagal memproses file.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="split-deck">
      <div className="glass-card">
        {tabs}
        <h2 className="hero-display">
          Personal<span className="hero-display-muted">Cloud</span>
        </h2>
        <div className="ps-stack">
          <select
            aria-label="Pilih akun cloud"
            value={provider}
            disabled={busy}
            onChange={(e) => {
              choose(e.target.value as Provider);
              setToken('');
              setLink('');
              setMsg('');
            }}
          >
            {Object.keys(providers).map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          {providers[provider] ? (
            <button
              disabled={busy}
              className="btn obsidian-btn"
              onClick={() =>
                token ? setToken('') : run(async () => setToken(await authorize(provider)))
              }
            >
              {token ? 'Putuskan akun' : 'Hubungkan ' + provider}
            </button>
          ) : (
            <p className="quiet-copy">
              Login {provider} belum tersedia. Unduh file terenkripsi lalu unggah sendiri ke akunmu.
            </p>
          )}
        </div>
      </div>
      <section className="porcelain-slate">
        <h3 className="section-heading">Bagikan salinan terenkripsi</h3>
        <KeyControl key={key ? 'ready' : 'new'} value={key} update={setKey} />
        <div className="ps-stack">
          <input
            aria-label="File untuk Personal Cloud"
            disabled={!key || busy}
            type="file"
            onChange={(e) => {
              const raw = e.target.files?.[0];
              e.target.value = '';
              if (!raw) return;
              setFile(undefined);
              setLink('');
              void run(async () => setFile(await seal(raw, key)));
            }}
          />
          {file && (
            <>
              <p>
                {file.name} · {formatBytes(file.size)}
              </p>
              <button className="btn btn-glass" onClick={() => download(file, file.name)}>
                Unduh salinan terenkripsi
              </button>
              {token && !link && (
                <>
                  <p className="quiet-copy">
                    Siapa pun dengan tautan bisa mengunduh file terenkripsi. Kelola akses dan hapus
                    file di {provider}.
                  </p>
                  <button
                    disabled={busy}
                    className="btn obsidian-btn"
                    onClick={() =>
                      run(async () => {
                        const url = await uploadPersonal(provider, token, file);
                        setLink(url);
                        setLinks((prev) => [{ name: file.name, provider, link: url }, ...prev]);
                        historyEvent(file.name, file.size, provider);
                      })
                    }
                  >
                    Unggah & buat tautan
                  </button>
                </>
              )}
            </>
          )}
          {link && (
            <>
              <input
                aria-label="Tautan berbagi"
                readOnly
                value={link}
                onFocus={(e) => e.target.select()}
              />
              <button
                className="btn btn-glass"
                onClick={() =>
                  navigator.clipboard
                    .writeText(link)
                    .then(() => setMsg('Tautan disalin'))
                    .catch(() => setMsg('Salin tautan dari kotak di atas.'))
                }
              >
                Salin tautan
              </button>
            </>
          )}
          <p role="status">{busy ? 'Memproses…' : msg}</p>
        </div>
        {!!links.length && (
          <details className="ps-stack">
            <summary>Tautan sesi ini · {links.length}</summary>
            {links.map((l) => (
              <a key={l.link} href={l.link} target="_blank" rel="noreferrer">
                {l.provider} · {l.name}
              </a>
            ))}
          </details>
        )}
        <p className="quiet-copy">
          Penerima bisa membuka file .age di Penyimpanan & riwayat tanpa akun Private Share.
        </p>
      </section>
    </main>
  );
}
