import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const exec = promisify(execFile);
const SITE = 'https://private-share.cure.my.id';
const API = 'https://file-transfer-74zw.onrender.com';
const MAX_BODY = 1024 * 1024;
const SHA = /^[0-9a-f]{40}$/i;
const RELEASE_HEADER = 'x-private-share-release';

// All endpoints are checked by separate Actions matrix jobs. No check depends
// on a successful response from another service.
export const endpoints = Object.freeze({
  'frontend-home': { url: SITE + '/', kind: 'home', timeoutMs: 30_000 },
  'backend-health': { url: API + '/api/health', kind: 'health', origin: SITE, timeoutMs: 90_000 },
  'frontend-oauth': { url: SITE + '/oauth.html', kind: 'oauth', timeoutMs: 30_000 },
  'backend-config': { url: API + '/api/config', kind: 'config', origin: SITE, timeoutMs: 90_000 },
  'frontend-version': { url: SITE + '/release.json', kind: 'version', timeoutMs: 30_000 },
  'backend-version': { url: API + '/api/version', kind: 'version', origin: SITE, timeoutMs: 90_000 },
  'backend-readiness': { url: API + '/api/ready', kind: 'readiness', origin: SITE, timeoutMs: 90_000 },
});

const safeNonnegative = (value) => Number.isFinite(value) && value >= 0 ? value : null;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const positiveNumber = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const nonemptyString = (value) => typeof value === 'string' && value.trim().length > 0;

function validIceServer(value) {
  if (!isObject(value)) return false;
  const urls = typeof value.urls === 'string' ? [value.urls] : value.urls;
  if (!Array.isArray(urls) || urls.length === 0) return false;
  const validUrl = (url) => {
    if (typeof url !== 'string') return false;
    // STUN/TURN URIs: host (including bracketed IPv6), optional port and transport.
    const match = /^(stuns?|turns?):(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?(?:\?transport=(?:udp|tcp))?$/i.exec(url);
    return !!match && (!match[2] || (Number(match[2]) >= 1 && Number(match[2]) <= 65535));
  };
  if (!urls.every(validUrl)) return false;
  if (value.username !== undefined && typeof value.username !== 'string') return false;
  if (value.credential !== undefined && typeof value.credential !== 'string') return false;
  return !urls.some(url => /^turns?:/i.test(url)) ||
    (nonemptyString(value.username) && nonemptyString(value.credential));
}

function htmlSha(body) {
  const matches = [...body.matchAll(/<meta\s+name="private-share-release"\s+content="([^"]*)"\s*\/?>/gi)];
  return matches.length === 1 ? matches[0][1] : null;
}

function releaseMismatch(value, expectedSha) {
  if (typeof value !== 'string' || !SHA.test(value)) return 'sha-unavailable';
  return value.toLowerCase() === expectedSha.toLowerCase() ? null : 'sha-mismatch';
}


export function retryAfterMs(header, now = Date.now()) {
  if (typeof header !== 'string') return 0;
  const value = header.trim();
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isFinite(seconds) ? seconds * 1000 : Infinity;
  }
  // Retry-After HTTP-date (not a free-form number).
  if (!/^[A-Za-z]{3},/.test(value)) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : 0;
}

function headerValue(headers, name) {
  // Curl may include a proxy CONNECT response or an informational response;
  // only inspect the final header block. Never print the raw headers.
  const blocks = headers.trim().split(/\r?\n\r?\n/);
  const block = blocks.at(-1) ?? '';
  const prefix = name.toLowerCase() + ':';
  const matches = block.split(/\r?\n/).filter((line) => line.toLowerCase().startsWith(prefix));
  // Duplicate headers are ambiguous (particularly ACAO) and must not pass.
  return matches.length === 1 ? matches[0].slice(prefix.length).trim() : '';
}

export async function request(url, timeoutMs, { allowLocalHttp = false, origin } = {}) {
  const parsed = new URL(url);
  // The HTTP exception exists solely for loopback regression tests.
  const local = allowLocalHttp && parsed.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !local) throw new Error('HTTPS required');

  const dir = await mkdtemp(join(tmpdir(), 'private-share-check-'));
  const bodyPath = join(dir, 'body');
  const headersPath = join(dir, 'headers');
  let output = '';
  let curlExit = 0;
  try {
    try {
      const result = await exec('curl', [
        '--disable', '--silent', '--show-error',
        '--proto', local ? '=http' : '=https',
        '--connect-timeout', String(Math.min(10, timeoutMs / 1000)),
        '--max-time', String(timeoutMs / 1000),
        '--max-filesize', String(MAX_BODY),
        '--header', 'Cache-Control: no-cache',
        ...(origin ? ['--header', 'Origin: ' + origin] : []),
        '--output', bodyPath, '--dump-header', headersPath,
        '--write-out', '%{http_code}|%{time_namelookup}|%{time_connect}|%{time_appconnect}|%{time_starttransfer}|%{time_total}',
        parsed.href,
      ], { timeout: timeoutMs + 2000, maxBuffer: 16_384 });
      output = result.stdout;
    } catch (error) {
      output = typeof error.stdout === 'string' ? error.stdout : '';
      curlExit = typeof error.code === 'number' ? error.code : error.killed ? 28 : -1;
    }
    const [status, dns, connect, tls, ttfb, total] = output.trim().split('|')
      .map((value) => value === '' ? NaN : Number(value));
    const headers = await readFile(headersPath, 'utf8').catch(() => '');
    // Do not read any body from a failed transport. Only retain up to MAX_BODY.
    const body = curlExit === 0 ? await readFile(bodyPath, 'utf8').catch(() => '') : '';
    return {
      curlExit, status: safeNonnegative(status) ?? 0,
      contentType: headerValue(headers, 'content-type'),
      retryAfter: headerValue(headers, 'retry-after'),
      releaseSha: headerValue(headers, RELEASE_HEADER),
      allowOrigin: headerValue(headers, 'access-control-allow-origin'),
      body: body.length <= MAX_BODY ? body : '',
      timing: { dns, connect, tls, ttfb, total },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function classify(spec, result, expectedSha) {
  const { curlExit, status, body, contentType = '' } = result;
  const fail = (reason, retryable = true) => ({ ok: false, reason, retryable });
  if (curlExit !== 0) {
    if ([5, 6].includes(curlExit)) return fail('dns');
    if (curlExit === 7) return fail('connect');
    if (curlExit === 28) return fail('timeout');
    if ([35, 51, 58, 59, 60, 64, 66, 77, 80, 82, 83, 90, 91].includes(curlExit)) return fail('tls', false);
    if (curlExit === 63) return fail('response-too-large', false);
    if (curlExit === -1) return fail('curl-unavailable', false);
    return fail('transport');
  }
  if (status === 429) return fail('rate-limit');
  // A 503 explicitly emitted by the target readiness endpoint carries an
  // origin response release header and a small, non-secret diagnostic.
  // Other 503 responses remain ordinary gateway failures.
  if (spec.kind === 'readiness' && status === 503 &&
      !releaseMismatch(result.releaseSha, expectedSha) &&
      [spec.origin, '*'].includes(result.allowOrigin) &&
      /^application\/json(?:\s*;|$)/i.test(contentType)) {
    try {
      const value = JSON.parse(body);
      if (value.status === 'not-ready') {
        const database = value.database === 'unavailable';
        const storage = value.objectStorage === 'unavailable';
        if (database && storage) return fail('readiness-database-and-storage');
        if (database && value.objectStorage === 'ok') return fail('readiness-database');
        if (storage && value.database === 'ok') return fail('readiness-storage');
      }
    } catch { /* no raw response or exception in logs */ }
  }
  if (status === 502 || status === 503 || status === 504) return fail('gateway-unavailable');
  if (status >= 500) return fail('http-server-error');
  if (status >= 300 && status < 400) return fail('unexpected-redirect', false);
  if (status === 401 || status === 403) return fail('http-auth-or-protection', false);
  if (status !== 200) return fail('unexpected-http-status', [404, 408, 425].includes(status));
  if (spec.kind === 'home' || spec.kind === 'oauth') {
    const marker = spec.kind === 'home' ? 'Private Share' : 'ps-login';
    if (!body.includes(marker) || !/^text\/html(?:\s*;|$)/i.test(contentType)) return fail('html-contract');
    const mismatch = releaseMismatch(htmlSha(body), expectedSha);
    return mismatch ? fail(mismatch) : { ok: true, reason: 'ok' };
  }
  // API endpoint metadata belongs to the response itself, not to an
  // independently sampled version endpoint. Require CORS for the actual
  // browser origin (wildcard is valid for this non-credentialed fetch).
  if (spec.origin) {
    const mismatch = releaseMismatch(result.releaseSha, expectedSha);
    if (mismatch) return fail(mismatch);
    if (![spec.origin, '*'].includes(result.allowOrigin)) return fail('cors-contract');
  }
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return fail('json-content-type');
  let value;
  try { value = JSON.parse(body); } catch { return fail('invalid-json'); }
  if (!isObject(value)) return fail('json-contract');
  if (spec.kind === 'health') {
    return value.status === 'ok' && value.cloudVaultEnabled === true &&
      value.p2pSignaling === 'ephemeral-memory-only'
      ? { ok: true, reason: 'ok' } : fail('health-contract');
  }
  if (spec.kind === 'config') {
    const vault = value.cloudVault;
    return isObject(vault) && vault.enabled === true && vault.supportsRetention === true &&
      positiveNumber(vault.retentionHours) && positiveInteger(vault.quotaBytes) &&
      positiveInteger(value.sessionTtlMs) && value.maxCodeLength === 6 &&
      Array.isArray(value.iceServers) && value.iceServers.length > 0 && value.iceServers.every(validIceServer)
      ? { ok: true, reason: 'ok' } : fail('config-contract');
  }
  if (spec.kind === 'readiness') {
    return value.status === 'ready' && value.database === 'ok' && value.objectStorage === 'ok'
      ? { ok: true, reason: 'ok' } : fail('readiness-contract');
  }
  if (spec.kind === 'version') {
    const mismatch = releaseMismatch(value.releaseSha, expectedSha);
    return mismatch ? fail(mismatch) : { ok: true, reason: 'ok' };
  }
  return fail('unknown-check', false);
}

// Timing values are cumulative from curl. Zero may also mean connection
// reuse/proxy/insufficient metrics, so phase labels are only diagnostic hints.
export function timeoutPhase(timing = {}) {
  if (timing.ttfb > 0) return 'response-body';
  if (timing.tls > 0) return 'response-headers';
  if (timing.connect > 0) return 'tls-or-response';
  if (timing.dns > 0) return 'connection';
  return 'dns-or-connection-or-unknown';
}

export async function runCheck(spec, expectedSha, options = {}) {
  if (typeof expectedSha !== 'string' || !SHA.test(expectedSha)) throw new Error('Expected a full Git SHA');
  const {
    probe = request, wait = sleep, now = () => performance.now(), wallNow = Date.now, random = Math.random,
    report = () => {}, maxAttempts = 60, budgetMs = 540_000,
  } = options;
  const start = now();
  const deadline = start + budgetMs;
  const url = new URL(spec.url);
  // Cache busting helps fetch the current asset; version JSON itself is the proof.
  url.searchParams.set('release', expectedSha);
  let last = { ok: false, reason: 'budget-exhausted' };
  let attempts = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const timeout = Math.min(spec.timeoutMs, remaining);
    let result;
    let verdict;
    try {
      result = await probe(url.href, timeout, { origin: spec.origin });
      verdict = now() > deadline
        ? { ok: false, reason: 'deadline-exceeded', retryable: false }
        : classify(spec, result, expectedSha);
    } catch {
      result = { status: 0, curlExit: -1 };
      verdict = { ok: false, reason: 'probe-internal', retryable: false };
    }
    attempts = attempt;
    // Whitelist only diagnostic fields. Never record bodies, headers, stderr,
    // ICE credentials, database stats, URLs with tokens, or other response data.
    const timing = Object.fromEntries(['dns', 'connect', 'tls', 'ttfb', 'total']
      .map((key) => [key, safeNonnegative(result.timing?.[key])]));
    const phase = verdict.reason === 'timeout' ? timeoutPhase(timing) : null;
    last = { ...verdict, status: result.status, curlExit: result.curlExit, timing, phase };
    const canRetry = !verdict.ok && verdict.retryable && attempt < maxAttempts;
    // A small paced lower bound prevents rapid 404/429/old-SHA results
    // exhausting the attempt safety cap before the deployment deadline.
    const backoff = Math.min(30_000, 10_000 * 2 ** (attempt - 1)) + Math.floor(random() * 1000);
    const delay = canRetry ? Math.max(backoff, retryAfterMs(result.retryAfter, wallNow())) : 0;
    // Never retry earlier than Retry-After; if it exceeds the budget, fail now.
    const willRetry = canRetry && delay < deadline - now();
    const stopReason = verdict.ok ? 'pass' : !verdict.retryable ? 'terminal' :
      attempt === maxAttempts ? 'attempt-limit' : willRetry ? null : 'retry-budget';
    report({ ...last, attempt, maxAttempts, retryDelayMs: willRetry ? delay : null, stopReason });
    if (!willRetry) {
      last = { ...last, stopReason };
      break;
    }
    await wait(delay);
  }
  return { ...last, attempts, elapsedMs: now() - start };
}

function formatTiming(value) {
  return Number.isFinite(value) ? value.toFixed(3) + 's' : 'n/a';
}

async function main() {
  const name = process.argv[2];
  const expectedSha = process.env.GITHUB_SHA;
  const finalSnapshot = process.argv[3] === '--final-version';
  if (!Object.hasOwn(endpoints, name) || !expectedSha || !SHA.test(expectedSha) ||
      (process.argv[3] && (!finalSnapshot || endpoints[name].kind !== 'version'))) {
    console.error('Pass a known endpoint name and a full GITHUB_SHA.');
    process.exitCode = 2;
    return;
  }
  const result = await runCheck(endpoints[name], expectedSha, {
    // One final snapshot after successful endpoint checks; no waiting for
    // an obsolete release to reappear if the alias changed during the run.
    ...(finalSnapshot ? { maxAttempts: 1, budgetMs: 100_000 } : {}),
    report: (row) => console.log(
      name + ' attempt=' + row.attempt + '/' + row.maxAttempts +
      ' result=' + row.reason + ' http=' + row.status + ' curl=' + row.curlExit +
      ' dns=' + formatTiming(row.timing.dns) + ' connect=' + formatTiming(row.timing.connect) +
      ' tls=' + formatTiming(row.timing.tls) + ' ttfb=' + formatTiming(row.timing.ttfb) +
      ' total=' + formatTiming(row.timing.total) +
      ' phase=' + (row.phase ?? 'n/a') + ' retry_ms=' + (row.retryDelayMs ?? 'n/a') +
      ' stop=' + (row.stopReason ?? 'n/a'),
    ),
  });
  const summary = [
    '### ' + name,
    '| Result | Attempts | HTTP | Curl exit | Duration |',
    '| --- | ---: | ---: | ---: | ---: |',
    '| ' + (result.ok ? 'PASS' : 'FAIL: ' + result.reason) + ' | ' + result.attempts +
      ' | ' + (result.status ?? 'n/a') + ' | ' + (result.curlExit ?? 'n/a') +
      ' | ' + (result.elapsedMs / 1000).toFixed(2) + 's |',
    '',
  ].join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    // Exception messages can include subprocess arguments or response data.
    console.error('Production probe failed internally.');
    process.exitCode = 2;
  });
}
