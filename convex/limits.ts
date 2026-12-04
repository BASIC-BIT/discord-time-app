import { ConvexError, v } from 'convex/values';
import { internalMutation } from './_generated/server';
import { components } from './_generated/api';
import { RateLimiter, MINUTE, DAY } from '@convex-dev/rate-limiter';

export const SHARED_REQUESTS_PER_DAY = 100;
const GUEST_REQUESTS_PER_INSTALL_PER_DAY = 100;
const GUEST_REQUESTS_PER_DAY = 10_000;

export const rateLimiter = new RateLimiter(components.rateLimiter, {
  fallback: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 3 },
  guestBurst: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 10 },
  guestInstallDaily: { kind: 'fixed window', rate: GUEST_REQUESTS_PER_INSTALL_PER_DAY, period: DAY, start: 0 },
  guestGlobalBurst: { kind: 'token bucket', rate: GUEST_REQUESTS_PER_DAY, period: DAY, capacity: 100 },
  guestDaily: { kind: 'fixed window', rate: GUEST_REQUESTS_PER_DAY, period: DAY, start: 0 },
  fallbackDaily: { kind: 'token bucket', rate: SHARED_REQUESTS_PER_DAY, period: DAY, capacity: SHARED_REQUESTS_PER_DAY },
});

export const admit = internalMutation({
  args: { installId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { installId }) => {
    // Throwing rolls back quota debits, including component mutations.
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      if (!installId) throw new ConvexError({ code: 'sign_in_required', message: 'Sign in to use hosted parsing.' });
      const configuredLimit = Number(process.env.GUEST_FALLBACK_MONTHLY_REQUEST_LIMIT);
      if (!Number.isSafeInteger(configuredLimit) || configuredLimit <= 0) {
        throw new ConvexError({ code: 'sign_in_required', message: 'Sign in to use smart parsing while guest access is disabled.' });
      }
      const monthlyLimit = Math.min(configuredLimit, 31 * GUEST_REQUESTS_PER_DAY);
      const install = await rateLimiter.limit(ctx, 'guestInstallDaily', { key: installId });
      if (!install.ok) {
        throw new ConvexError({ code: 'shared_limit', message: 'This install has reached its daily smart parsing limit. Try again tomorrow or sign in.' });
      }
      const burst = await rateLimiter.limit(ctx, 'guestBurst', { key: installId });
      if (!burst.ok) {
        throw new ConvexError({ code: 'rate_limited', message: 'Smart parsing is busy. Wait a few seconds, then try again.' });
      }
      const month = new Date().toISOString().slice(0, 7);
      const budget = await ctx.db.query('guestBudget').withIndex('by_month', q => q.eq('month', month)).unique();
      const daily = await rateLimiter.limit(ctx, 'guestDaily');
      if ((budget?.requests ?? 0) >= monthlyLimit || !daily.ok) {
        throw new ConvexError({ code: 'shared_limit', message: 'Guest smart parsing has reached its shared limit. Try again later or sign in.' });
      }
      const globalBurst = await rateLimiter.limit(ctx, 'guestGlobalBurst');
      if (!globalBurst.ok) {
        throw new ConvexError({ code: 'rate_limited', message: 'Guest smart parsing is busy. Wait a few seconds, then try again.' });
      }
      if (budget) await ctx.db.patch(budget._id, { requests: budget.requests + 1 });
      else await ctx.db.insert('guestBudget', { month, requests: 1 });
      return null;
    }
    const limit = await rateLimiter.limit(ctx, 'fallback', { key: identity.tokenIdentifier });
    if (!limit.ok) throw new ConvexError({ code: 'rate_limited', message: 'Smart parsing is busy. Wait a few seconds, then try again.' });
    const daily = await rateLimiter.limit(ctx, 'fallbackDaily');
    if (!daily.ok) {
      console.warn('shared_daily_limit_reached');
      throw new ConvexError({ code: 'shared_limit', message: 'Smart parsing has reached its shared daily limit. Try again later.' });
    }
    return null;
  },
});
