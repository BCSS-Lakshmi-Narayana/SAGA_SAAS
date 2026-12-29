import React, { useState, useEffect } from 'react';
import { ImageOff, Maximize2, X, Crosshair } from 'lucide-react';
import inline from './inline';

/**
 * A screenshot with numbered callouts placed OUTSIDE the image, each connected
 * to its target by a leader line — so nothing on the screenshot is covered.
 *
 * Everything is positioned in PERCENTAGES, never pixels, so the annotations
 * stay correct at any screen size and survive the screenshot being re-taken at
 * a different resolution.
 *
 *   markers={[
 *     { n: 1, x: 40, y: 34, side: 'left',   at: 20, label: '…', text: '…' },
 *     { n: 2, x: 82, y: 40, side: 'right',  at: 55, label: '…', text: '…' },
 *     { n: 3, x: 35, y: 62, side: 'bottom', at: 30, label: '…', text: '…' },
 *   ]}
 *
 *   x, y  target point ON THE IMAGE, 0-100% of the image
 *   side  which margin the number sits in: left | right | top | bottom
 *   at    position along that margin, 0-100%. Defaults to y (left/right) or x
 *         (top/bottom). Stagger these so numbers don't collide.
 *
 * Omit `markers` for a plain image (e.g. one already annotated externally).
 *
 * POSITIONING HELPER (development build only): the crosshair button turns on a mode where
 * clicking the image reports the x/y percentage under the cursor.
 */

const IS_DEV = process.env.NODE_ENV === 'development';

// Margin kept free around the image for the callout numbers, in percent of the frame's WIDTH
// (CSS padding in percent always follows the width, on every side).
const GUT = 6;
// Screenshots are taken at this pixel ratio, so a small window is shown at its real size.
const SHOT_SCALE = 1.25;

/** Where the image sits inside the frame, in percent of the frame, for an image of height/width `ratio`. */
const layoutOf = (ratio) => {
  const w = 100 - 2 * GUT; const h = w * ratio; const frameH = h + 2 * GUT;
  return { x: GUT, y: (GUT / frameH) * 100, w, h: (h / frameH) * 100 };
};

// Map a point on the IMAGE (0-100) to a point on the FRAME (0-100).
const toFrame = (img, x, y) => ({ cx: img.x + (x / 100) * img.w, cy: img.y + (y / 100) * img.h });

// Where the number sits, in frame coordinates.
const badgePos = (img, m) => {
  const side = m.side || (m.x < 50 ? 'left' : 'right');
  const at = Number.isFinite(m.at) ? m.at : (side === 'top' || side === 'bottom' ? m.x : m.y);
  switch (side) {
    case 'top': return { bx: img.x + (at / 100) * img.w, by: img.y / 2 };
    case 'bottom': return { bx: img.x + (at / 100) * img.w, by: 100 - img.y / 2 };
    case 'right': return { bx: 100 - GUT / 2, by: img.y + (at / 100) * img.h };
    default: return { bx: GUT / 2, by: img.y + (at / 100) * img.h };
  }
};

const Callouts = ({ img, markers, active, onPick }) => (
  <>
    {/* Leader lines. preserveAspectRatio="none" lets the 0-100 viewBox stretch
        to the frame; non-scaling-stroke keeps the line an even width. */}
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      {markers.map((m) => {
        const { cx, cy } = toFrame(img, m.x, m.y);
        const { bx, by } = badgePos(img, m);
        const on = active === m.n;
        return (
          <g key={m.n}>
            <line
              x1={bx} y1={by} x2={cx} y2={cy}
              stroke={on ? '#2563eb' : '#e11d48'}
              strokeWidth={on ? 2 : 1.4}
              vectorEffect="non-scaling-stroke"
              strokeDasharray={on ? '0' : '3 2'}
            />
          </g>
        );
      })}
    </svg>

    {/* The end of each line. Drawn as an element, not in the stretched SVG, so it stays round. */}
    {markers.map((m) => {
      const { cx, cy } = toFrame(img, m.x, m.y);
      return <span key={m.n} aria-hidden="true" style={{ left: `${cx}%`, top: `${cy}%` }} className={`pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white ${active === m.n ? 'bg-blue-600' : 'bg-rose-600'}`} />;
    })}

    {markers.map((m) => {
      const { bx, by } = badgePos(img, m);
      const on = active === m.n;
      return (
        <button
          key={m.n}
          type="button"
          onClick={(e) => { e.stopPropagation(); onPick(m.n); }}
          style={{ left: `${bx}%`, top: `${by}%` }}
          className={`absolute z-10 -translate-x-1/2 -translate-y-1/2 flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold text-white shadow-md ring-1 ring-white sm:h-6 sm:w-6 sm:text-[11px] sm:ring-2 transition-transform hover:scale-110 ${
            on ? 'bg-blue-600 scale-110' : 'bg-rose-600'
          }`}
          aria-label={`${m.n}. ${m.label}`}
        >
          {m.n}
        </button>
      );
    })}
  </>
);

const Legend = ({ markers, active, onHover, dark, columns }) => (
  <ol className={`grid gap-x-10 gap-y-3.5 ${columns}`}>
    {markers.map((m) => (
      <li key={m.n} onMouseEnter={() => onHover?.(m.n)} onMouseLeave={() => onHover?.(null)} className="flex cursor-default gap-3">
        <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white ${active === m.n ? 'bg-blue-600' : 'bg-rose-600'}`}>{m.n}</span>
        <span className="min-w-0">
          <strong className={`block text-[14px] font-semibold leading-6 ${active === m.n ? 'text-blue-700 dark:text-blue-400' : dark ? 'text-white' : 'text-slate-900 dark:text-slate-100'}`}>{m.label}</strong>
          <span className={`block text-[13.5px] leading-[1.45rem] [&_strong]:font-semibold [&_strong]:text-inherit ${dark ? 'text-slate-300' : 'text-slate-600 dark:text-slate-300'}`}>{inline(m.text)}</span>
        </span>
      </li>
    ))}
  </ol>
);

const AnnotatedShot = ({ src, alt = '', caption, markers = [], pending, dims, grid }) => {
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [active, setActive] = useState(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState(null);
  // The picture's own width and height. Given in the content so the page does not move as pictures load.
  const [size, setSize] = useState(dims ? { w: dims[0], h: dims[1] } : null);
  // A picture of the whole screen takes the full width, with its points in columns underneath.
  const wide = !!size && size.w > 1500;

  const missing = failed || !src || pending;
  const hasMarkers = markers.length > 0;

  useEffect(() => {
    if (!zoom) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setZoom(false); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [zoom]);

  const toggle = (n) => setActive((cur) => (cur === n ? null : n));

  // Reports the click position as a percentage OF THE IMAGE, so exact marker
  // coordinates can be read off instead of estimated.
  const handlePick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    setPicked({ x: x.toFixed(1), y: y.toFixed(1) });
  };

  // The frame reserves margins around the image for the numbers.
  const widthLimit = (full) => {
    if (!size) return undefined;
    // Full size: as large as fits the window, so a tall picture is never cut off.
    if (full) return `calc(80vh * ${(size.w / size.h).toFixed(3)})`;
    return `${Math.round(size.w / SHOT_SCALE / (hasMarkers ? 1 - (2 * GUT) / 100 : 1))}px`;
  };
  const frame = (full) => (
    // The width limit sits on its own element: padding in percent follows the PARENT's width.
    <div className="mx-auto" style={{ maxWidth: widthLimit(full) }}>
      <div className="relative" style={{ padding: hasMarkers ? `${GUT}%` : 0 }}>
        <img
          src={src}
          alt={alt || caption || 'Screenshot'}
          width={size?.w}
          height={size?.h}
          onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; if (w && h && (!size || size.w !== w || size.h !== h)) setSize({ w, h }); }}
          onError={() => setFailed(true)}
          onClick={picking ? handlePick : () => setZoom(true)}
          className={`block h-auto w-full rounded-md border border-slate-200 shadow-sm dark:border-slate-700 ${picking ? 'cursor-crosshair' : 'cursor-zoom-in'}`}
        />
        {hasMarkers && size && <Callouts img={layoutOf(size.h / size.w)} markers={markers} active={active} onPick={toggle} />}
      </div>
    </div>
  );

  return (
    <figure>
      {missing ? (
        <div className="rounded-xl border-2 border-dashed border-amber-300 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/20 p-6">
          <div className="flex items-start gap-3">
            <ImageOff className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">Screenshot needed</p>
              <p className="mt-0.5 text-xs text-amber-800/80 dark:text-amber-300/80 break-all">
                Save it as <code className="font-mono">{src}</code> under{' '}
                <code className="font-mono">frontend/public</code>
              </p>
              {caption && <p className="mt-2 text-sm text-amber-900/90 dark:text-amber-200/90">{caption}</p>}
              {hasMarkers && (
                <ol className="mt-3 space-y-1.5">
                  {markers.map((m) => (
                    <li key={m.n} className="flex gap-2 text-sm text-amber-900/90 dark:text-amber-200/90">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 text-[11px] font-bold text-white">
                        {m.n}
                      </span>
                      <span>
                        <strong>{m.label}</strong>
                        {m.text ? <> — {inline(m.text)}</> : ''}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className={wide ? 'space-y-5' : grid}>
            {/* Beside its points, the picture stays in view while they are read. */}
            <div className={wide ? '' : 'min-w-0 self-start xl:sticky xl:top-0'}>
          <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60">{frame(false)}</div>
          <div className="mt-2 flex items-start gap-4 text-[13px] leading-5 text-slate-500 dark:text-slate-400">
            <p className="min-w-0 flex-1">{caption}</p>
            {IS_DEV && (
              <button type="button" onClick={() => { setPicking((p) => !p); setPicked(null); }} aria-label="Position helper" title="Position helper (development only): click the image to read its x/y percentage">
                <Crosshair className={`h-4 w-4 ${picking ? 'text-blue-600' : 'text-slate-300'}`} />
              </button>
            )}
            <button type="button" onClick={() => setZoom(true)} aria-label="View full size" className="flex shrink-0 items-center gap-1.5 hover:text-blue-700 dark:hover:text-blue-400">
              <Maximize2 className="h-3.5 w-3.5" />Enlarge
            </button>
          </div>
          {picking && (
            <div className="mt-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm dark:border-blue-900 dark:bg-blue-950/30">
              <span className="text-blue-800 dark:text-blue-300">
                Position helper on — click the target on the image.
              </span>
              {picked && (
                <code className="ml-2 rounded bg-white px-2 py-0.5 font-mono text-blue-900 dark:bg-slate-900 dark:text-blue-200">
                  x: {picked.x}, y: {picked.y}
                </code>
              )}
            </div>
          )}

            </div>
            {hasMarkers && <Legend markers={markers} active={active} onHover={setActive} columns={wide ? 'sm:grid-cols-2 xl:grid-cols-3' : 'sm:grid-cols-2 xl:grid-cols-1 xl:content-start'} />}
          </div>
        </>
      )}

      {zoom && !missing && (
        <div
          className="fixed inset-0 z-[100] overflow-y-auto bg-black/85 p-4 sm:p-8"
          onClick={() => setZoom(false)}
        >
          <button
            type="button"
            onClick={() => setZoom(false)}
            className="fixed right-4 top-4 z-20 rounded-lg bg-white/15 p-2 text-white hover:bg-white/25"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>

          <div className="mx-auto flex min-h-full max-w-6xl flex-col items-center justify-center gap-4">
            <div className="w-full" onClick={(e) => e.stopPropagation()}>
              {frame(true)}
            </div>
            {hasMarkers && (
              <div className="w-full max-w-3xl pb-6" onClick={(e) => e.stopPropagation()}>
                <Legend markers={markers} active={active} onHover={setActive} dark columns="sm:grid-cols-2" />
              </div>
            )}
          </div>
        </div>
      )}
    </figure>
  );
};

export default AnnotatedShot;
