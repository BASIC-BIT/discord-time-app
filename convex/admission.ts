import { ConvexError } from 'convex/values';

const CONFLICT_RETRIES = 4;

export async function admitWithConflictRetries(admit: () => Promise<null>): Promise<null> {
  for (let retry = 0; ; retry++) {
    try {
      return await admit();
    } catch (error) {
      // Convex uses this exact message after its own OCC retries. Other failures can have committed.
      if (!(error instanceof Error) || error instanceof ConvexError ||
        !error.message.includes('changed while this mutation was being run and on every subsequent retry')) throw error;
      if (retry === CONFLICT_RETRIES) {
        throw new ConvexError({ code: 'rate_limited', message: 'Smart parsing is busy. Wait a few seconds, then try again.' });
      }
      const delay = 100 * (retry + 1) + Math.random() * 250;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}
