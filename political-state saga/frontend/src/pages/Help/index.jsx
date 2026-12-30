import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search, BookOpen, ChevronDown } from 'lucide-react';
import { useRbac } from '../../contexts/RbacContext';
import { currentAppName } from '../../lib/brandTheme';
import HelpArticle, { chaptersOf } from './HelpArticle';
import inline from './inline';
import alerts from './content/alerts';
import brief from './content/brief';
import mentions from './content/mentions';

/**
 * One article per module, in the order of the menu. `page` is the module's address: a reader sees
 * help only for the modules they can open (`accessVia` when several pages open the module). The text is shared by every tenant, so
 * it never names a party, a person or a state.
 */
const ARTICLES = [brief, mentions, alerts];

// All the words of a section, so search looks inside the content and not only at headings.
const NOT_WORDS = new Set(['icon', 'type', 'tone', 'side', 'src', 'id']);
const wordsOf = (v) => {
  if (typeof v === 'string') return v.replace(/\[\[\w+\|([^\]]+)\]\]/g, '$1').replace(/[*`]/g, '');
  if (Array.isArray(v)) return v.map(wordsOf).join(' ');
  if (v && typeof v === 'object') return Object.keys(v).filter((k) => !NOT_WORDS.has(k)).map((k) => wordsOf(v[k])).join(' ');
  return '';
};
const sectionText = (section) => wordsOf(section).toLowerCase();

const searchBox = 'w-full rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-[13.5px] outline-none placeholder:text-slate-400 focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900';

const Arrow = ({ open }) => <ChevronDown className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} />;

/** One branch of the tree in the side list: a line down from the parent and a short one across to the child. */
const Branch = ({ last, children }) => (
  <li className="relative pl-4">
    <span aria-hidden="true" className={`absolute left-0 top-0 w-px bg-slate-200 dark:bg-slate-700 ${last ? 'h-[15px]' : 'h-full'}`} />
    <span aria-hidden="true" className="absolute left-0 top-[15px] h-px w-2.5 bg-slate-200 dark:bg-slate-700" />
    {children}
  </li>
);

const HelpGuide = () => {
  const { hasAccess } = useRbac();
  const articles = useMemo(() => ARTICLES.filter((a) => (a.accessVia || [a.page]).some(hasAccess)), [hasAccess]);
  const [query, setQuery] = useState('');
  const [reading, setReading] = useState(null); // the topic now on the screen
  // What the reader opened or closed in the side list. Anything untouched follows the page:
  // the open module, and the chapter being read.
  const [toggled, setToggled] = useState({});
  const main = useRef(null);
  const side = useRef(null);

  // The chosen topic is in the address, so a reload or a shared link opens at the same place.
  const [params, setParams] = useSearchParams();
  const article = articles.find((a) => a.id === params.get('module')) || articles[0];
  const target = useRef(params.get('topic')); // where the page should open
  const chapters = useMemo(() => (article ? chaptersOf(article) : []), [article]);
  const q = query.trim().toLowerCase();
  const chapterNow = chapters.find((c) => c.topics.some((t) => t.id === reading)) || chapters[0];
  const isOpen = (key, byDefault) => toggled[key] ?? byDefault;
  const toggle = (key, byDefault) => setToggled((cur) => ({ ...cur, [key]: !(cur[key] ?? byDefault) }));

  const scrollTo = (id, behavior) => {
    const el = id && document.getElementById(id);
    if (el) el.scrollIntoView({ block: 'start', behavior }); else main.current?.scrollTo({ top: 0 });
  };
  const jump = (id, moduleId = article.id) => {
    target.current = id;
    // Going somewhere opens it in the side list again, even if it had been closed.
    setToggled((cur) => Object.fromEntries(Object.entries(cur).filter(([, open]) => open)));
    setQuery('');
    setParams(id ? { module: moduleId, topic: id } : { module: moduleId }, { replace: true });
    if (!q && moduleId === article.id) scrollTo(id, 'smooth');
  };
  // Opening a module, or coming back from the search results, puts the page at the chosen topic.
  const searching = !!q;
  useEffect(() => { if (!searching) scrollTo(target.current, 'auto'); }, [article, searching]);

  // The side list follows the reader.
  const follow = () => {
    const top = main.current.getBoundingClientRect().top + 120;
    let now = null;
    for (const el of main.current.querySelectorAll('[data-topic]')) { if (el.getBoundingClientRect().top <= top) now = el.id; else break; }
    setReading(now);
  };
  useEffect(() => { side.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' }); }, [reading]);

  const matches = useMemo(() => (q
    ? articles.flatMap((a) => chaptersOf(a).flatMap((c) => c.topics).filter((t) => sectionText(t).includes(q)).map((t) => ({ article: a, topic: t })))
      // A topic named after the word comes before one that only mentions it.
      .sort((x, y) => y.topic.title.toLowerCase().includes(q) - x.topic.title.toLowerCase().includes(q))
    : []), [q, articles]);

  const search = (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
      <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the guide" aria-label="Search the guide" className={searchBox} />
    </div>
  );

  if (!article) return <p className="p-8 text-slate-500">There is no guide yet for the pages you can open.</p>;

  return (
    <div className="flex h-full min-h-0 bg-white dark:bg-slate-950">
      <aside ref={side} className="thin-scrollbar hidden w-[280px] shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50/70 px-4 py-6 lg:block dark:border-slate-800 dark:bg-slate-900/40">
        <h2 className="mb-4 px-2 text-[14px] font-semibold text-slate-900 dark:text-white">{currentAppName()} Guide</h2>
        {search}
        <nav className="mt-5" aria-label="Guide">
          {articles.map((a) => {
            const Icon = a.icon || BookOpen;
            const current = a === article;
            const open = current && isOpen(a.id, true);
            return (
              <div key={a.id} className="mb-1.5">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => { if (current) { toggle(a.id, true); } else { setToggled({}); jump(null, a.id); } }}
                  className="flex w-full items-center gap-2.5 px-2 py-1.5 text-left text-[14.5px] font-bold text-slate-900 hover:text-blue-700 dark:text-white dark:hover:text-blue-400"
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">{a.title}</span>
                  <Arrow open={open} />
                </button>
                {open && (
                  <ul className="mb-3 ml-[15px]">
                    {chapters.map((c, ci) => {
                      const key = `${a.id}/${c.n}`;
                      const byDefault = c === chapterNow;
                      const shown = isOpen(key, byDefault);
                      return (
                        <Branch key={key} last={ci === chapters.length - 1}>
                          <button type="button" aria-expanded={shown} onClick={() => toggle(key, byDefault)} className="flex w-full items-start gap-2 px-1.5 py-[5px] text-left text-[13.5px] leading-5 text-slate-700 hover:text-blue-700 dark:text-slate-300 dark:hover:text-blue-400">
                            <span className="text-slate-400">{c.n}</span>
                            <span className="min-w-0 flex-1">{c.name}</span>
                            <Arrow open={shown} />
                          </button>
                          {shown && (
                            <ul className="ml-[10px] pb-1.5">
                              {c.topics.map((t, ti) => {
                                const on = t.id === reading && !q;
                                return (
                                  <Branch key={t.id} last={ti === c.topics.length - 1}>
                                    <button
                                      type="button"
                                      onClick={() => jump(t.id)}
                                      aria-current={on ? 'true' : undefined}
                                      className={`block w-full px-1.5 py-[5px] text-left text-[13px] leading-5 ${on
                                        ? 'font-medium text-blue-700 dark:text-blue-400'
                                        : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'}`}
                                    >
                                      {t.title}
                                    </button>
                                  </Branch>
                                );
                              })}
                            </ul>
                          )}
                        </Branch>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </nav>
      </aside>

      <main ref={main} onScroll={follow} className="thin-scrollbar min-w-0 flex-1 overflow-y-auto px-5 py-6 lg:px-12 lg:py-10">
        {/* On a phone the side list is hidden: search and a topic picker take its place. */}
        <div className="mb-7 space-y-2 lg:hidden">
          {search}
          <select
            aria-label="Topic"
            value=""
            onChange={(e) => { const [m, t] = e.target.value.split('/'); jump(t, m); }}
            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-[14px] dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="" disabled>Go to a topic</option>
            {articles.map((a) => <optgroup key={a.id} label={a.title}>{chaptersOf(a).flatMap((c) => c.topics).map((t) => <option key={t.id} value={`${a.id}/${t.id}`}>{t.no} {t.title}</option>)}</optgroup>)}
          </select>
        </div>

        {q ? (
          <div className="mx-auto max-w-[54rem]">
            <h1 className="mb-4 text-[20px] font-semibold text-slate-900 dark:text-white">{matches.length} result{matches.length === 1 ? '' : 's'} for “{query}”</h1>
            {matches.length === 0 && <p className="text-[15px] text-slate-500">Nothing found. Try a different word.</p>}
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {matches.map((m) => (
                <li key={`${m.article.id}-${m.topic.id}`}>
                  <button type="button" onClick={() => jump(m.topic.id, m.article.id)} className="group w-full py-3 text-left">
                    <span className="block text-[15px] font-medium text-slate-900 group-hover:text-blue-700 dark:text-slate-100 dark:group-hover:text-blue-400">{m.article.title} {m.topic.no} · {m.topic.title}</span>
                    <span className="block text-[14px] text-slate-500 dark:text-slate-400">{inline(m.topic.blurb)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : <HelpArticle key={article.id} article={article} onJump={jump} />}
      </main>
    </div>
  );
};

export default HelpGuide;
