import { draftFor, format, formats, label, manual, markup, parseLocal, zone } from './lib/time.js';
import { parseHosted } from './lib/relay.js';

const byId = id => document.getElementById(id);
const form = byId('generator');
const input = byId('when');
const picker = byId('manual');
const day = byId('day');
const hour = byId('hour');
const list = byId('formats');
const code = byId('code');
const message = byId('status');
const choices = byId('choices');
const retry = byId('retry');
const cloud = byId('cloud');
const cloudPreference = 'hammeroverlay-cloud-parsing';
let delay;
let composing = false;
const copy = byId('copy');
const keys = Object.keys(formats);
let current;
let selected;
let pending;
let reset;
let revision = 0;

function updateClock() {
  if (current?.status === 'empty') displayClocks(current);
  if (current?.status === 'resolved') {
    const relative = format(current, 'R');
    list.children[keys.indexOf('R')].firstChild.textContent = relative;
    if (selected === 'R') byId('preview').textContent = relative;
  }
}

// With no input, show the current time in each city. Never create a timestamp
// from the placeholder or from the live clocks.
const clocks = Array.from(document.querySelectorAll('.city'), element => {
  const timeZone = element.dataset.zone;
  const locale = navigator.language;
  return {
    element,
    day: new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', month: 'short', day: 'numeric' }),
    time: new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }),
    dial: new Intl.DateTimeFormat('en', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
  };
});

function displayClocks(result) {
  const idle = result.status === 'empty';
  const visible = idle || (result.status === 'resolved' && result.end == null);
  byId('now').hidden = !idle;
  for (const { element } of clocks) element.hidden = !visible;
  if (!visible) return;
  const instant = idle ? new Date() : new Date(result.epoch * 1000);
  if (idle) {
    byId('now-time').dateTime = instant.toISOString();
    byId('now-time').textContent = label(instant.getTime() / 1000, 't');
  }
  for (const { element, day, time, dial } of clocks) {
    const parts = Object.fromEntries(dial.formatToParts(instant).map(p => [p.type, p.value]));
    const minute = Number(parts.minute);
    const hour = Number(parts.hour) % 12;
    element.querySelector('.hour').setAttribute('transform', 'rotate(' + (hour * 30 + minute / 2) + ' 64 64)');
    element.querySelector('.minute').setAttribute('transform', 'rotate(' + minute * 6 + ' 64 64)');
    const stamp = element.querySelector('time');
    stamp.dateTime = instant.toISOString();
    stamp.querySelector('b').textContent = time.format(instant);
    stamp.querySelector('span').textContent = day.format(instant);
  }
}

function clearCopy() {
  clearTimeout(reset);
  revision++;
  copy.classList.remove('copied');
  byId('copy-label').textContent = 'Copy timestamp';
  byId('copy-icon').setAttribute('href', '#duplicate');
  byId('copy-status').textContent = '';
  byId('copy-status').className = 'sr';
}

function zoneName(value) {
  return value.split('/').at(-1).replaceAll('_', ' ');
}

function previewDetails(value, conversion) {
  if (current.region) {
    const calendar = new Intl.DisplayNames(['en'], { type: 'region' }).of(current.region) + ' calendar';
    return calendar + ' · ' + (conversion || label(current.epoch, 't'));
  }
  if (value !== 'R') return conversion;
  const fixed = format(current, 'f');
  return conversion ? fixed + ' · ' + conversion : fixed;
}

function span(text, className = '') {
  const element = document.createElement('span');
  element.className = className;
  element.textContent = text;
  return element;
}

function setFormat(value) {
  clearCopy();
  selected = value;
  for (const row of list.children) {
    const on = row.dataset.code === value;
    row.setAttribute('aria-selected', String(on));
    row.tabIndex = on ? 0 : -1;
  }
  byId('preview').textContent = format(current, value);
  code.value = markup(current, value);
  const full = format(current, 'F') + ' (' + zone + ')';
  byId('preview').title = full;
  const conversion = current.sourceZone && current.sourceZone !== zone
    ? zoneName(current.sourceZone) + ' → ' + zoneName(zone) : '';
  byId('zone-info').textContent = previewDetails(value, conversion);
  byId('zone-info').hidden = !byId('zone-info').textContent;
  byId('description').textContent = full;
  code.title = code.value;
}

function show(next) {
  clearCopy();
  current = next;
  const resolved = current.status === 'resolved';
  displayClocks(current);
  const busy = current.status === 'pending' || (current.status === 'cloud' && !current.message);
  form.dataset.state = current.status;
  byId('result').hidden = !resolved;
  byId('notice').hidden = resolved || current.status === 'empty';
  byId('notice').setAttribute('aria-busy', String(busy));
  retry.hidden = current.status !== 'cloud' || !current.message;
  copy.disabled = !resolved;
  choices.replaceChildren();
  message.textContent = '';
  code.value = '';
  byId('preview').textContent = '';
  byId('description').textContent = '';
  if (resolved) {
    list.replaceChildren(...keys.map(key => {
      const row = document.createElement('button');
      row.type = 'button';
      row.setAttribute('role', 'option');
      row.dataset.code = key;
      row.append(span(format(current, key)));
      if (key === current.code) row.append(span('Recommended', 'tag'));
      row.append(span(formats[key], 'name'));
      return row;
    }));
    setFormat(current.code);
    return;
  }

  message.textContent = current.message || (busy ? 'Checking the time…' : '');
  for (const item of current.items ?? []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quiet';
    button.textContent = item.caption;
    button.addEventListener('click', () => {
      show(item);
      (picker.hidden ? input : copy).focus({ preventScroll: true });
    });
    choices.append(button);
  }
}

function cancel() {
  clearTimeout(delay);
  pending?.abort();
  pending = null;
}

function updateText() {
  cancel();
  const result = parseLocal(input.value);
  if (result.status !== 'cloud') return show(result);
  if (composing || !/[\p{L}\p{N}]/u.test(input.value)) return show({ status: 'empty' });
  if (!cloud.checked) return show({ status: 'invalid', message: 'Try a simpler time or use the calendar.' });
  show(result);
  // Only queue on an edit. A timeout or an unavailable service must never
  // start an automatic retry loop or consume the next guest allowance.
  delay = setTimeout(resolveCloud, 600);
}

function updateCalendar() {
  cancel();
  show(manual(day.value, hour.value));
}

async function resolveCloud() {
  clearTimeout(delay);
  if (pending || current.status !== 'cloud' || !cloud.checked || composing || !picker.hidden) return;
  const request = new AbortController();
  pending = request;
  show({ status: 'pending', message: 'Checking the time…' });
  const slow = setTimeout(() => {
    if (request === pending) message.textContent = 'Still checking… You can keep typing.';
  }, 4500);
  const result = await parseHosted(input.value, request.signal).finally(() => clearTimeout(slow));
  if (request !== pending) return;
  pending = null;
  show(result);
}

async function copyResult() {
  if (current.status !== 'resolved') return;
  const value = code.value;
  const copyRevision = revision;
  try {
    await navigator.clipboard.writeText(value);
    if (copyRevision !== revision) return;
    copy.classList.add('copied');
    byId('copy-label').textContent = 'Copied!';
    byId('copy-icon').setAttribute('href', '#tick');
    byId('copy-status').textContent = 'Timestamp copied.';
    clearTimeout(reset);
    reset = setTimeout(clearCopy, 2000);
  } catch {
    if (copyRevision !== revision) return;
    code.focus();
    code.select();
    byId('copy-status').className = 'copy-help';
    byId('copy-status').textContent = 'Copy the selected code manually.';
  }
}

function submit() {
  if (current.status === 'resolved') void copyResult();
  else if (current.status === 'choose') choices.firstElementChild?.focus();
}

form.addEventListener('submit', event => {
  event.preventDefault();
  submit();
});
retry.addEventListener('click', () => {
  input.focus({ preventScroll: true });
  void resolveCloud();
});
try { cloud.checked = localStorage.getItem(cloudPreference) !== 'off'; }
catch { cloud.checked = false; }
cloud.addEventListener('change', () => {
  try { localStorage.setItem(cloudPreference, cloud.checked ? 'on' : 'off'); }
  catch { cloud.checked = false; }
  if (picker.hidden && current.status !== 'resolved') updateText();
});
function step(delta) {
  setFormat(keys[(keys.indexOf(selected) + delta + keys.length) % keys.length]);
  const row = list.children[keys.indexOf(selected)];
  row.scrollIntoView({ block: 'nearest' });
  return row;
}
// A click picks a format without taking the caret out of the text field.
list.addEventListener('mousedown', event => event.preventDefault());
list.addEventListener('click', event => {
  const row = event.target.closest('button');
  if (row) setFormat(row.dataset.code);
});
list.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    step(event.key === 'ArrowDown' ? 1 : -1).focus();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (!event.repeat) submit();
  }
});
code.addEventListener('click', () => code.select());
window.addEventListener('storage', event => {
  if (event.key !== cloudPreference && event.key !== null) return;
  // Never submit a draft just because a different tab turned parsing on.
  if (event.newValue === 'off') {
    cloud.checked = false;
    if (picker.hidden && current.status !== 'resolved') updateText();
  }
});
input.addEventListener('compositionstart', () => {
  composing = true;
  cancel();
});
input.addEventListener('compositionend', () => {
  composing = false;
  updateText();
});
input.addEventListener('input', updateText);
input.addEventListener('keydown', event => {
  if (composing || event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    if (!event.repeat) submit();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    input.value = '';
    updateText();
  } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && !event.altKey && !event.shiftKey) {
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    if (current.status === 'resolved') {
      event.preventDefault();
      step(delta);
    } else if (current.status === 'choose') {
      event.preventDefault();
      (delta === 1 ? choices.firstElementChild : choices.lastElementChild)?.focus();
    }
  }
});
choices.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
    event.preventDefault();
    (event.target.nextElementSibling ?? choices.firstElementChild).focus();
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
    event.preventDefault();
    (event.target.previousElementSibling ?? choices.lastElementChild).focus();
  }
});
for (const example of document.querySelectorAll('.examples button')) {
  example.addEventListener('click', () => {
    input.value = example.textContent;
    updateText();
    input.focus({ preventScroll: true });
    input.select();
  });
}

byId('calendar').addEventListener('click', () => {
  const draft = draftFor(current.epoch);
  byId('text-entry').hidden = true;
  byId('calendar').setAttribute('aria-expanded', 'true');
  picker.hidden = false;
  day.value = draft.date;
  hour.step = draft.time.endsWith(':00') ? '60' : '1';
  hour.value = hour.step === '60' ? draft.time.slice(0, 5) : draft.time;
  updateCalendar();
  day.focus({ preventScroll: true });
});
day.addEventListener('input', updateCalendar);
hour.addEventListener('input', updateCalendar);
function returnToText() {
  picker.hidden = true;
  byId('text-entry').hidden = false;
  byId('calendar').setAttribute('aria-expanded', 'false');
  updateText();
  input.focus({ preventScroll: true });
  input.select();
}
byId('use-text').addEventListener('click', returnToText);
picker.addEventListener('keydown', event => {
  if (event.key === 'Escape') returnToText();
});

byId('local-zone').textContent = 'Your time zone · ' + zoneName(zone);
byId('your-zone').textContent = ' (' + zoneName(zone) + ')';
byId('now-zone').textContent = 'Now in ' + zoneName(zone);
updateText();
setInterval(updateClock, 10000);

// Reloads can restore a partial scroll. Focus the visible field without
// overriding a section link or a control the visitor already picked.
if ((!location.hash || location.hash === '#when') &&
    document.activeElement === document.body && input.getBoundingClientRect().bottom > 0) {
  input.focus({ preventScroll: true });
}
document.addEventListener('keydown', event => {
  if (event.target !== document.body || !picker.hidden || event.isComposing ||
    event.metaKey || event.ctrlKey || event.altKey || window.scrollY > form.offsetTop) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    if (!event.repeat && current.status === 'resolved') void copyResult();
  } else if (event.key.length === 1 && event.key !== ' ') {
    input.focus();
    input.select();
  }
});

for (const link of document.querySelectorAll('.download')) {
  link.addEventListener('click', async event => {
    if (event.button || event.metaKey || event.shiftKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    if (link.hasAttribute('aria-busy')) return;
    link.setAttribute('aria-busy', 'true');
    let target = link.href;
    try {
      // Each release has a versioned MSI name. Fall back to the public release
      // page if GitHub is throttled, or if the asset naming scheme changes.
      const response = await fetch('https://api.github.com/repos/BASIC-BIT/discord-time-app/releases/latest', {
        signal: AbortSignal.timeout(2700), credentials: 'omit'
      });
      const release = await response.json();
      if (response.ok && /^v\d+\.\d+\.\d+$/.test(release.tag_name)) {
        const name = 'HammerOverlay_' + release.tag_name.slice(1) + '_x64_en-US.msi';
        const url = 'https://github.com/BASIC-BIT/discord-time-app/releases/download/' + release.tag_name + '/' + name;
        if (release.assets.some(asset => asset.browser_download_url === url)) target = url;
      }
    } catch { /* The release page also works without JavaScript. */ }
    link.removeAttribute('aria-busy');
    window.location.assign(target);
  });
}
