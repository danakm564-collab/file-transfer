export type LocalEntry = {
  id: string;
  name: string;
  type: string;
  size: number;
  time: number;
};

export const hasStorage = () =>
  typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory;
const localRoot = async () =>
  (await navigator.storage.getDirectory()).getDirectoryHandle('private-share-v1', { create: true });
export const changed = () => window.dispatchEvent(new Event('private-share-change'));

export async function listLocal() {
  if (!hasStorage()) return [];
  const root = await localRoot();
  const files: LocalEntry[] = [];
  for await (const name of root.keys()) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    try {
      const file = await (await root.getFileHandle(name)).getFile();
      const entry: LocalEntry = JSON.parse(await file.text());
      if (entry.id + '.json' === name) files.push(entry);
    } catch {
      /* A concurrent delete or unfinished commit is not a readable file. */
    }
  }
  return files.sort((a, b) => b.time - a.time);
}
export async function readLocal(entry: LocalEntry) {
  const file = await (await (await localRoot()).getFileHandle(entry.id)).getFile();
  return new File([file], entry.name, { type: entry.type });
}
export async function removeLocal(id: string) {
  const root = await localRoot();
  for (const name of [id, id + '.json'])
    await root.removeEntry(name).catch((e) => {
      if (e.name !== 'NotFoundError') throw e;
    });
  changed();
}

// Files are visible only after both streams have closed. Never use a peer's filename as a path.
export class LocalWriter {
  private id = crypto.randomUUID();
  private stream?: FileSystemWritableFileStream;
  private pending = Promise.resolve();
  private failed = false;
  private cancelled = false;
  private done = false;
  private bytes = 0;
  constructor(
    private info: { name: string; mimeType: string; size: number },
    private onFailure: () => void,
  ) {}
  write(data: Blob, flushed?: () => void) {
    this.pending = this.pending
      .then(async () => {
        if (this.failed || this.cancelled) return;
        if (!this.stream) {
          const root = await localRoot();
          this.stream = await (
            await root.getFileHandle(this.id, { create: true })
          ).createWritable();
        }
        await this.stream.write(data);
        this.bytes += data.size;
        flushed?.();
      })
      .catch(() => {
        this.failed = true;
        if (!this.cancelled) this.onFailure();
        this.abort();
      });
  }
  abort() {
    if (this.done || this.cancelled) return;
    this.cancelled = true;
    void this.pending
      .then(async () => {
        await this.stream?.abort().catch(() => {});
        await removeLocal(this.id);
      })
      .catch(() => {});
  }
  async finish(last: Blob) {
    this.write(last);
    await this.pending;
    if (this.cancelled || this.failed || this.bytes !== this.info.size)
      throw Error('File belum lengkap.');
    await this.stream!.close();
    const entry: LocalEntry = {
      id: this.id,
      name: this.info.name,
      type: this.info.mimeType,
      size: this.bytes,
      time: Date.now(),
    };
    const file = await readLocal(entry);
    if (file.size !== this.bytes || this.cancelled) throw Error('Ukuran file tidak sesuai.');
    const meta = await (
      await (await localRoot()).getFileHandle(this.id + '.json', { create: true })
    ).createWritable();
    await meta.write(JSON.stringify(entry));
    await meta.close();
    if (this.cancelled) {
      await removeLocal(this.id);
      throw Error('Transfer dibatalkan.');
    }
    this.done = true;
    changed();
    return file;
  }
}
export type Activity = { name: string; time: number; action: string; size: number };
const key = 'ps.recent.v1';
export function recent(): Activity[] {
  try {
    return JSON.parse(localStorage.getItem(key) || '[]');
  } catch {
    return [];
  }
}
export function historyEvent(name: string, size: number, action: string) {
  try {
    localStorage.setItem(
      key,
      JSON.stringify([{ name, size, action, time: Date.now() }, ...recent()].slice(0, 80)),
    );
    changed();
  } catch {
    /* Private browsing */
  }
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const title = 'Private Share · ' + action;
    void navigator.serviceWorker
      ?.getRegistration()
      .then(async (reg) => {
        if (reg) await reg.showNotification(title);
        else new Notification(title);
      })
      .catch(() => {});
  }
}
export function clearRecent() {
  localStorage.removeItem(key);
  changed();
}
export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
