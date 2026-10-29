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
