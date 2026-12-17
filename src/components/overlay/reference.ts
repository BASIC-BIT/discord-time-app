import { classifyDiscordTimestampInput, type DiscordTimestampClassification } from '@hammer-overlay/discord-timestamp-routing';
import { createAPIClient, type ParseRangeResult } from '../../lib/api-client';
import { formats } from '../../lib/formats';
import { getUserTimezone } from '../../lib/prompt';

export type DirectRoute = {
  classification: DiscordTimestampClassification;
  duration: number;
} & (
  | { kind: 'reject'; message: string }
  | { kind: 'range'; range: ParseRangeResult }
  | { kind: 'instant'; instant: { epoch: number; formatCode: string } }
);

export function classifyInput(text: string, enabled: boolean): DirectRoute | { kind: 'parse' } {
  const startedAt = performance.now();
  const classification = classifyDiscordTimestampInput(text);
  const duration = Math.max(0, performance.now() - startedAt);
  if (!enabled) return { kind: 'parse' };
  if (classification.route === 'reject') {
    const message = classification.reason === 'malformed_timestamp_syntax'
      ? 'That Discord timestamp is malformed or outside the supported range.'
      : 'That paste is too long to interpret safely. Paste only the relevant timestamp sentence.';
    return { kind: 'reject', classification, duration, message };
  }
  const range = directRangeFromClassification(classification);
  if (range) return { kind: 'range', classification, duration, range };
  const instant = directInstantFromClassification(classification);
  return instant ? { kind: 'instant', classification, duration, instant } : { kind: 'parse' };
}

export async function recordClientRoute(route: DirectRoute, clientGenerationId: string, discordReferenceShadow: boolean) {
  const { classification, duration: totalDurationMs } = route;
  const finalStatus = route.kind === 'reject' ? 'failed' : 'resolved';
  const finalEpoch = route.kind === 'range' ? route.range.start.epoch : route.kind === 'instant' ? route.instant.epoch : undefined;
  try {
    const apiClient = await createAPIClient();
    await apiClient?.recordClientRoute({
      generationId: clientGenerationId,
      classifierVersion: classification.version,
      route: classification.route,
      reason: classification.reason,
      referenceCount: classification.references.length,
      malformedCount: classification.malformedCount,
      contextClass: classification.contextClass,
      inputLengthBucket: classification.inputLengthBucket,
      finalStatus,
      finalMethod: 'client_deterministic',
      ...(finalEpoch === undefined ? {} : { finalEpoch }),
      totalDurationMs,
      timeZone: getUserTimezone(),
      shadow: discordReferenceShadow,
      legacyFirstMatchWouldResolve: classification.references.length > 0,
      legacyFirstMatchWouldDiffer: classification.references.length > 0 && (
        finalStatus !== 'resolved'
        || classification.route === 'direct_range'
        || finalEpoch !== classification.references[0]?.epochSeconds
      ),
    });
  } catch (telemetryError) {
    console.log('Client route telemetry failed:', telemetryError);
  }
}
export function formatIndexForCode(formatCode: string): number {
  const formatIndex = formats.findIndex(f => f.code === formatCode);
  return formatIndex >= 0 ? formatIndex : 0;
}

function getZonedDateTimeLabel(epoch: number, timeZone: string): string {
  const date = new Date(epoch * 1000);
  try {
    return date.toLocaleString('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).replace(' ', 'T');
  } catch {
    return date.toISOString();
  }
}

function buildDiscordRangeEndpoint(epoch: number, formatCode: string, timeZone: string): ParseRangeResult['start'] {
  const isoInstant = new Date(epoch * 1000).toISOString();
  return {
    epoch,
    suggestedFormatIndex: formatIndexForCode(formatCode),
    canonical: {
      isoInstant,
      zonedDateTime: getZonedDateTimeLabel(epoch, timeZone),
      timeZone,
      precision: 'datetime',
    },
  };
}

function directInstantFromClassification(classification: DiscordTimestampClassification): { epoch: number; formatCode: string } | null {
  if (classification.route !== 'direct_instant' && classification.route !== 'copied_prose') {
    return null;
  }
  const reference = classification.references[0];
  return reference === undefined ? null : {
    epoch: reference.epochSeconds,
    formatCode: reference.formatCode,
  };
}

function directRangeFromClassification(classification: DiscordTimestampClassification): ParseRangeResult | null {
  if (classification.route !== 'direct_range') {
    return null;
  }
  const startReference = classification.references[0];
  const endReference = classification.references[1];
  if (startReference === undefined || endReference === undefined) {
    return null;
  }

  const timeZone = getUserTimezone();
  return {
    start: buildDiscordRangeEndpoint(startReference.epochSeconds, startReference.formatCode, timeZone),
    end: buildDiscordRangeEndpoint(endReference.epochSeconds, endReference.formatCode, timeZone),
    discord: `<t:${startReference.epochSeconds}${startReference.formatCode}> - <t:${endReference.epochSeconds}${endReference.formatCode}>`,
  };
}
