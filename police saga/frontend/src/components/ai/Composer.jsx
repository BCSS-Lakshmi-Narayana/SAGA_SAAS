/**
 * The input row: mode, retrieval window, the textarea and send/stop.
 *
 * The two controls that change what an answer MEANS - whether it is grounded in
 * the database, and how far back it looks - sit next to the box rather than in
 * a settings panel, because an answer read without knowing them is misleading.
 */

import React, { useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Send, Square, Database, MessageCircle, Clock } from 'lucide-react';
import { cn } from '../../lib/utils';
import { TIME_WINDOW_OPTIONS } from './prompts';

export default function Composer({
    value,
    onChange,
    onSend,
    onStop,
    loading,
    useDb,
    onUseDbChange,
    windowDays,
    onWindowChange,
}) {
    const ref = useRef(null);

    // Grow to roughly six lines, then scroll inside the box.
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    }, [value]);

    const onKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onSend();
        }
    };

    return (
        <div className="border-t border-slate-200/60 bg-white/80 px-4 py-3 backdrop-blur-xl dark:border-slate-700/50 dark:bg-slate-900/80">
            <div className="mx-auto w-full max-w-5xl">
                {/* ── mode + window ─────────────────────────────────────────── */}
                <div className="mb-2 flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={() => onUseDbChange(!useDb)}
                        title={useDb
                            ? 'Answers are grounded in the live database and cite the records they came from'
                            : 'General AI knowledge only. Nothing here comes from your data.'}
                        className={cn(
                            'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-all',
                            useDb
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700/60 dark:bg-emerald-950/40 dark:text-emerald-300'
                                : 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300'
                        )}
                    >
                        <motion.span
                            key={useDb ? 'db' : 'chat'}
                            initial={{ scale: 0.7, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            transition={{ duration: 0.18 }}
                            className="flex items-center"
                        >
                            {useDb ? <Database className="h-3.5 w-3.5" /> : <MessageCircle className="h-3.5 w-3.5" />}
                        </motion.span>
                        {useDb ? 'Live database' : 'General chat'}
                    </button>

                    <AnimatePresence initial={false}>
                        {useDb && (
                            <motion.div
                                initial={{ opacity: 0, width: 0 }}
                                animate={{ opacity: 1, width: 'auto' }}
                                exit={{ opacity: 0, width: 0 }}
                                transition={{ duration: 0.2 }}
                                className="flex items-center gap-1 overflow-hidden"
                            >
                                <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                <div className="flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
                                    {TIME_WINDOW_OPTIONS.map((o) => (
                                        <button
                                            key={o.value}
                                            type="button"
                                            title={o.label}
                                            onClick={() => onWindowChange(o.value)}
                                            className={cn(
                                                'relative rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                                                windowDays === o.value
                                                    ? 'text-slate-900 dark:text-white'
                                                    : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                                            )}
                                        >
                                            {windowDays === o.value && (
                                                <motion.span
                                                    layoutId="window-pill"
                                                    className="absolute inset-0 rounded-md bg-white shadow-sm dark:bg-slate-700"
                                                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                                                />
                                            )}
                                            <span className="relative">{o.short}</span>
                                        </button>
                                    ))}
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                {/* ── input ─────────────────────────────────────────────────── */}
                <div className="flex items-end gap-2">
                    <div className="relative flex-1">
                        <textarea
                            ref={ref}
                            rows={1}
                            value={value}
                            onChange={(e) => onChange(e.target.value)}
                            onKeyDown={onKeyDown}
                            placeholder={useDb
                                ? 'Ask about alerts, grievances, profiles, narratives…'
                                : 'Ask anything — this answer will not use your data'}
                            className="max-h-40 w-full resize-none overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 pr-16 text-sm transition-all placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 dark:border-slate-700 dark:bg-slate-800 dark:placeholder:text-slate-500 dark:focus:bg-slate-800"
                        />
                        <kbd className="pointer-events-none absolute bottom-3 right-3 hidden rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-400 sm:block dark:border-slate-600 dark:bg-slate-700 dark:text-slate-400">
                            ↵
                        </kbd>
                    </div>

                    <AnimatePresence mode="wait" initial={false}>
                        {loading ? (
                            <motion.button
                                key="stop"
                                type="button"
                                onClick={onStop}
                                initial={{ scale: 0.9, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0.9, opacity: 0 }}
                                transition={{ duration: 0.15 }}
                                className="inline-flex h-[46px] items-center gap-1.5 rounded-xl bg-rose-600 px-4 text-sm font-medium text-white shadow-sm transition-colors hover:bg-rose-700"
                            >
                                <Square className="h-4 w-4" fill="currentColor" />
                                <span className="hidden sm:inline">Stop</span>
                            </motion.button>
                        ) : (
                            <motion.button
                                key="send"
                                type="button"
                                onClick={onSend}
                                disabled={!value.trim()}
                                initial={{ scale: 0.9, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0.9, opacity: 0 }}
                                whileTap={{ scale: 0.96 }}
                                transition={{ duration: 0.15 }}
                                className="inline-flex h-[46px] items-center gap-1.5 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 px-4 text-sm font-medium text-white shadow-sm shadow-blue-500/20 transition-all hover:shadow-md hover:shadow-blue-500/30 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
                            >
                                <Send className="h-4 w-4" />
                                <span className="hidden sm:inline">Send</span>
                            </motion.button>
                        )}
                    </AnimatePresence>
                </div>

                {!useDb && (
                    <p className="mt-1.5 text-[10.5px] text-amber-600 dark:text-amber-400">
                        General chat: this answer will not use your data and cites nothing.
                    </p>
                )}
            </div>
        </div>
    );
}
