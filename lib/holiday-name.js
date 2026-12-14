// Use the identical key for the calendar build and for full names typed on the page.
export function normalizeName(name) {
  return name.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
}
