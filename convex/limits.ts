import { ConvexError, v } from 'convex/values';
import { internalMutation } from './_generated/server';
import { components } from './_generated/api';
import { RateLimiter, MINUTE, DAY } from '@convex-dev/rate-limiter';

export const SHARED_REQUESTS_PER_DAY = 100;
const GUEST_REQUESTS_PER_INSTALL_PER_DAY = 100;
const GUEST_REQUESTS_PER_DAY = 10_000;
const GUEST_INSTALL_RETENTION = 2 * DAY;

export const rateLimiter = new RateLimiter(components.rateLimiter, {
  fallback: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 3 },
  guestBurst: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 10 },
  guestInstallDaily: { kind: 'fixed window', rate: GUEST_REQUESTS_PER_INSTALL_PER_DAY, period: DAY, start: 0 },
  guestGlobalBurst: { kind: 'token bucket', rate: GUEST_REQUESTS_PER_DAY, period: DAY, capacity: 100 },
  guestDaily: { kind: 'fixed window', rate: GUEST_REQUESTS_PER_DAY, period: DAY, start: 0 },
  fallbackAccountDaily: { kind: 'fixed window', rate: 25, period: DAY, start: 0 },
  fallbackDaily: { kind: 'token bucket', rate: SHARED_REQUESTS_PER_DAY, period: DAY, capacity: SHARED_REQUESTS_PER_DAY },
});

export const admit = internalMutation({
  args: { guestInstallId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { guestInstallId }) => {
    // Throwing rolls back quota debits, including component mutations.
    const identity = await ctx.auth.getUserIdentity();
    if (guestInstallId || !identity) {
      if (!guestInstallId) throw new ConvexError({ code: 'sign_in_required', message: 'Sign in to use hosted parsing.' });
      const configuredLimit = Number(process.env.GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT);
      if (!Number.isSafeInteger(configuredLimit) || configuredLimit <= 0) {
        throw new ConvexError({ code: 'sign_in_required', message: 'Sign in to use smart parsing while guest access is disabled.' });
      }
      const monthlyLimit = Math.min(configuredLimit, 31 * GUEST_REQUESTS_PER_DAY);
      const install = await rateLimiter.limit(ctx, 'guestInstallDaily', { key: guestInstallId });
      if (!install.ok) {
        throw new ConvexError({ code: 'shared_limit', message: 'This install has reached its daily smart parsing limit. Try again tomorrow.' });
      }
      const burst = await rateLimiter.limit(ctx, 'guestBurst', { key: guestInstallId });
      if (!burst.ok) {
        throw new ConvexError({ code: 'rate_limited', message: 'Smart parsing is busy. Wait a few seconds, then try again.' });
      }
      const month = new Date().toISOString().slice(0, 7);
      const budget = await ctx.db.query('guestBudget').withIndex('by_month', q => q.eq('month', month)).unique();
      const daily = await rateLimiter.limit(ctx, 'guestDaily');
      if ((budget?.requests ?? 0) >= monthlyLimit || !daily.ok) {
        throw new ConvexError({ code: 'shared_limit', message: 'Guest smart parsing has reached its shared limit. Try again later.' });
      }
      const globalBurst = await rateLimiter.limit(ctx, 'guestGlobalBurst');
      const monthlyPace = await rateLimiter.limit(ctx, 'guestMonthlyPace', {
        config: {
          kind: 'token bucket',
          rate: monthlyLimit,
          period: 31 * DAY,
          capacity: Math.min(100, Math.max(10, Math.ceil(monthlyLimit / 31))),
        },
      });
      if (!monthlyPace.ok) {
        throw new ConvexError({ code: 'shared_limit', message: 'Guest smart parsing has reached its budget pace limit. Try again later.' });
      }
      if (!globalBurst.ok) {
        throw new ConvexError({ code: 'rate_limited', message: 'Guest smart parsing is busy. Wait a few seconds, then try again.' });
      }
      if (budget) await ctx.db.patch(budget._id, { requests: budget.requests + 1 });
      else await ctx.db.insert('guestBudget', { month, requests: 1 });
      if ((budget?.requests ?? 0) + 1 === monthlyLimit) console.info('guest_monthly_allowance_exhausted', { month });
      const lastSeenAt = Date.now();
      const guest = await ctx.db.query('guestInstalls').withIndex('by_install', q => q.eq('installId', guestInstallId)).unique();
      if (guest) await ctx.db.patch(guest._id, { lastSeenAt });
      else await ctx.db.insert('guestInstalls', { installId: guestInstallId, lastSeenAt });
      return null;
    }
    const limit = await rateLimiter.limit(ctx, 'fallback', { key: identity.tokenIdentifier });
    if (!limit.ok) throw new ConvexError({ code: 'rate_limited', message: 'Smart parsing is busy. Wait a few seconds, then try again.' });
    const accountDaily = await rateLimiter.limit(ctx, 'fallbackAccountDaily', { key: identity.tokenIdentifier });
    if (!accountDaily.ok) throw new ConvexError({ code: 'shared_limit', message: 'This account has reached its daily smart parsing limit. Try again tomorrow.' });
    const daily = await rateLimiter.limit(ctx, 'fallbackDaily');
    if (!daily.ok) {
      console.warn('shared_daily_limit_reached');
      throw new ConvexError({ code: 'shared_limit', message: 'Smart parsing has reached its shared daily limit. Try again later.' });
    }
    return null;
  },
});

export const pruneGuestInstalls = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const cutoff = Date.now() - GUEST_INSTALL_RETENTION;
    const expired = await ctx.db.query('guestInstalls').withIndex('by_last_seen', q => q.lt('lastSeenAt', cutoff)).take(100);
    for (const guest of expired) {
      await rateLimiter.reset(ctx, 'guestBurst', { key: guest.installId });
      await rateLimiter.reset(ctx, 'guestInstallDaily', { key: guest.installId });
      await ctx.db.delete(guest._id);
    }
    return null;
  },
});
