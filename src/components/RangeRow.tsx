import { formatDiscordRange, getRangeLabel, rangeFormats } from '../lib/formats';
import type { ParseRangeResult } from '../lib/api-client';
import { FormatRow, type RowControls } from './FormatRow';

interface RangeRowProps extends RowControls {
  range: ParseRangeResult;
  formatIndex: number;
}

export function RangeRow({ range, formatIndex, ...controls }: RangeRowProps) {
  return (
    <FormatRow
      {...controls}
      description={rangeFormats[formatIndex].description}
      discordCode={formatDiscordRange(range, formatIndex)}
      preview={getRangeLabel(range, formatIndex)}
      copyError="Failed to copy range:"
    />
  );
}
