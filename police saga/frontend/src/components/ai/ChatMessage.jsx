/**
 * One turn in the conversation: the bubble, its cited sources and the
 * follow-up suggestions underneath an answer.
 *
 * Sources are collapsed by default but never hidden. An answer in this product
 * is evidence an officer may act on, so the path from a claim to the record it
 * came from is always one click.
 */

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bot, User, ChevronDown, ExternalLink, Database, CornerDownRight, Copy, Check } from 'lucide-react';
import { cn } from '../../lib/utils';
import MessageContent from './MessageContent';

/** Enter animation. Kept short: a chat that animates slowly feels slow. */
const ENTER = {
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] },
};

function CopyButton({ text }) {
    const [copied, setCopied] = useState(false);
    if (!text) return null;
    return (
        <button
            type="button"
            title="Copy answer"
            onClick={async () => {
                try {
                    await navigator.clipboard.writeText(text);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1600);
                } catch { /* clipboard blocked — the answer is still selectable */ }
            }}
            className="rounded-md p-1 text-slate-400 opacity-0 transition-all hover:bg-slate-100 hover:text-slate-600 focus:opacity-100 group-hover:opacity-100 dark:hover:bg-slate-700 dark:hover:text-slate-200"
        >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
    );
}

function Sources({ sources }) {
    const [open, setOpen] = useState(false);
    if (!sources?.length) return null;

    return (
        <div className="mt-2.5 border-t border-slate-200/70 pt-2 dark:border-slate-700/70">
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 transition-colors hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
            >
                <Database className="h-3 w-3" />
                {sources.length} source{sources.length === 1 ? '' : 's'}
                <ChevronDown className={cn('h-3 w-3 transition-transform duration-200', open && 'rotate-180')} />
            </button>

            <AnimatePresence initial={false}>
                {open && (
                    <motion.ul
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2, ease: 'easeOut' }}
                        className="overflow-hidden"
                    >
                        <div className="mt-2 space-y-1.5">
                            {sources.slice(0, 8).map((src, i) => {
                                const url = src.url || src.link || src.content_url;
                                const label = src.title || src.collection || src.source_collection || `Record ${i + 1}`;
                                const preview = src.preview || src.text || '';
                                return (
                                    <li
                                        key={i}
                                        className="rounded-lg border border-slate-200/70 bg-slate-50/60 px-2.5 py-1.5 text-[11px] dark:border-slate-700/60 dark:bg-slate-800/50"
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="truncate font-medium text-slate-600 dark:text-slate-300">{label}</span>
                                            {url && (
                                                <a
                                                    href={url}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="inline-flex shrink-0 items-center gap-0.5 text-blue-600 hover:underline dark:text-blue-400"
                                                >
                                                    open <ExternalLink className="h-2.5 w-2.5" />
                                                </a>
                                            )}
                                        </div>
                                        {preview && (
                                            <p className="mt-0.5 line-clamp-2 text-slate-500 dark:text-slate-400">{preview}</p>
                                        )}
                                    </li>
                                );
                            })}
                        </div>
                    </motion.ul>
                )}
            </AnimatePresence>
        </div>
    );
}

export default function ChatMessage({ message, onFollowup, isLast }) {
    const isUser = message.role === 'user';

    return (
        <motion.div {...ENTER} className={cn('group flex gap-2.5', isUser ? 'justify-end' : 'justify-start')}>
            {!isUser && (
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 shadow-sm shadow-blue-500/20">
                    <Bot className="h-4 w-4 text-white" />
                </div>
            )}

            <div className={cn('min-w-0 max-w-[min(48rem,82%)]', isUser && 'flex flex-col items-end')}>
                <div
                    className={cn(
                        'rounded-2xl px-4 py-2.5 shadow-sm ring-1 transition-shadow',
                        isUser
                            ? 'rounded-br-md bg-gradient-to-br from-blue-600 to-indigo-600 text-white ring-blue-500/20'
                            : 'rounded-bl-md bg-white text-slate-700 ring-slate-200/70 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700/70'
                    )}
                >
                    <MessageContent content={message.content} isUser={isUser} />
                    {!isUser && <Sources sources={message.sources} />}
                </div>

                {/* Meta row: record count and copy, out of the way until hovered. */}
                {!isUser && (
                    <div className="mt-1 flex items-center gap-1.5 pl-1">
                        {typeof message.window === 'number' && (
                            <span className="text-[10px] text-slate-400 dark:text-slate-500">
                                {message.window.toLocaleString()} records in window
                            </span>
                        )}
                        <CopyButton text={message.content} />
                    </div>
                )}

                {/* Follow-ups only under the newest answer: older ones are history. */}
                {!isUser && isLast && message.followups?.length > 0 && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ delay: 0.15 }}
                        className="mt-2 flex flex-wrap gap-1.5 pl-1"
                    >
                        {message.followups.map((f) => (
                            <button
                                key={f}
                                type="button"
                                onClick={() => onFollowup?.(f)}
                                className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600 transition-all hover:-translate-y-px hover:border-blue-300 hover:text-blue-700 hover:shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-blue-700 dark:hover:text-blue-300"
                            >
                                <CornerDownRight className="h-3 w-3" />
                                {f}
                            </button>
                        ))}
                    </motion.div>
                )}
            </div>

            {isUser && (
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-200 dark:bg-slate-700">
                    <User className="h-4 w-4 text-slate-600 dark:text-slate-300" />
                </div>
            )}
        </motion.div>
    );
}
