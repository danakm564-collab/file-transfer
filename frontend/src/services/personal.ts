export const providers = {
  'Google Drive': import.meta.env.VITE_GOOGLE_CLIENT_ID,
  OneDrive: import.meta.env.VITE_MICROSOFT_CLIENT_ID,
  Dropbox: import.meta.env.VITE_DROPBOX_APP_KEY,
} as const;
export type Provider = keyof typeof providers;

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}
const ms = 'https://login.microsoftonline.com/common/oauth2/v2.0/';
const callback = location.origin + '/oauth.html';

// A popup preserves running WebRTC sessions. Never put secrets in Vite configuration.
export async function authorize(provider: Provider): Promise<string> {
  const id = providers[provider];
  if (!id) throw Error('Penyedia ini belum dikonfigurasi.');
  const state = crypto.randomUUID();
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const popup = window.open('about:blank', '_blank', 'popup,width=480,height=650');
  if (!popup) throw Error('Izinkan jendela pop-up untuk login.');
  const microsoft = provider === 'OneDrive';
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  );
  const query = new URLSearchParams({
    client_id: id,
    redirect_uri: callback,
    response_type: 'code',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: microsoft ? 'Files.ReadWrite' : 'files.content.write sharing.write',
  });
  const auth = microsoft ? ms + 'authorize' : 'https://www.dropbox.com/oauth2/authorize';
  const reply = await new Promise<{ token?: string; code?: string }>((resolve, reject) => {
    const stop = () => {
      window.removeEventListener('message', receive);
      clearInterval(timer);
    };
    const fail = () => {
      stop();
      reject(Error('Login dibatalkan atau izin ditolak.'));
    };
    const receive = (event: MessageEvent) => {
      if (
        event.origin !== location.origin ||
        event.source !== popup ||
        event.data?.channel !== 'ps-login' ||
        event.data.state !== state
      )
        return;
      if (event.data.error) return fail();
      stop();
      resolve(event.data);
    };
    const timer = setInterval(() => {
      if (popup.closed) fail();
    }, 1000);
    window.addEventListener('message', receive);
    popup.location.href =
      provider === 'Google Drive'
        ? callback + '?' + new URLSearchParams({ state, google: id })
        : auth + '?' + query;
  });
  if (provider === 'Google Drive' && reply.token) return reply.token;
  if (!reply.code || provider === 'Google Drive') throw Error('Login belum berhasil.');
  const result = await fetch(microsoft ? ms + 'token' : 'https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({
      code: reply.code,
      client_id: id,
      grant_type: 'authorization_code',
      redirect_uri: callback,
      code_verifier: verifier,
    }),
  });
  if (result.ok) {
    const { access_token } = await result.json();
    if (access_token) return access_token;
  }
  throw Error('Izin akses gagal. Hubungkan akun kembali.');
}

export async function uploadPersonal(provider: Provider, token: string, file: File) {
  const request = async (
    url: string,
    body: BodyInit,
    headers: Record<string, string> = {},
    method = 'POST',
  ) => {
    const result = await fetch(url, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...headers },
      body,
      redirect: 'error',
    });
    if (!result.ok)
      throw Error(
        provider +
          ' menolak permintaan (' +
          result.status +
          '). Periksa izin, kuota, atau login ulang.',
      );
    return result.status === 204 ? {} : result.json();
  };
  const json = { 'Content-Type': 'application/json' };
  const name = 'PrivateShare-' + crypto.randomUUID() + '-' + file.name.slice(-160);
  let link: string;
  if (provider === 'Google Drive') {
    const boundary = crypto.randomUUID();
    const sep = '\r\n';
    const body = new Blob([
      '--' + boundary,
      sep,
      'Content-Type: application/json; charset=UTF-8',
      sep,
      sep,
      JSON.stringify({ name }),
      sep,
      '--' + boundary,
      sep,
      'Content-Type: application/octet-stream',
      sep,
      sep,
      file,
      sep,
      '--' + boundary + '--',
      sep,
    ]);
    const data = await request(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',
      body,
      { 'Content-Type': 'multipart/related; boundary=' + boundary },
    );
    await request(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(data.id) + '/permissions',
      JSON.stringify({ type: 'anyone', role: 'reader', allowFileDiscovery: false }),
      json,
    );
    link = data.webViewLink;
  } else if (provider === 'OneDrive') {
    if (file.size > 250000000) throw Error('Unggahan OneDrive ini dibatasi 250 MB per file.');
    const base = 'https://graph.microsoft.com/v1.0/me/drive/';
    const data = await request(
      base + 'root:/' + encodeURIComponent(name) + ':/content',
      file,
      { 'Content-Type': 'application/octet-stream' },
      'PUT',
    );
    const result = await request(
      base + 'items/' + encodeURIComponent(data.id) + '/createLink',
      JSON.stringify({ type: 'view', scope: 'anonymous' }),
      json,
    );
    link = result.link.webUrl;
  } else {
    if (file.size > 150000000) throw Error('Unggahan Dropbox ini dibatasi 150 MB per file.');
    const arg = JSON.stringify({ path: '/' + name, mode: 'add', autorename: true }).replace(
      /[^\x20-\x7e]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
    );
    const data = await request('https://content.dropboxapi.com/2/files/upload', file, {
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': arg,
    });
    const result = await request(
      'https://api.dropboxapi.com/2/sharing/create_shared_link_with_settings',
      JSON.stringify({ path: data.path_display }),
      json,
    );
    link = result.url;
  }
  if (!link || new URL(link).protocol !== 'https:')
    throw Error('Tautan tidak tersedia. Periksa file di akunmu.');
  return link;
}
