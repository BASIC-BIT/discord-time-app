import { draftFor, format, formats, label, manual, markup, parseLocal, zone } from './lib/time.js';
import { parseHosted } from './lib/relay.js';

const byId = id => document.getElementById(id);
const form = byId('generator');
const input = byId('when');
const picker = byId('manual');
const day = byId('day');
const hour = byId('hour');
const select = byId('format');
const code = byId('code');
const message = byId('status');
const choices = byId('choices');
const parse = byId('parse');
const copy = byId('copy');
const keys = Object.keys(formats);
let current;
let pending;
let reset;
let revision = 0;

function updateClock() {
  const now = new Date();
  byId('sent').textContent = 'Today at ' + label(Math.floor(now.getTime() / 1000), 't');
  if (current?.status === 'resolved') {
    const relative = format(current, 'R');
    select.options[keys.indexOf('R')].text = formats.R + ' · ' + relative;
    if (select.value === 'R') byId('preview').textContent = relative;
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

function setFormat(value) {
  clearCopy();
  select.value = value;
  byId('format-name').textContent = formats[value];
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
  const cloud = current.status === 'cloud';
  const busy = current.status === 'pending';
  form.dataset.state = current.status;
  byId('result').hidden = !resolved;
  byId('notice').hidden = resolved;
  byId('notice').setAttribute('aria-busy', String(busy));
  parse.hidden = !cloud;
  byId('cloud-note').hidden = !cloud;
  copy.disabled = !resolved;
  choices.replaceChildren();
  message.textContent = '';
  code.value = '';
  byId('preview').textContent = '';
  byId('description').textContent = '';
  if (resolved) {
    select.replaceChildren(...keys.map(key =>
      new Option(formats[key] + ' · ' + format(current, key), key)));
    setFormat(current.code);
    return;
  }

  message.textContent = current.message || (cloud
    ? 'Try smart parsing or choose a date on the calendar.'
    : 'Type a time or choose a date on the calendar.');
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
  pending?.abort();
  pending = null;
}

function updateText() {
  cancel();
  show(parseLocal(input.value));
}

function updateCalendar() {
  cancel();
  show(manual(day.value, hour.value));
}

async function resolveCloud() {
  if (pending || current.status !== 'cloud') return;
  const request = new AbortController();
  pending = request;
  show({ status: 'pending', message: 'Checking that time… This can take a few seconds.' });
  input.focus({ preventScroll: true });
  const slow = setTimeout(() => {
    if (request === pending) {
      message.textContent = 'Still checking. You can edit the time or open the calendar while you wait.';
    }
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
    byId('copy-status').textContent = 'Timestamp copied. Paste it into Discord.';
    clearTimeout(reset);
    reset = setTimeout(clearCopy, 2000);
  } catch {
    if (copyRevision !== revision) return;
    code.focus();
    code.select();
    byId('copy-status').className = 'copy-help';
    byId('copy-status').textContent = 'Copy the selected code using your device’s Copy command.';
  }
}

function submit() {
  if (current.status === 'resolved') void copyResult();
  else if (current.status === 'cloud') void resolveCloud();
  else if (current.status === 'choose') choices.firstElementChild?.focus();
}

form.addEventListener('submit', event => {
  event.preventDefault();
  submit();
});
parse.addEventListener('click', resolveCloud);
select.addEventListener('change', () => setFormat(select.value));
code.addEventListener('click', () => code.select());
input.addEventListener('input', updateText);
input.addEventListener('keydown', event => {
  if (event.isComposing) return;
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
      setFormat(keys[(select.selectedIndex + delta + keys.length) % keys.length]);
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
input.disabled = false;
updateText();
updateClock();
setInterval(updateClock, 10000);

// Keep the example ready to copy. Typing anywhere on the initial page replaces
// it without opening the mobile keyboard or stealing focus from other controls.
input.addEventListener('focus', () => {
  if (input.defaultValue === input.value) requestAnimationFrame(() => {
    if (input === document.activeElement && input.value === input.defaultValue) input.select();
  });
}, { once: true });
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
