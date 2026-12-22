// Use the standard age format. The identity travels separately, never in provider requests.
export async function newKey() {
  return (await import('age-encryption')).generateIdentity();
}

export async function seal(file: File, identity: string) {
  const age = await import('age-encryption');
  const e = new age.Encrypter();
  e.addRecipient(await age.identityToRecipient(identity.trim()));
  const encrypted = await e.encrypt(file.stream());
  const body = await new Response(encrypted as ReadableStream<Uint8Array<ArrayBuffer>>).blob();
  return new File([body], file.name.slice(0, 210) + '.age', { type: 'application/octet-stream' });
}

export async function unseal(file: File, identity: string) {
  const age = await import('age-encryption');
  const d = new age.Decrypter();
  d.addIdentity(identity.trim());
  const stream = await d.decrypt(file.stream());
  const body = await new Response(stream as ReadableStream<Uint8Array<ArrayBuffer>>).blob();
  return new File([body], file.name.replace(/\.age$/i, '') || 'dokumen', {
    type: 'application/octet-stream',
  });
}

export async function zipFolder(files: File[]) {
  const { ZipWriter, BlobWriter, BlobReader } = await import('@zip.js/zip.js');
  const zip = new ZipWriter(new BlobWriter(), { level: 0, useWebWorkers: false });
  for (const f of files) {
    const path = f.webkitRelativePath || f.name;
    if (path.split('/').some((p) => !p || p === '.' || p === '..' || p.includes('\\')))
      throw Error('Nama folder tidak valid.');
    await zip.add(path, new BlobReader(f));
  }
  return new File(
    [await zip.close()],
    (files[0].webkitRelativePath.split('/')[0] || 'folder') + '.zip',
    { type: 'application/zip' },
  );
}
