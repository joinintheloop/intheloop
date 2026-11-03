import { useMemo } from 'react';
import { qrPath } from './phone-logic';

/**
 * A QR code for `text` (`qrPath`). Dark modules on white with the standard quiet zone, whatever
 * the app's appearance, so any camera reads it.
 */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, d } = useMemo(() => qrPath(text), [text]);
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
