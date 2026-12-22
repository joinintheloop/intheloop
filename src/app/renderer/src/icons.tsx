/** Call-bar icons, drawn on a 24px grid in the current text colour. */

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    {children}
  </svg>
);

export const CcIcon = () => (
  <Svg>
    <rect
      x="3"
      y="5"
      width="18"
      height="14"
      rx="2.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
    />
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      d="M10.5 10.2a2.2 2.2 0 1 0 0 3.6M17 10.2a2.2 2.2 0 1 0 0 3.6"
    />
  </Svg>
);

/** Pointing on: the loop cursor, a clear ring. */
export const LoopIcon = () => (
  <Svg>
    <circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" strokeWidth="2.2" />
  </Svg>
);

export const PointIcon = () => (
  <Svg>
    <path fill="currentColor" d="M6 3.5 18.5 12l-5.4 1.2 3.2 5.8-2.3 1.3-3.2-5.8L7 18.4Z" />
  </Svg>
);

export const LeaveIcon = () => (
  <Svg>
    <path
      fill="currentColor"
      d="M12 9c-2.3 0-4.5.4-6.6 1.2-.8.3-1.4 1.1-1.4 2v2.2c0 .6.5 1.1 1.1 1.1h3.2c.6 0 1.1-.5 1.1-1.1V12.8a10 10 0 0 1 5.2 0v1.6c0 .6.5 1.1 1.1 1.1h3.2c.6 0 1.1-.5 1.1-1.1v-2.2c0-.9-.6-1.7-1.4-2A18 18 0 0 0 12 9Z"
    />
  </Svg>
);

export const ChatIcon = () => (
  <Svg>
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      d="M4 5.5h16v10H9l-5 4Z"
    />
    <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M8 9.5h8M8 12.5h5" />
  </Svg>
);

export const TraceIcon = () => (
  <Svg>
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      d="M6 4v16M6 7h8M6 12h11M6 17h6"
    />
    <circle cx="6" cy="7" r="1.6" fill="currentColor" />
    <circle cx="6" cy="12" r="1.6" fill="currentColor" />
    <circle cx="6" cy="17" r="1.6" fill="currentColor" />
  </Svg>
);

export const PlayIcon = () => (
  <Svg>
    <path fill="currentColor" d="M8 5.5v13l10.5-6.5z" />
  </Svg>
);

export const SpeakerIcon = ({ off = false }: { off?: boolean }) => (
  <Svg>
    <path fill="currentColor" d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
    {off ? (
      <path
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        d="M15.5 9.5l5 5m0-5l-5 5"
      />
    ) : (
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"
      />
    )}
  </Svg>
);

/**
 * The small set (V6): chevron, reload, close, plus, gear and check, on a 16px grid at one stroke
 * weight, in the current text colour. Every arrow, × and ↻ in the window is one of these, never a
 * typed character (those render in the text font, at its weight and on its baseline).
 */
const Small = ({ size = 16, children }: { size?: number; children: React.ReactNode }) => (
  <svg
    viewBox="0 0 16 16"
    width={size}
    height={size}
    aria-hidden="true"
    className="glyph"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
);

const CHEVRON: Record<'left' | 'right' | 'up' | 'down', string> = {
  left: 'M10 3.5 5.5 8l4.5 4.5',
  right: 'M6 3.5 10.5 8 6 12.5',
  up: 'M3.5 10 8 5.5l4.5 4.5',
  down: 'M3.5 6 8 10.5 12.5 6',
};

export const ChevronIcon = ({
  dir,
  size,
}: {
  dir: 'left' | 'right' | 'up' | 'down';
  size?: number;
}) => (
  <Small size={size}>
    <path d={CHEVRON[dir]} />
  </Small>
);

export const ReloadIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6" />
    <path d="M12 1.8v3h-3" />
  </Small>
);

export const CloseIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Small>
);

export const PlusIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="M8 3v10M3 8h10" />
  </Small>
);

export const SearchIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <circle cx="7" cy="7" r="4.2" />
    <path d="m10.2 10.2 3.3 3.3" />
  </Small>
);

export const CheckIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="m3.5 8.5 3 3 6-7" />
  </Small>
);

export const GearIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <circle cx="8" cy="8" r="2.1" />
    <circle cx="8" cy="8" r="4.6" />
    <path d="M8 1.6v1.8M8 12.6v1.8M14.4 8h-1.8M3.4 8H1.6M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3M12.5 12.5l-1.3-1.3M4.8 4.8 3.5 3.5" />
  </Small>
);

/** Stacked pieces of work, for the work library (ADR-084). */
export const WorkIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <rect x="2.5" y="4.5" width="9" height="9" rx="1.6" />
    <path d="M5 2.5h7a1.5 1.5 0 0 1 1.5 1.5v7" />
  </Small>
);

/** A push pin, for the moodboards. */
export const PinIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <circle cx="8" cy="5.5" r="3.5" />
    <path d="M8 9v5.5" />
  </Small>
);

/** A person, for About me. */
export const PersonIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <circle cx="8" cy="5.2" r="2.7" />
    <path d="M2.8 14c.6-2.8 2.7-4.3 5.2-4.3s4.6 1.5 5.2 4.3" />
  </Small>
);

/** A plug, for connected tools. */
export const PlugIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="M5.5 1.8v3M10.5 1.8v3M3.8 4.8h8.4v2.4a4.2 4.2 0 0 1-8.4 0zM8 11.4v2.8" />
  </Small>
);

/** A speaker with sound, small, for the audio settings. */
export const SoundIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="M2.5 6.2h2.3L8 3.4v9.2L4.8 9.8H2.5z" />
    <path d="M10.6 5.6a3.3 3.3 0 0 1 0 4.8M12.4 3.8a5.8 5.8 0 0 1 0 8.4" />
  </Small>
);

export const PhoneIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <rect x="4.5" y="1.5" width="7" height="13" rx="1.8" />
    <path d="M7 12.2h2" />
  </Small>
);

/** The mic, the camera and Claude's voice, for the pre-join tile, the bar and the pickers. */
export function MicIcon({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
      />
      {off && <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M4 4l16 16" />}
    </svg>
  );
}

export function CamIcon({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M15 8v8H5V8h10m1-2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4V7a1 1 0 0 0-1-1Z"
      />
      {off && <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M4 4l16 16" />}
    </svg>
  );
}

export function VoiceIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4Zm7.8-9.6-1.3 1.3a4 4 0 0 1 0 4.6l1.3 1.3a5.8 5.8 0 0 0 0-7.2ZM19.4 2l-1.3 1.3a7.6 7.6 0 0 1 0 10.4l1.3 1.3a9.4 9.4 0 0 0 0-13Z"
      />
    </svg>
  );
}

/** A folder, for past work (ADR-064). */
export const FolderIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="M1.8 4.2c0-.8.6-1.4 1.4-1.4h2.9l1.5 1.6h5.2c.8 0 1.4.6 1.4 1.4v6.2c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4z" />
  </Small>
);

/** A shield, for what stays private (ADR-064). */
export const ShieldIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="M8 1.8 13 3.6v4c0 3.1-2.1 5.6-5 6.6-2.9-1-5-3.5-5-6.6v-4z" />
    <path d="m5.8 8 1.6 1.6 2.9-3.2" />
  </Small>
);

/** A spark, for ideas (ADR-064). */
export const SparkIcon = ({ size }: { size?: number }) => (
  <Small size={size}>
    <path d="M8 1.8v3.4M8 10.8v3.4M1.8 8h3.4M10.8 8h3.4M3.6 3.6l2 2M10.4 10.4l2 2M12.4 3.6l-2 2M5.6 10.4l-2 2" />
  </Small>
);

/** A box with its lid on: the archived loops (ADR-145). */
export const ArchiveIcon = ({ size = 20 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M4 5h16v4H4zM5.5 9v10h13V9M10 13h4"
    />
  </svg>
);
