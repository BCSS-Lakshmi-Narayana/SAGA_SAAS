import React from 'react';
import { stanceClasses } from '../../lib/sentiment';

// Supportive, Opposing and the rest wear the same colours here as on the cards themselves.
const CHIP = {
  amber: 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
  blue: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800',
  muted: 'bg-white text-slate-500 border-dashed border-slate-300 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-600',
};

export const Chip = ({ tone, children }) => (
  <span className={`inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-[12px] font-semibold leading-5 ${CHIP[tone] || stanceClasses(tone)}`}>
    {children}
  </span>
);

// Minimal inline formatting so content stays plain data: **bold**, `code` and [[tone|Badge]].
const inline = (text) => {
  if (!text) return null;
  return String(text).split(/(\*\*[^*]+\*\*|`[^`]+`|\[\[\w+\|[^\]]+\]\])/g).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i} className="font-semibold text-slate-900 dark:text-slate-100">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[0.85em] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('[[')) {
      const [tone, label] = part.slice(2, -2).split('|');
      return <Chip key={i} tone={tone}>{label}</Chip>;
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
};

export default inline;
