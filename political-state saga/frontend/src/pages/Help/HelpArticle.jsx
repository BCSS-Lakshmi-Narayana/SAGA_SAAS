import React from 'react';
import { AlertTriangle, ArrowRight, Info, Lightbulb, OctagonAlert } from 'lucide-react';
import AnnotatedShot from './AnnotatedShot';
import inline, { Chip } from './inline';

/**
 * One module of the guide on one scrolling page, laid out like a handbook: a wide column for the
 * text and pictures, and a margin beside it for the points of a picture and for notes.
 * Drawn from the structured content in ./content/*.js
 *
 * Block types:
 *   p | list | steps | shot
 *   callout   a note; it goes to the margin beside the text it belongs to
 *   terms     a name and what it is
 *   compare   ideas one after the other, each with its own values
 *   examples  a quote and the badges it gets
 *   recipes   "to see this, choose that"
 *   dodont    a good and a poor choice, and why
 *   fixes     a problem, its cause and what to do
 */

const NOTE = {
  info: { icon: Info, line: 'border-blue-500', head: 'text-blue-700 dark:text-blue-400' },
  tip: { icon: Lightbulb, line: 'border-emerald-500', head: 'text-emerald-700 dark:text-emerald-400' },
  warn: { icon: AlertTriangle, line: 'border-amber-500', head: 'text-amber-700 dark:text-amber-400' },
  danger: { icon: OctagonAlert, line: 'border-rose-500', head: 'text-rose-700 dark:text-rose-400' },
};

const TEXT = 'text-[15px] leading-7 text-slate-700 dark:text-slate-300';
const SMALL = 'text-[14px] leading-6 text-slate-600 dark:text-slate-300';
const QUIET = 'text-[14px] leading-6 text-slate-500 dark:text-slate-400';
const STRONG = 'text-[14px] leading-6 font-semibold text-slate-900 dark:text-slate-100';
const SUB = 'text-[15px] font-semibold text-slate-900 dark:text-white';
const ROWS = 'divide-y divide-slate-200 border-y border-slate-200 dark:divide-slate-800 dark:border-slate-800';
// The handbook grid. Below xl the margin moves under the text it belongs to.
const GRID = 'grid gap-x-10 gap-y-5 xl:grid-cols-[minmax(0,1fr)_290px]';

const Heading = ({ children }) => (children ? <h4 className={`mb-2.5 ${SUB}`}>{children}</h4> : null);
const Pick = ({ name, tone, value }) => <span className={`inline-flex items-center gap-2 ${QUIET}`}>{name}<Chip tone={tone}>{value}</Chip></span>;

const Note = ({ block }) => {
  const cfg = NOTE[block.tone] || NOTE.info;
  const Icon = cfg.icon;
  return (
    <aside className={`border-t-2 pt-2.5 ${cfg.line}`}>
      <p className={`flex items-center gap-2 text-[14px] font-semibold ${cfg.head}`}><Icon className="h-4 w-4 shrink-0" />{block.title}</p>
      <p className={`mt-1 ${SMALL}`}>{inline(block.text)}</p>
    </aside>
  );
};

const Block = ({ block }) => {
  switch (block.type) {
    case 'p':
      return <p className={TEXT}>{inline(block.text)}</p>;

    case 'list':
      return (
        <ul className={`list-disc space-y-1.5 pl-5 marker:text-blue-500 ${TEXT}`}>
          {block.items.map((item) => <li key={item} className="pl-1">{inline(item)}</li>)}
        </ul>
      );

    case 'steps':
      return (
        <ol>
          {block.items.map((item, i) => (
            <li key={item.text} className="relative flex gap-4 pb-4 last:pb-0">
              {i < block.items.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-[11px] top-7 w-px bg-slate-200 dark:bg-slate-700" />}
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[12px] font-semibold text-white">{i + 1}</span>
              <div className={`min-w-0 ${TEXT}`}>
                {inline(item.text)}
                {item.note && <span className={`block ${QUIET}`}>{inline(item.note)}</span>}
              </div>
            </li>
          ))}
        </ol>
      );

    case 'terms':
      return (
        <dl className={ROWS}>
          {block.items.map((t) => (
            <div key={t.name} className="py-2.5 sm:grid sm:grid-cols-[200px_minmax(0,1fr)] sm:gap-6">
              <dt className={STRONG}>{t.name}</dt>
              <dd className={SMALL}>{inline(t.text)}</dd>
            </div>
          ))}
        </dl>
      );

    case 'compare':
      return (
        <div className="space-y-7">
          {block.items.map((c) => (
            <div key={c.name}>
              <h4 className="mb-2.5"><span className={SUB}>{c.name}</span><span className={`ml-2.5 ${QUIET}`}>{c.text}</span></h4>
              <dl className={ROWS}>
                {c.values.map((v) => (
                  <div key={v.label} className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-4 py-2.5 sm:grid-cols-[120px_minmax(0,1fr)_minmax(0,1fr)]">
                    <dt><Chip tone={v.tone}>{v.label}</Chip></dt>
                    <dd className={SMALL}>{inline(v.text)}</dd>
                    {v.action && <dd className={`col-start-2 sm:col-start-3 ${QUIET}`}>{inline(v.action)}</dd>}
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      );

    case 'examples':
      return (
        <div>
          <Heading>{block.title}</Heading>
          <ul className={ROWS}>
            {block.items.map((e) => (
              <li key={e.quote} className="py-2.5 sm:grid sm:grid-cols-[minmax(0,1fr)_120px_145px] sm:gap-4">
                <p className={SMALL}>“{e.quote}”</p>
                {e.badges.map((b) => <span key={b.name} className="mr-4 mt-1 inline-block sm:mr-0 sm:mt-0"><Pick name={b.name} tone={b.tone} value={b.label} /></span>)}
              </li>
            ))}
          </ul>
        </div>
      );

    case 'recipes':
      return (
        <div>
          <Heading>{block.title}</Heading>
          <dl className={ROWS}>
            {block.items.map((r) => (
              <div key={r.goal} className="py-2.5 sm:grid sm:grid-cols-[210px_minmax(0,1fr)] sm:gap-6">
                <dt className={STRONG}>{r.goal}</dt>
                <dd className="mt-1 flex flex-wrap gap-x-6 gap-y-1.5 sm:mt-0">
                  {r.pick.map((p) => <Pick key={p.filter} name={p.filter} tone={p.tone} value={p.value} />)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      );

    case 'dodont':
      return (
        <div>
          <Heading>{block.title}</Heading>
          <ul className={ROWS}>
            {block.items.map((d) => (
              <li key={d.good} className="py-2.5 sm:grid sm:grid-cols-2 sm:gap-6">
                <div>
                  <p className={STRONG}>{d.good}</p>
                  <p className={QUIET}>not “{d.poor}”</p>
                </div>
                <p className={SMALL}>{inline(d.why)}</p>
              </li>
            ))}
          </ul>
        </div>
      );

    case 'fixes':
      return (
        <dl className={ROWS}>
          {block.items.map((f) => (
            <div key={f.problem} className="py-3 sm:grid sm:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] sm:gap-6">
              <dt>
                <span className={`block ${STRONG}`}>{f.problem}</span>
                <span className={`block ${QUIET}`}>{inline(f.why)}</span>
              </dt>
              <dd className={`mt-1 sm:mt-0 ${SMALL}`}>{inline(f.fix)}</dd>
            </div>
          ))}
        </dl>
      );

    default:
      return null;
  }
};

/** Pictures stand alone; the text between two pictures goes together, with its notes beside it. */
const rowsOf = (blocks) => {
  const rows = [];
  for (const b of blocks) {
    if (b.type === 'shot') { rows.push({ shot: b }); continue; }
    let row = rows[rows.length - 1];
    if (!row || row.shot) { row = { text: [], notes: [] }; rows.push(row); }
    (b.type === 'callout' ? row.notes : row.text).push(b);
  }
  return rows;
};

const Row = ({ row }) => {
  if (row.shot) return <AnnotatedShot {...row.shot} grid={GRID} />;
  const notes = row.notes.map((b) => <Note key={b.title} block={b} />);
  if (!row.text.length) return <div className="max-w-[46rem] space-y-5">{notes}</div>;
  return (
    <div className={GRID}>
      <div className="min-w-0 space-y-6">{row.text.map((b, i) => <Block key={i} block={b} />)}</div>
      {notes.length > 0 && <div className="space-y-6">{notes}</div>}
    </div>
  );
};

/** Chapters and their topics in the order the author wrote them, numbered 1, 1.1, 1.2, 2 … */
export const chaptersOf = (article) => {
  const out = [];
  for (const s of article.sections) {
    let c = out.find((x) => x.name === s.group);
    if (!c) { c = { n: out.length + 1, name: s.group, topics: [] }; out.push(c); }
    c.topics.push({ ...s, no: `${c.n}.${c.topics.length + 1}` });
  }
  return out;
};

const HelpArticle = ({ article, onJump }) => (
  <article className="mx-auto w-full max-w-[70rem] pb-[30vh]">
    <header className={`pb-10 ${GRID}`}>
      <div>
        <h1 className="text-[34px] font-bold leading-tight tracking-tight text-slate-900 dark:text-white">{article.title}</h1>
        <p className="mt-3 max-w-[40rem] text-[17px] leading-8 text-slate-600 dark:text-slate-300">{article.summary}</p>
      </div>
      <nav aria-label="Common tasks" className="xl:col-span-2">
        <p className={`mb-2 ${SUB}`}>I want to…</p>
        <ul className="grid gap-x-10 border-t border-slate-200 dark:border-slate-800 sm:grid-cols-2">
          {article.tasks.map((t) => (
            <li key={t.text} className="border-b border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => onJump(t.to)} className="group flex w-full items-center gap-3 py-2.5 text-left text-[15px] text-slate-700 hover:text-blue-700 dark:text-slate-300 dark:hover:text-blue-400">
                <span className="min-w-0 flex-1">{t.text}</span>
                <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-600 dark:text-slate-600" />
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </header>

    {chaptersOf(article).map((c) => (
      <div key={c.name} className="pt-6">
        <h2 className="flex items-baseline gap-4 border-b-2 border-slate-900 pb-3 text-[24px] font-bold tracking-tight text-slate-900 dark:border-slate-200 dark:text-white">
          <span className="text-blue-600 dark:text-blue-400">{c.n}</span>{c.name}
        </h2>
        {c.topics.map((t, i) => (
          // Jumping to the first topic of a chapter keeps the chapter's name in view.
          <section key={t.id} id={t.id} data-topic className={`py-9 ${i ? 'scroll-mt-0' : 'scroll-mt-[76px]'}`}>
            <h3 className="flex items-baseline gap-3 text-[19px] font-semibold tracking-tight text-slate-900 dark:text-white">
              <span className="text-[15px] font-semibold tabular-nums text-blue-600 dark:text-blue-400">{t.no}</span>{t.title}
            </h3>
            {t.blurb && <p className="mb-6 mt-1.5 max-w-[46rem] text-[15.5px] leading-7 text-slate-500 dark:text-slate-400">{inline(t.blurb)}</p>}
            <div className="space-y-8">{rowsOf(t.blocks).map((r, i) => <Row key={i} row={r} />)}</div>
          </section>
        ))}
      </div>
    ))}
  </article>
);

export default HelpArticle;
