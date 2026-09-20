/**
 * The empty state: six categories of investigation-grade starter questions.
 *
 * An officer opening a blank chat box has to invent a question and guess what
 * the assistant can answer. These tiles do both jobs, and they double as the
 * capability list.
 */

import React from 'react';
import { motion } from 'framer-motion';
import { ArrowUpRight } from 'lucide-react';
import { cn } from '../../lib/utils';
import { PROMPT_CATEGORIES, TONE } from './prompts';

// Tiles arrive in sequence rather than all at once, so the eye lands on the
// first card instead of six competing ones.
const CONTAINER = {
    hidden: { opacity: 0 },
    show: { opacity: 1, transition: { staggerChildren: 0.05, delayChildren: 0.05 } },
};
const CARD = {
    hidden: { opacity: 0, y: 14 },
    show: { opacity: 1, y: 0, transition: { duration: 0.28, ease: [0.22, 1, 0.36, 1] } },
};

export default function PromptGallery({ onPick, disabled }) {
    return (
        <motion.div variants={CONTAINER} initial="hidden" animate="show" className="mx-auto w-full max-w-5xl px-1 pb-4">
            <motion.div variants={CARD} className="mb-3 flex items-baseline justify-between px-1">
                <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Start an investigation</h2>
                <span className="text-[11px] text-slate-400 dark:text-slate-500">or type your own question</span>
            </motion.div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {PROMPT_CATEGORIES.map(({ title, tone, icon: Icon, blurb, prompts }) => {
                    const t = TONE[tone];
                    return (
                        <motion.div
                            key={title}
                            variants={CARD}
                            whileHover={{ y: -2 }}
                            transition={{ type: 'spring', stiffness: 300, damping: 24 }}
                            className={cn(
                                'group relative overflow-hidden rounded-xl border border-slate-200/80 bg-white/80 p-3 shadow-sm backdrop-blur-sm transition-all',
                                'dark:border-slate-700/60 dark:bg-slate-800/60',
                                t.ring, t.glow, 'hover:shadow-md'
                            )}
                        >
                            {/* Accent bar: grows on hover instead of sitting there permanently. */}
                            <span
                                className={cn(
                                    'absolute inset-x-0 top-0 h-0.5 origin-left scale-x-0 bg-gradient-to-r transition-transform duration-300 group-hover:scale-x-100',
                                    t.bar
                                )}
                            />

                            <div className="mb-2 flex items-center gap-2">
                                <span className={cn('flex h-7 w-7 items-center justify-center rounded-lg', t.chip)}>
                                    <Icon className="h-3.5 w-3.5" />
                                </span>
                                <div className="min-w-0">
                                    <p className={cn('text-xs font-semibold leading-none', t.title)}>{title}</p>
                                    <p className="mt-0.5 truncate text-[10px] text-slate-400 dark:text-slate-500">{blurb}</p>
                                </div>
                            </div>

                            <div className="space-y-1">
                                {prompts.map((p) => (
                                    <button
                                        key={p}
                                        type="button"
                                        disabled={disabled}
                                        onClick={() => onPick(p)}
                                        className="flex w-full items-start gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11.5px] leading-snug text-slate-600 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-700/60"
                                    >
                                        <span className="flex-1">{p}</span>
                                        <ArrowUpRight className="mt-0.5 h-3 w-3 shrink-0 text-slate-300 transition-colors group-hover:text-slate-400 dark:text-slate-600" />
                                    </button>
                                ))}
                            </div>
                        </motion.div>
                    );
                })}
            </div>
        </motion.div>
    );
}
