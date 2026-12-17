import { formats, formatDiscordTimestamp, getFormatLabel } from '../lib/formats';
import { FormatRow, type RowControls } from './FormatRow';

interface RowProps extends RowControls {
  epoch: number;
  formatIndex: number;
  onCopyAndClose: () => Promise<void>;
}

export function Row({ epoch, formatIndex, ...controls }: RowProps) {
  return (
    <FormatRow
      {...controls}
      description={formats[formatIndex].description}
      discordCode={formatDiscordTimestamp(epoch, formatIndex)}
      preview={getFormatLabel(epoch, formatIndex)}
      copyError="Failed to copy:"
    />
  );
}
