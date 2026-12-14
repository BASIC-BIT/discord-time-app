import test from 'node:test';
import assert from 'node:assert/strict';
import { draftFor, format, formats, manual, markup, parseLocal, readHosted } from '../lib/time.js';
import { parseHosted } from '../lib/relay.js';

const now = new Date('2026-12-14T19:00:00Z');
const zone = 'America/Indiana/Indianapolis';
const parse = text => parseLocal(text, now, zone);
const when = text => {
  const result = parse(text);
  assert.equal(result.status, 'resolved', text);
  return new Date(result.epoch * 1000).toISOString();
};

test('typing a standalone time uses the local calendar day, including after 5pm', () => {
  assert.equal(when('5pm'), '2026-12-14T22:00:00.000Z');
  assert.equal(when('9 am'), '2026-12-14T14:00:00.000Z');
  assert.equal(when('17:30'), '2026-12-14T22:30:00.000Z');
  assert.equal(when('midnight'), '2026-12-14T05:00:00.000Z');
  assert.equal(when('12am'), when('midnight'));
  assert.equal(when('12pm'), when('noon'));
  assert.equal(when('now'), now.toISOString());
  assert.equal(parseLocal('5pm', new Date('2026-12-15T04:00:00Z'), zone).epoch, parse('5pm').epoch);
});

test('all displayed examples resolve on device', () => {
  assert.equal(when('Tomorrow at 7pm'), '2026-12-16T00:00:00.000Z');
  assert.equal(when('In 30 minutes'), '2026-12-14T19:30:00.000Z');
  assert.equal(when('Friday at 8pm'), '2026-12-19T01:00:00.000Z');
  assert.equal(when('Tomorrow at noon'), '2026-12-15T17:00:00.000Z');
  assert.equal(parse('in 30 minutes').code, 'R');
  assert.equal(parse('Friday').code, 'D');
});

test('all nine codes round-trip an instant without reinterpreting the zone', () => {
  assert.deepEqual(Object.keys(formats).sort(), ['D','F','R','S','T','d','f','s','t']);
  for (const f of Object.keys(formats)) {
    const text = '<t:1806249600:' + f + '>';
    const result = parse(text);
    assert.equal(result.epoch, 1806249600);
    assert.equal(markup(result, result.code), text);
    assert.ok(format(result, f).length > 0);
  }
  assert.equal(parse('1806249600').epoch, 1806249600);
  assert.equal(parse('<t:0>').epoch, 0);
  assert.equal(parse('<t:253402300800:d>').status, 'invalid');
});

test('clock, offset, named zone and region resolution use the event date', () => {
  assert.equal(when('Friday at 8pm Pacific'), '2026-12-19T04:00:00.000Z');
  assert.equal(when('Friday at 8pm Pacific time'), when('Friday at 8pm PST'));
  assert.equal(when('Friday at 8pm America/Los_Angeles'), when('Friday at 8pm PT'));
  assert.equal(when('2027-06-01 5pm EST'), '2027-06-01T21:00:00.000Z');
  assert.equal(when('5pm UTC+05:30'), '2026-12-15T11:30:00.000Z');
  assert.equal(when('17:00 UTC'), '2026-12-14T17:00:00.000Z');
  assert.equal(parse('8pm IST').status, 'choose');
  assert.ok(parse('8pm IST').items.length >= 2);
  assert.notEqual(parse('8pm PST and 9pm EST').status, 'resolved');
});

test('ambiguous clocks require a decision in the source time zone', () => {
  for (const expression of ['tomorrow 5', '5:30', '5:30 UTC']) {
    const r = parse(expression);
    assert.equal(r.status, 'choose');
    assert.equal(r.items[1].epoch - r.items[0].epoch, 43200);
  }
  assert.deepEqual(parse('5:30 UTC').items.map(o => o.caption), ['5:30 AM', '5:30 PM']);
});

test('keep local wall times across daylight saving and refuse nonexistent dates', () => {
  assert.equal(manual('2027-03-14', '02:30', zone).status, 'invalid');
  const fold = manual('2027-11-07', '01:30', zone);
  assert.equal(fold.status, 'choose');
  assert.equal(fold.items[1].epoch - fold.items[0].epoch, 3600);
  const before = new Date('2027-03-13T17:00:00Z');
  const tomorrow = parseLocal('in 1 day', before, zone);
  assert.equal(tomorrow.epoch - before.getTime() / 1000, 23 * 3600);
  assert.equal(parseLocal('in 24 hours', before, zone).epoch - before.getTime() / 1000, 86400);
  assert.equal(manual('2027-02-29', '12:30', zone).status, 'invalid');
  const draft = draftFor(1806249645);
  assert.equal(manual(draft.date, draft.time, draft.timeZone).epoch, 1806249645);
});

test('no silent partial match, clipping, untrusted or malformed results', () => {
  for (const input of ['5pms', '5pm tomorrow or Saturday', '5pm 7pm', 'Monday 11pm next week',
    '2026-02-29', '2026-04-31 14:00', '25:10', '5:76pm', '13pm', '5pm UTC+29', 'A'.repeat(1025)]) {
    assert.notEqual(parse(input).status, 'resolved', input);
  }
  assert.equal(parse('the day after Easter at noon').status, 'cloud');
  assert.equal(parse('  ').status, 'empty');
  for (const value of [null, {}, { status: 'resolved', epoch: 1 },
    { status: 'resolved', epoch: 1, validation: { passed: false } },
    { status: 'resolved', epoch: 1.5, validation: { passed: true } },
    { status: 'resolved', kind: 'time_range', range: { start: { epoch: 50 }, end: { epoch: 2 } }, validation: { passed: true } }
  ]) assert.equal(readHosted(value).status, 'invalid');
});

test('validated results and clarifications carry only the selected timestamps', () => {
  const instant = readHosted({ status: 'resolved', epoch: 1806249600, suggestedFormatIndex: 1, validation: { passed: true } });
  assert.equal(markup(instant, instant.code), '<t:1806249600:D>');
  const range = readHosted({ status: 'resolved', validation: { passed: true }, kind: 'time_range',
    range: { discord: 'untrusted', start: { epoch: 5600, suggestedFormatIndex: 2 }, end: { epoch: 9200 } } });
  assert.equal(markup(range, range.code), '<t:5600:t> - <t:9200:t>');
  const question = readHosted({ status: 'needs_clarification', validation: { passed: false },
    clarificationAlternatives: [{ label: 'AM', epoch: 1 }, { label: 'PM', epoch: 43201 }] });
  assert.equal(question.status, 'choose');
  assert.equal(question.items[1].epoch, 43201);
  assert.equal(question.epoch, undefined);
});

test('no text is sent if guest access is off, storage is unavailable or a request is cancelled', async t => {
  const requests = [];
  const mock = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({ status: 'success', value: false });
  });
  const controller = new AbortController();
  assert.equal((await parseHosted('easter', controller.signal)).status, 'invalid');
  assert.deepEqual(requests, [{ path: 'limits:guestFallbackEnabled', args: {}, format: 'json' }]);
  mock.mock.mockImplementation(async () => Response.json({ status: 'success', value: true }));
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('blocked'); } });
  try {
    assert.match((await parseHosted('easter', controller.signal)).message, /storage/);
    assert.equal(mock.mock.callCount(), 2);
    controller.abort();
    assert.equal(await parseHosted('easter', controller.signal), undefined);
    assert.equal(mock.mock.callCount(), 2);
  } finally {
    delete globalThis.localStorage;
  }
});

test('calendar lookups use the full name, region, date, and next local noon', () => {
  assert.deepEqual(parse('easter'), { status: 'resolved', code: 'D', epoch: 1806249600, region: 'US' });
  assert.equal(when('Easter Sunday'), when('easter'));
  assert.equal(when('easter 2028'), '2028-04-16T16:00:00.000Z');
  assert.equal(when('Halloween'), '2027-10-31T16:00:00.000Z');
  assert.equal(when('Christmas Day'), '2026-12-25T17:00:00.000Z');
  assert.equal(when('New Year’s Eve'), '2026-12-31T17:00:00.000Z');
  assert.equal(when("Mother's Day"), '2027-05-09T16:00:00.000Z');
  assert.equal(when('Thanksgiving Day'), '2027-11-25T17:00:00.000Z');
  const greece = parseLocal('Easter Sunday', now, 'Europe/Athens');
  assert.equal(new Date(greece.epoch * 1000).toISOString(), '2027-05-02T09:00:00.000Z');
  const britain = parseLocal('Easter Monday', now, 'Europe/London');
  assert.equal(new Date(britain.epoch * 1000).toISOString(), '2027-03-29T11:00:00.000Z');
  const before = new Date('2027-03-28T15:59:59Z');
  const after = new Date('2027-03-28T16:00:00Z');
  assert.equal(parseLocal('easter', before, zone).epoch, 1806249600);
  assert.equal(parseLocal('easter', after, zone).epoch, parse('easter 2028').epoch);
});

test('missing regions, unsupported years and extra words never borrow a holiday date', () => {
  assert.equal(parseLocal('easter', now, 'UTC').status, 'cloud');
  assert.equal(parseLocal('easter', new Date('2031-12-01T12:00:00Z'), zone).status, 'cloud');
  for (const input of ['easter 2099', 'easter 2023', 'easter egg', 'easte', 'christmas eve or christmas day', 'easter at 3pm', 'orthodox', 'constructor', '__proto__']) {
    assert.equal(parse(input).status, 'cloud', input);
  }
});
