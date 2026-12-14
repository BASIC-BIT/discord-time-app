import { readHosted, zone } from './time.js';

// This is the public deployment used by the installed app. The provider key,
// per-install admission, and shared usage limits stay in the Convex action.
const origin = 'https://small-fly-637.convex.cloud';
const storageKey = 'hammeroverlay-guest-install-id';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fail = message => ({ status: 'invalid', message });
const retry = message => ({ status: 'cloud', message });
const unavailable = 'Smart parsing is unavailable. Try “tomorrow at 5pm” or use the calendar.';
const timeout = 'Smart parsing took too long. Try a simpler time or use the calendar.';
const quota = 'Smart parsing has reached its limit. Simple times and the calendar still work.';

function getGuestId() {
  try {
    let id = localStorage.getItem(storageKey);
    if (!uuid.test(id)) {
      id = crypto.randomUUID();
      localStorage.setItem(storageKey, id);
    }
    return id;
  } catch {
    return null;
  }
}

async function call(endpoint, path, args, signal) {
  const response = await fetch(origin + '/api/' + endpoint, {
    method: 'POST', signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, args, format: 'json' })
  });
  const data = await response.json();
  if (response.status === 429) throw new Error(quota);
  if (!response.ok || data.status !== 'success') {
    const code = data.errorData?.code;
    if (code === 'rate_limited' || code === 'shared_limit') throw new Error(quota);
    if (code === 'parse_timeout') throw new Error(timeout);
    throw new Error(unavailable);
  }
  return data.value;
}

// Called only on explicit submit, never on keystrokes or clipboard changes.
export async function parseHosted(input, signal) {
  const text = input.trim();
  if (!text || text.length > 1024) return fail('Enter a time of up to 1,024 characters.');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal.aborted) return;
  signal.addEventListener('abort', cancel, { once: true });
  // The server has a 30s deadline. Leave room for transit. The UI offers
  // another path at five seconds without throwing away a valid late answer.
  const deadline = setTimeout(cancel, 32000);
  try {
    const enabled = await call('query', 'limits:guestFallbackEnabled', {}, controller.signal);
    if (controller.signal.aborted) return retry(timeout);
    if (enabled !== true) return fail(unavailable);
    const installId = getGuestId();
    if (!installId) return fail('Smart parsing needs browser storage. Simple times and the calendar still work.');
    const result = await call('action', 'temporal:parse', {
      text, tz: zone, now: new Date().toISOString(), requestId: crypto.randomUUID(), installId
    }, controller.signal);
    return controller.signal.aborted ? retry(timeout) : readHosted(result);
  } catch (error) {
    if (signal.aborted) return;
    if (controller.signal.aborted || error.message === timeout) return retry(timeout);
    return error.message === quota ? fail(quota) : retry(unavailable);
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', cancel);
  }
}
