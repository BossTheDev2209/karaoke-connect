// The KodHard hand: the owner's sketch as a sticker, counting on its fingers.
// A finger is one round-capped line in every pose, so a change of count moves it (`.hand-line` in index.css):
// the tip comes down in front of the palm while the root rises into a knuckle.
// public/favicon.svg and the app icon carry the thumb pose with literal colours.

const PALM = 'M20 43C20 36 25 33 31 33C41 32 53 35 54 44C55 52.5 48 59.2 38 59.2C28 59.2 20 53 20 43Z';
/** up and left as in the sketch while it is alone, out to the side once there is a finger next to it */
const THUMB = { up: 'M27 49C21 42 16 31 13.5 19', out: 'M27 50C21 48 15 43 11 37', w: 11.5 };
/** index, middle, ring, little: root to tip, then knuckle to tip */
const FINGERS = [
  { up: 'M28.5 40L20.5 14.5', down: 'M28.5 31.5L29 38', w: 9 },
  { up: 'M35 39L34 10', down: 'M36 30L36 37.5', w: 9.5 },
  { up: 'M42 40L47 13.5', down: 'M43.5 31.5L42.8 38.5', w: 9 },
  { up: 'M48 44L55 24.5', down: 'M50 36L48.5 41.5', w: 8 },
];

export interface MascotProps {
  /** How many fingers are up: 1 is the thumb, 5 the open hand. */
  fingers?: 1 | 2 | 3 | 4 | 5;
  className?: string;
  /** Without one the picture is decoration. */
  title?: string;
}

export const Mascot = ({ fingers = 1, className, title }: MascotProps) => {
  const folding = FINGERS.map((finger, i) => {
    const down = i >= fingers - 1;
    return { d: down ? finger.down : finger.up, w: finger.w, down };
  });
  const lines = [{ d: fingers === 1 ? THUMB.up : THUMB.out, w: THUMB.w, down: false }, ...folding];
  /** the whole outline, `grow` wider all round: the white edge, then the ink */
  // class names written out whole, or Tailwind does not make them
  const silhouette = (stroke: string, fill: string, grow: number) => (
    <g>
      {lines.map(({ d, w }, i) => <path key={i} d={d} fill="none" className={`hand-line ${stroke}`} strokeWidth={w + grow} />)}
      <path d={PALM} className={`${fill} ${stroke}`} strokeWidth={grow} />
    </g>
  );
  const finger = ({ d, w, down }: (typeof lines)[number], i: number, front: boolean) => (
    <g key={i} fill="none" className={front ? 'hand-front' : undefined} style={front ? { opacity: down ? 1 : 0 } : undefined}>
      <path d={d} className="hand-line stroke-sticker-ink" strokeWidth={w + 4} />
      <path d={d} className="hand-line stroke-sticker-fill" strokeWidth={w} />
    </g>
  );
  return (
    <svg
      viewBox="0 0 64 64"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      {silhouette('stroke-sticker-edge', 'fill-sticker-edge', 9)}
      {silhouette('stroke-sticker-ink', 'fill-sticker-ink', 4.5)}
      {/* one at a time, so each finger keeps a line between it and the last; the palm then covers the roots */}
      {lines.map((line, i) => finger(line, i, false))}
      <path d={PALM} className="fill-sticker-fill" />
      {/* a folded finger lies in front of the palm */}
      {folding.map((line, i) => finger(line, i, true))}
      <g className="face">
        <circle cx="32" cy="48.5" r="2.2" className="fill-sticker-ink" />
        <circle cx="42.5" cy="48.5" r="2.2" className="fill-sticker-ink" />
        <path d="M33.8 52.3Q37.3 53 40.8 52.3C40.6 57.8 34 57.8 33.8 52.3Z" className="fill-sticker-ink stroke-sticker-ink" strokeWidth="1.2" />
      </g>
    </svg>
  );
};
