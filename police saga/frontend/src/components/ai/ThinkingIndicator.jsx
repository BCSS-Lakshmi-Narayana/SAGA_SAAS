/**
 * What the assistant is doing while a question is in flight.
 *
 * A grounded answer can take 30s. Cycling the real stages of the pipeline is
 * not decoration: it tells the officer the request is alive and roughly where
 * it is, which is the difference between waiting and reloading the page.
 */

import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Brain, Database, Search, BookOpen, Sparkles, Bot } from 'lucide-react';

const STAGES = [
    { icon: Brain, label: 'Understanding your question' },
    { icon: Database, label: 'Querying the live database' },
    { icon: Search, label: 'Searching across collections' },
    { icon: BookOpen, label: 'Reading the matching records' },
    { icon: Sparkles, label: 'Drafting the briefing' },
];

export default function ThinkingIndicator({ grounded = true }) {
    const [stage, setStage] = useState(0);

    useEffect(() => {
        // Hold on the last stage rather than looping back to "understanding",
        // which would read as if the request had restarted.
        const id = setInterval(
            () => setStage((s) => Math.min(s + 1, STAGES.length - 1)),
            grounded ? 2600 : 1400
        );
        return () => clearInterval(id);
    }, [grounded]);

    const { icon: Icon, label } = grounded
        ? STAGES[stage]
        : { icon: Sparkles, label: 'Thinking' };

    return (
        <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.2 }}
            className="flex gap-2.5"
        >
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 shadow-sm shadow-blue-500/20">
                <Bot className="h-4 w-4 text-white" />
            </div>

            <div className="flex items-center gap-2.5 rounded-2xl rounded-bl-md bg-white px-4 py-2.5 shadow-sm ring-1 ring-slate-200/70 dark:bg-slate-800 dark:ring-slate-700/70">
                <motion.span
                    key={label}
                    initial={{ scale: 0.8, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ duration: 0.2 }}
                >
                    <Icon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                </motion.span>

                <motion.span
                    key={`${label}-text`}
                    initial={{ opacity: 0, x: -4 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.2 }}
                    className="text-sm text-slate-600 dark:text-slate-300"
                >
                    {label}
                </motion.span>

                <span className="ml-0.5 flex items-end gap-0.5">
                    {[0, 1, 2].map((i) => (
                        <motion.span
                            key={i}
                            className="h-1 w-1 rounded-full bg-blue-500"
                            animate={{ y: [0, -3, 0], opacity: [0.4, 1, 0.4] }}
                            transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.15, ease: 'easeInOut' }}
                        />
                    ))}
                </span>
            </div>
        </motion.div>
    );
}
