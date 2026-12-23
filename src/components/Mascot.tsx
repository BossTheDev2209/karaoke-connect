// The KodHard hand: the owner's sketch as a sticker, counting on its fingers.
// A finger is a round-capped line, so the white edge and ink outline are just thicker strokes of the same path.
// public/favicon.svg carries these paths with literal colours.

const PALM = 'M19 38C19 31 25 28 32 29C43 30 54 34 55 43C55 52 48 59 40 59.5C33 60 28 57 25 52C22 48 19 44 19 38Z';
/** up and left as in the sketch while it is alone, out to the side once there is a finger next to it */
const THUMB = { up: 'M27 45C21 39 15 29 12.5 17', out: 'M27 47C21 45 16 41 11.5 34', w: 12 };
/** index, middle, ring, little: stretched out, folded into a knuckle bump */
const FINGERS = [
  { up: 'M29 40L20.5 13', down: 'M31 37L31 30', w: 10 },
  { up: 'M36 39L34.5 9.5', down: 'M41 38L43 33', w: 10 },
  { up: 'M42 41L48.5 13', down: 'M45 43L50 41', w: 10 },
  { up: 'M44 48L55.5 26.5', down: '', w: 8 },
];
/** the lines between the knuckles, as in the sketch */
const CREASES = ['M36.5 30C36 34 34 37 31 39', 'M48 35.5C46.5 39 44 42 40.5 43'];

export interface MascotProps {
  /** How many fingers are up: 1 is the thumb, 5 the open hand. */
  fingers?: 1 | 2 | 3 | 4 | 5;
  className?: string;
  /** Without one the picture is decoration. */
  title?: string;
}

export const Mascot = ({ fingers = 1, className, title }: MascotProps) => {
  const raised = FINGERS.map((finger, i) => ({ d: i < fingers - 1 ? finger.up : finger.down, w: finger.w }));
  const lines = [{ d: fingers === 1 ? THUMB.up : THUMB.out, w: THUMB.w }, ...raised.filter((line) => line.d)];
  /** every piece of the silhouette, `grow` wider all round: the edge and the outline under the fingers */
  // class names written out whole, or Tailwind does not make them
  const silhouette = (stroke: string, fill: string, grow: number) => (
    <g>
      {lines.map(({ d, w }) => <path key={d} d={d} fill="none" className={stroke} strokeWidth={w + grow} />)}
      <path d={PALM} className={`${fill} ${stroke}`} strokeWidth={grow} />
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
      {lines.map(({ d, w }) => (
        <g key={d} fill="none">
          <path d={d} className="stroke-sticker-ink" strokeWidth={w + 4} />
          <path d={d} className="stroke-sticker-fill" strokeWidth={w} />
        </g>
      ))}
      <path d={PALM} className="fill-sticker-fill" />
      {CREASES.slice(Math.max(0, fingers - 2)).map((d) => (
        <path key={d} d={d} fill="none" className="stroke-sticker-ink" strokeWidth="2.2" />
      ))}
      <g className="face">
        <circle cx="30.5" cy="45.5" r="2.4" className="fill-sticker-ink" />
        <circle cx="42" cy="47.5" r="2.4" className="fill-sticker-ink" />
        <path d="M32.5 50.5Q36 51 39.5 51.7C39 57.5 33 56.5 32.5 50.5Z" className="fill-sticker-ink stroke-sticker-ink" strokeWidth="1.2" />
      </g>
    </svg>
  );
};
