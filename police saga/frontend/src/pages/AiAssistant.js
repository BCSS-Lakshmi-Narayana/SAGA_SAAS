/**
 * SOC-EYE AI assistant.
 *
 * This page owns conversation state and the request to /rag/query; everything
 * it renders lives in components/ai. The backend scopes every answer to the
 * caller's tenant and districts, so nothing here needs to filter results - but
 * nothing here may widen them either: the question goes out as typed.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bot, MessageSquare, Sparkles, Trash2, AlertCircle } from 'lucide-react';

import api from '../lib/api';
import { cn } from '../lib/utils';
import { useRbac } from '../contexts/RbacContext';
import SoceyeDailyReport from '../components/reports/SoceyeDailyReport';

import ChatMessage from '../components/ai/ChatMessage';
import ThinkingIndicator from '../components/ai/ThinkingIndicator';
import PromptGallery from '../components/ai/PromptGallery';
import Composer from '../components/ai/Composer';
import { WELCOME_MESSAGE, followupsFor } from '../components/ai/prompts';

const CHAT_STORAGE_KEY = 'soceye.ai.chat.v1';
const USE_DB_KEY = 'soceye.ai.useDb';
const MAX_PERSISTED_MESSAGES = 80;

/** localStorage is unavailable in private mode and can throw on read. */
const readStored = (key, fallback) => {
    try {
        const raw = window.localStorage.getItem(key);
        return raw === null ? fallback : raw;
    } catch {
        return fallback;
    }
};

export default function AiAssistant() {
    const { hasFeatureAccess } = useRbac();

    const [activeTab, setActiveTab] = useState('chat');
    const [messages, setMessages] = useState(() => {
        try {
            const parsed = JSON.parse(readStored(CHAT_STORAGE_KEY, 'null'));
            if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        } catch { /* corrupt entry - start fresh */ }
        return [WELCOME_MESSAGE];
    });
    const [input, setInput] = useState('');
    const [loading, setLoading] = useState(false);
    const [health, setHealth] = useState(null);
    const [windowDays, setWindowDays] = useState(7);
    const [useDb, setUseDb] = useState(() => readStored(USE_DB_KEY, 'true') !== 'false');

    const scrollRef = useRef(null);
    const abortRef = useRef(null);

    /* ─── tabs (RBAC-gated) ─── */
    const TABS = useMemo(() => ([
        { id: 'chat', featureId: 'ai_chat', label: 'AI Chat', icon: MessageSquare },
        { id: 'dsr', featureId: 'soceye_daily_report', label: 'Daily Report', icon: Sparkles },
    ].filter((tab) => hasFeatureAccess('/ai-assistant', tab.featureId))), [hasFeatureAccess]);

    const tabIds = TABS.map((t) => t.id).join(',');
    useEffect(() => {
        if (TABS.length && !TABS.some((tab) => tab.id === activeTab)) setActiveTab(TABS[0].id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tabIds]);

    /* ─── service health ─── */
    useEffect(() => {
        api.get('/rag/health')
            .then((r) => setHealth(r.data))
            .catch(() => setHealth({ healthy: false }));
    }, []);

    /* ─── persistence ─── */
    useEffect(() => {
        try {
            window.localStorage.setItem(
                CHAT_STORAGE_KEY,
                JSON.stringify(messages.slice(-MAX_PERSISTED_MESSAGES))
            );
        } catch { /* quota or private mode */ }
    }, [messages]);

    useEffect(() => {
        try { window.localStorage.setItem(USE_DB_KEY, String(useDb)); } catch { /* ignore */ }
    }, [useDb]);

    /* ─── keep the newest turn in view ─── */
    useEffect(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    }, [messages, loading]);

    /* ─── ask ─── */
    const sendQuery = useCallback(async (question) => {
        const q = (question || '').trim();
        if (!q || loading) return;

        setInput('');
        setMessages((m) => [...m, { role: 'user', content: q, ts: Date.now() }]);
        setLoading(true);

        const ctrl = new AbortController();
        abortRef.current = ctrl;

        try {
            // The signal belongs in axios's CONFIG argument. Passing it inside
            // the body - as this page did - sends it as a field and leaves the
            // request un-abortable, so Stop did nothing.
            const { data } = await api.post(
                '/rag/query',
                {
                    question: q,
                    collection: 'all',
                    top_k: 12,
                    time_window_days: useDb ? (windowDays || null) : null,
                    use_db: useDb,
                },
                { signal: ctrl.signal },
            );

            const answer = data.answer || '_(no answer)_';
            setMessages((m) => [...m, {
                role: 'assistant',
                content: answer,
                sources: data.sources || [],
                window: data.window_doc_count,
                followups: followupsFor(`${answer} ${q}`),
                ts: Date.now(),
            }]);
        } catch (e) {
            const aborted = e.name === 'AbortError' || e.name === 'CanceledError' || e.code === 'ERR_CANCELED';
            setMessages((m) => [...m, {
                role: 'assistant',
                content: aborted
                    ? '_(generation stopped)_'
                    : `**Something went wrong.** ${e?.response?.data?.detail || e.message}`,
                ts: Date.now(),
            }]);
        } finally {
            setLoading(false);
            abortRef.current = null;
        }
    }, [loading, windowDays, useDb]);

    const stopGenerating = useCallback(() => abortRef.current?.abort(), []);

    const clearChat = useCallback(() => {
        if (messages.length <= 1) return;
        if (!window.confirm('Clear the entire chat history?')) return;
        setMessages([WELCOME_MESSAGE]);
        try { window.localStorage.removeItem(CHAT_STORAGE_KEY); } catch { /* ignore */ }
    }, [messages.length]);

    const showStarters = messages.length === 1 && messages[0]?.role === 'assistant';
    const lastIndex = messages.length - 1;

    return (
        <div className="flex h-full min-h-0 flex-col bg-gradient-to-br from-slate-50 via-white to-blue-50/30 dark:from-slate-950 dark:via-slate-900 dark:to-blue-950/20">
            {/* ─── header ─────────────────────────────────────────────────── */}
            <header className="flex shrink-0 items-center gap-4 border-b border-slate-200/60 bg-white/80 px-5 py-3 backdrop-blur-xl dark:border-slate-700/50 dark:bg-slate-900/80">
                <div className="flex items-center gap-2.5">
                    <motion.div
                        initial={{ scale: 0.85, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ type: 'spring', stiffness: 260, damping: 20 }}
                        className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 via-blue-600 to-indigo-700 shadow-lg shadow-blue-500/20 ring-2 ring-blue-500/10"
                    >
                        <Bot className="h-5 w-5 text-white" />
                    </motion.div>
                    <div>
                        <p className="text-sm font-bold tracking-tight text-slate-800 dark:text-slate-100">SOC-EYE AI</p>
                        {health && (
                            <span className="mt-0.5 flex items-center gap-1">
                                <span className={cn('inline-block h-1.5 w-1.5 rounded-full', health.healthy ? 'animate-pulse bg-emerald-500' : 'bg-rose-500')} />
                                <span className={cn('text-[10px] font-medium', health.healthy ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                                    {health.healthy ? 'Online' : 'Service degraded'}
                                </span>
                            </span>
                        )}
                    </div>
                </div>

                {TABS.length > 1 && (
                    <nav className="flex items-center gap-0.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
                        {TABS.map(({ id, label, icon: Icon }) => (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setActiveTab(id)}
                                className={cn(
                                    'relative flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors',
                                    activeTab === id ? 'text-blue-700 dark:text-blue-300' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                                )}
                            >
                                {activeTab === id && (
                                    <motion.span
                                        layoutId="ai-tab-pill"
                                        className="absolute inset-0 rounded-lg bg-white shadow-sm dark:bg-slate-700"
                                        transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                                    />
                                )}
                                <span className="relative flex items-center gap-1.5">
                                    <Icon className="h-3.5 w-3.5" /> {label}
                                </span>
                            </button>
                        ))}
                    </nav>
                )}

                {activeTab === 'chat' && messages.length > 1 && (
                    <button
                        type="button"
                        onClick={clearChat}
                        className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                    >
                        <Trash2 className="h-3.5 w-3.5" /> Clear
                    </button>
                )}
            </header>

            {/* ─── body ───────────────────────────────────────────────────── */}
            <div className="min-h-0 flex-1 overflow-hidden">
                {activeTab === 'chat' && (
                    <div className="flex h-full min-h-0 flex-col">
                        {health && !health.healthy && (
                            <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-5 py-2 text-[11.5px] text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
                                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                                The intelligence service is not responding. Answers may be unavailable or incomplete.
                            </div>
                        )}

                        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
                            <div className="mx-auto w-full max-w-5xl space-y-4">
                                {messages.map((m, i) => (
                                    <ChatMessage
                                        key={`${m.ts || 'seed'}-${i}`}
                                        message={m}
                                        isLast={i === lastIndex && !loading}
                                        onFollowup={sendQuery}
                                    />
                                ))}

                                <AnimatePresence>
                                    {loading && <ThinkingIndicator grounded={useDb} />}
                                </AnimatePresence>

                                {showStarters && !loading && (
                                    <PromptGallery onPick={sendQuery} disabled={loading} />
                                )}
                            </div>
                        </div>

                        <Composer
                            value={input}
                            onChange={setInput}
                            onSend={() => sendQuery(input)}
                            onStop={stopGenerating}
                            loading={loading}
                            useDb={useDb}
                            onUseDbChange={setUseDb}
                            windowDays={windowDays}
                            onWindowChange={setWindowDays}
                        />
                    </div>
                )}

                {activeTab === 'dsr' && (
                    <div className="h-full overflow-y-auto">
                        <SoceyeDailyReport />
                    </div>
                )}
            </div>
        </div>
    );
}
