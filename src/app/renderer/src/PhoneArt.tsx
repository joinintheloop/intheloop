/**
 * The iPhone guide's pictures (ADR-066): one drawn phone per step, in the identity (paper screen,
 * pine and sage, the amber dot), not screenshots of anyone's app. Colours come from CSS
 * (`.pa-*` in tips.css), so they follow light and dark. Other apps are soft shapes, never named.
 */
import { useId } from 'react';
import type { GuideStep } from '../../shared/tips';

/** The Open O, as the app icon draws it, in a 400 box (brand/tools/openo.py's geometry). */
function MiniO({ x, y, size }: { x: number; y: number; size: number }) {
  const k = size / 400;
  return (
    <g transform={`translate(${x} ${y}) scale(${k})`}>
      <path
        className="pa-o-arc"
        d="M362 201.5A162 162 0 1 1 198.5 38"
        fill="none"
        strokeWidth="76"
        strokeLinecap="round"
      />
      <circle className="pa-o-dot" cx="314.6" cy="85.4" r="49.4" />
    </g>
  );
}

/** In the Loop's app icon: the mark on a pine tile. */
function AppIcon({ x, y, size, ring }: { x: number; y: number; size: number; ring?: boolean }) {
  return (
    <g>
      {ring && (
        <rect
          className="pa-ring"
          x={x - 4}
          y={y - 4}
          width={size + 8}
          height={size + 8}
          rx={size * 0.3}
        />
      )}
      <rect className="pa-icon" x={x} y={y} width={size} height={size} rx={size * 0.24} />
      <MiniO x={x + size * 0.18} y={y + size * 0.18} size={size * 0.64} />
    </g>
  );
}

/** The phone: body, screen, Dynamic Island. Children draw on the screen (16,12 to 164,328). */
function Phone({ children, dark }: { children: React.ReactNode; dark?: boolean }) {
  // Several phones can be on screen at once: each clips to its own screen.
  const clip = `pa-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg className="pa" viewBox="0 0 180 340" role="presentation" aria-hidden="true">
      <defs>
        <clipPath id={clip}>
          <rect x="16" y="12" width="148" height="316" rx="24" />
        </clipPath>
      </defs>
      <rect className="pa-body" x="10" y="6" width="160" height="328" rx="30" />
      <rect
        className={dark ? 'pa-screen-dark' : 'pa-screen'}
        x="16"
        y="12"
        width="148"
        height="316"
        rx="24"
      />
      <g clipPath={`url(#${clip})`}>{children}</g>
      <rect className="pa-island" x="66" y="20" width="48" height="14" rx="7" />
    </svg>
  );
}

/** A soft bar standing in for words. */
const Bar = ({
  x,
  y,
  w,
  h = 6,
  c = 'pa-soft',
}: {
  x: number;
  y: number;
  w: number;
  h?: number;
  c?: string;
}) => <rect className={c} x={x} y={y} width={w} height={h} rx={h / 2} />;

/** Step 1: In the Loop among the apps on a home screen. */
function AppArt() {
  const tiles = ['pa-t1', 'pa-t2', 'pa-t3', 'pa-t4'];
  const cells: React.ReactNode[] = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 4; c++) {
      if (r === 2 && c === 1) continue;
      cells.push(
        <rect
          key={`${r}-${c}`}
          className={tiles[(r * 3 + c) % 4]}
          x={28 + c * 33}
          y={60 + r * 46}
          width="24"
          height="24"
          rx="6"
        />,
      );
    }
  }
  return (
    <Phone>
      <rect className="pa-wall" x="16" y="12" width="148" height="316" />
      <text className="pa-clock" x="90" y="52" textAnchor="middle">
        9:41
      </text>
      {cells}
      <AppIcon x={57} y={148} size={30} ring />
      <text className="pa-label" x="72" y="192" textAnchor="middle">
        In the Loop
      </text>
      <rect className="pa-dock" x="24" y="290" width="132" height="30" rx="12" />
    </Phone>
  );
}

/** A QR-ish pattern for the pairing picture: a few finder squares and a scatter of modules. */
function Qr({ x, y, s }: { x: number; y: number; s: number }) {
  const m = s / 21;
  const bits = [
    [9, 1],
    [11, 2],
    [9, 4],
    [12, 5],
    [10, 7],
    [8, 9],
    [1, 9],
    [3, 10],
    [5, 9],
    [6, 11],
    [9, 9],
    [11, 10],
    [13, 9],
    [15, 11],
    [17, 9],
    [19, 10],
    [9, 12],
    [12, 13],
    [10, 15],
    [14, 14],
    [16, 15],
    [18, 13],
    [9, 17],
    [11, 19],
    [13, 17],
    [15, 19],
    [17, 17],
    [19, 19],
    [14, 16],
    [12, 11],
    [18, 11],
    [8, 14],
    [10, 13],
  ];
  const finder = (fx: number, fy: number) => (
    <g key={`${fx}-${fy}`}>
      <rect className="pa-qr" x={x + fx * m} y={y + fy * m} width={7 * m} height={7 * m} rx={m} />
      <rect
        className="pa-qr-bg"
        x={x + (fx + 1) * m}
        y={y + (fy + 1) * m}
        width={5 * m}
        height={5 * m}
        rx={m * 0.6}
      />
      <rect
        className="pa-qr"
        x={x + (fx + 2) * m}
        y={y + (fy + 2) * m}
        width={3 * m}
        height={3 * m}
        rx={m * 0.5}
      />
    </g>
  );
  return (
    <g>
      <rect
        className="pa-qr-bg"
        x={x - m}
        y={y - m}
        width={s + 2 * m}
        height={s + 2 * m}
        rx={m * 2}
      />
      {finder(0, 0)}
      {finder(14, 0)}
      {finder(0, 14)}
      {bits.map(([bx, by]) => (
        <rect
          key={`${bx}-${by}`}
          className="pa-qr"
          x={x + bx! * m}
          y={y + by! * m}
          width={m * 1.6}
          height={m * 1.6}
          rx={m * 0.4}
        />
      ))}
    </g>
  );
}

/** Step 2: the phone's camera on this Mac's code. */
function PairArt() {
  return (
    <Phone dark>
      <rect className="pa-camera" x="16" y="12" width="148" height="316" />
      <text className="pa-cam-title" x="90" y="62" textAnchor="middle">
        Pair with your Mac
      </text>
      <Qr x={52} y={120} s={76} />
      <path
        className="pa-bracket"
        d="M38 120v-14a8 8 0 0 1 8-8h14M120 98h14a8 8 0 0 1 8 8v14M142 196v14a8 8 0 0 1-8 8h-14M60 218H46a8 8 0 0 1-8-8v-14"
      />
      <rect className="pa-pill" x="40" y="262" width="100" height="26" rx="13" />
      <text className="pa-pill-text" x="90" y="279" textAnchor="middle">
        Point at the code
      </text>
    </Phone>
  );
}

/** A share sheet's handle and title strip, from `y` down. */
function SheetTop({ y }: { y: number }) {
  return (
    <g>
      <rect className="pa-sheet" x="16" y={y} width="148" height={340 - y} rx="16" />
      <rect className="pa-soft" x="78" y={y + 6} width="24" height="4" rx="2" />
    </g>
  );
}

/** Step 3: the Favorites list in Edit, In the Loop dragged to the top, the green + below. */
function SheetArt() {
  const row = (y: number, label: React.ReactNode, kind: 'fav' | 'add', hi = false) => (
    <g key={y}>
      {hi && <rect className="pa-row-hi" x="24" y={y - 4} width="132" height="28" rx="9" />}
      {kind === 'add' ? (
        <g>
          <circle className="pa-green" cx="34" cy={y + 10} r="7" />
          <path className="pa-plus" d={`M30.5 ${y + 10}h7M34 ${y + 6.5}v7`} />
        </g>
      ) : (
        <g>
          <circle className="pa-red" cx="34" cy={y + 10} r="7" />
          <path className="pa-plus" d={`M30.5 ${y + 10}h7`} />
        </g>
      )}
      {label}
      {kind === 'fav' && (
        <path className="pa-handle" d={`M136 ${y + 6}h12M136 ${y + 10}h12M136 ${y + 14}h12`} />
      )}
    </g>
  );
  return (
    <Phone>
      <rect className="pa-photo-a" x="16" y="12" width="148" height="120" />
      <SheetTop y={46} />
      <text className="pa-edit-done" x="148" y="74" textAnchor="end">
        Done
      </text>
      <text className="pa-h" x="28" y="98">
        Favorites
      </text>
      {row(
        108,
        <g>
          <AppIcon x={48} y={109} size={18} />
          <text className="pa-row-text" x="72" y="122">
            In the Loop
          </text>
        </g>,
        'fav',
        true,
      )}
      {row(140, <Bar x={50} y={147} w={62} />, 'fav')}
      {row(170, <Bar x={50} y={177} w={48} />, 'fav')}
      <text className="pa-h" x="28" y="222">
        Suggestions
      </text>
      {row(232, <Bar x={50} y={239} w={56} />, 'add')}
      {row(262, <Bar x={50} y={269} w={70} />, 'add')}
      {row(292, <Bar x={50} y={299} w={44} />, 'add')}
      <path className="pa-arrow" d="M156 250c14-40 8-96-6-124" />
      <path className="pa-arrow" d="M144 134l6-9 6 8" />
    </Phone>
  );
}

/** Step 4: a photo, the share sheet, In the Loop first in the row of apps. */
function TryArt() {
  return (
    <Phone>
      <rect className="pa-photo-a" x="16" y="12" width="148" height="200" />
      <circle className="pa-photo-sun" cx="122" cy="116" r="18" />
      <path className="pa-photo-hill" d="M16 170c30-30 60-34 90-14s40 10 58-6v62H16z" />
      <rect className="pa-toast" x="34" y="44" width="112" height="26" rx="13" />
      <circle className="pa-o-dot" cx="48" cy="57" r="4" />
      <text className="pa-toast-text" x="58" y="61">
        Saved to In the Loop
      </text>
      <SheetTop y={196} />
      <AppIcon x={30} y={222} size={28} ring />
      <rect className="pa-t1" x="68" y="222" width="28" height="28" rx="7" />
      <rect className="pa-t2" x="104" y="222" width="28" height="28" rx="7" />
      <rect className="pa-t3" x="140" y="222" width="28" height="28" rx="7" />
      <text className="pa-label" x="44" y="264" textAnchor="middle">
        In the Loop
      </text>
      <Bar x={76} y={259} w={14} h={4} />
      <Bar x={110} y={259} w={16} h={4} />
      <rect className="pa-list" x="26" y="278" width="128" height="40" rx="10" />
      <Bar x={36} y={290} w={60} />
      <Bar x={36} y={304} w={44} />
    </Phone>
  );
}

/** Step 5: the lock screen, a meeting going on: the Dynamic Island and the Live Activity. */
function MeetArt() {
  // Bars of a voice, 5 apart.
  const wave = (x: number, y: number, hs: number[]) =>
    hs
      .map((h, i) => ({ h, bx: x + i * 5 }))
      .map(({ h, bx }) => (
        <rect key={bx} className="pa-wave" x={bx} y={y - h / 2} width="2.6" height={h} rx="1.3" />
      ));
  return (
    <Phone dark>
      <rect className="pa-lock" x="16" y="12" width="148" height="316" />
      <rect className="pa-island-wide" x="40" y="18" width="100" height="22" rx="11" />
      <MiniO x={48} y={22} size={14} />
      {wave(110, 29, [5, 9, 6, 10, 4])}
      <text className="pa-lock-date" x="90" y="70" textAnchor="middle">
        Saturday 1 November
      </text>
      <text className="pa-lock-time" x="90" y="112" textAnchor="middle">
        9:41
      </text>
      <rect className="pa-activity" x="24" y="226" width="132" height="62" rx="16" />
      <AppIcon x={34} y={238} size={20} />
      <text className="pa-act-title" x="62" y="246">
        Your meeting
      </text>
      <text className="pa-act-line" x="62" y="260">
        Claude is talking
      </text>
      {wave(62, 274, [4, 8, 5, 10, 6, 8, 4, 7, 5])}
      <circle className="pa-red" cx="140" cy="250" r="9" />
      <rect className="pa-plus-fill" x="135.5" y="248.8" width="9" height="2.4" rx="1.2" />
    </Phone>
  );
}

export function PhoneArt({ step }: { step: GuideStep }) {
  switch (step) {
    case 'app':
      return <AppArt />;
    case 'pair':
      return <PairArt />;
    case 'sheet':
      return <SheetArt />;
    case 'try':
      return <TryArt />;
    case 'meet':
      return <MeetArt />;
  }
}
