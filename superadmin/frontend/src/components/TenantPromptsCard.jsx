import React, { useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import { MessageSquare, Save, Loader2, Info, RotateCcw } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` });

/**
 * TenantPromptsCard — view / edit the per-tenant LLM prompts (Super Admin).
 * Pre-fills each editor with the tenant's ACTUAL default prompt (politician/party/
 * opposition already filled in; only auto-injected data like {{CONTENT}} and the
 * live {{CATEGORIES}} list remain as labelled placeholders). Saving a prompt that
 * still equals the default keeps the tenant on the built-in default (stored blank).
 *
 * Props: tenant, type ('political' | 'police'), apiBase, onSaved, showToast
 * Police has ONLY the classification prompt (no political-sentiment prompt).
 */
export default function TenantPromptsCard({ tenant, type, apiBase, onSaved, showToast }) {
  const ai = tenant?.ai_config || {};
  const isPolice = type === 'police';
  const [defaults, setDefaults] = useState({ classification_prompt: '', sentiment_prompt: '' });
  const [classification, setClassification] = useState('');
  const [sentiment, setSentiment] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Fetch the tenant's default prompts, then initialise editors with the tenant's
  // saved custom prompt (if any) or the default (so the box is never empty).
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    axios.get(`${API_URL}/api/tenants/${tenant.id}/${type}/default-prompts`, { headers: authHeaders() })
      .then((r) => {
        if (cancelled) return;
        const d = { classification_prompt: r.data?.classification_prompt || '', sentiment_prompt: r.data?.sentiment_prompt || '' };
        setDefaults(d);
        setClassification((ai.classification_prompt && ai.classification_prompt.trim()) ? ai.classification_prompt : d.classification_prompt);
        setSentiment((ai.sentiment_prompt && ai.sentiment_prompt.trim()) ? ai.sentiment_prompt : d.sentiment_prompt);
      })
      .catch(() => { /* fall back to saved/empty */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant.id, type]);

  const savedClass = (ai.classification_prompt && ai.classification_prompt.trim()) ? ai.classification_prompt : defaults.classification_prompt;
  const savedSent = (ai.sentiment_prompt && ai.sentiment_prompt.trim()) ? ai.sentiment_prompt : defaults.sentiment_prompt;
  const classIsDefault = classification === defaults.classification_prompt;
  const sentIsDefault = sentiment === defaults.sentiment_prompt;
  // Police: only the classification prompt is editable.
  const dirty = isPolice
    ? classification !== savedClass
    : (classification !== savedClass || sentiment !== savedSent);

  if (type !== 'political' && type !== 'police') return null;

  const save = useCallback(async () => {
    setSaving(true);
    try {
      // If a prompt still equals the default, store BLANK so the tenant tracks the
      // built-in default (and benefits if it improves later); else store the custom.
      await axios.put(apiBase, {
        ai_config: {
          ...(tenant.ai_config || {}),
          classification_prompt: classIsDefault ? '' : classification,
          // Political-only: target-aware sentiment prompt. Police has no such prompt.
          ...(isPolice ? {} : { sentiment_prompt: sentIsDefault ? '' : sentiment }),
        }
      }, { headers: authHeaders() });
      showToast && showToast('Prompts saved');
      onSaved && onSaved();
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'Failed to save prompts', 'error');
    } finally {
      setSaving(false);
    }
  }, [apiBase, tenant.ai_config, classification, sentiment, classIsDefault, sentIsDefault, onSaved, showToast]);

  const Editor = ({ label, hint, value, onChange, onReset, isDefault }) => (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
        <h4 className="text-sm font-bold text-gray-800">{label}</h4>
        <div className="flex items-center gap-2">
          {isDefault
            ? <span className="text-[10px] font-semibold text-gray-500 bg-gray-100 border border-gray-200 px-2 py-0.5 rounded-full">Default (unchanged)</span>
            : <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">Customised</span>}
          <button type="button" onClick={onReset} disabled={isDefault}
            className="flex items-center gap-1 text-[11px] font-semibold text-gray-500 hover:text-[#033A66] disabled:opacity-40">
            <RotateCcw className="h-3 w-3" /> Reset to default
          </button>
        </div>
      </div>
      <p className="text-[11px] text-gray-500 mb-2">{hint}</p>
      <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={16} spellCheck={false}
        className="w-full px-3 py-2 text-xs font-mono leading-relaxed border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] resize-y" />
    </div>
  );

  return (
    <div className="rounded-2xl border border-gray-200 bg-white overflow-hidden">
      <div className="flex items-center justify-between flex-wrap gap-3 px-5 py-4 border-b border-gray-100">
        <div className="flex items-center gap-2.5">
          <div className="h-10 w-10 rounded-xl bg-[#033A66]/10 flex items-center justify-center">
            <MessageSquare className="h-5 w-5 text-[#033A66]" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-gray-800">AI Classification</h3>
            <p className="text-xs text-gray-500">Review &amp; edit the exact prompts used to analyse this tenant's content.</p>
          </div>
        </div>
        <button onClick={save} disabled={!dirty || saving || loading}
          className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-50">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {saving ? 'Saving…' : 'Save Prompts'}
        </button>
      </div>

      {loading ? (
        <div className="p-10 flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#033A66]" /></div>
      ) : (
        <div className="p-5 space-y-4">
          <div className="flex items-start gap-2 text-[11px] text-gray-600 bg-blue-50/50 border border-blue-100 rounded-lg p-2.5">
            <Info className="h-3.5 w-3.5 text-blue-500 mt-0.5 flex-shrink-0" />
            {isPolice ? (
              <span>This is the real prompt sent to the model for this tenant. The only placeholders left are the parts injected automatically at runtime: <code className="font-mono">{'{{CONTENT}}'}</code> (the post) and <code className="font-mono">{'{{CATEGORIES}}'}</code> (this tenant's category list). <b>Keep them and the JSON output block</b> so analysis stays accurate.</span>
            ) : (
              <span>These are the real prompts sent to the model, with this tenant's politician/party/opposition already filled in. The only placeholders left are the parts injected automatically at runtime: <code className="font-mono">{'{{CONTENT}}'}</code> (the post), <code className="font-mono">{'{{CATEGORIES}}'}</code>/<code className="font-mono">{'{{TOPICS}}'}</code> (the fixed lists). <b>Keep them and the JSON output block</b> so analysis stays accurate.</span>
            )}
          </div>

          <Editor
            label={isPolice ? 'Classification Prompt — category + intent + sentiment + risk' : 'Classification Prompt — moderation category + grievance topic'}
            hint={isPolice ? 'Sent to llmService.categorizeText (monitoring) and the on-demand investigation analyser. Decides category, intent, sentiment & risk score.' : 'Sent to llmService.categorizeText. Decides the moderation category & grievance topic.'}
            value={classification} onChange={setClassification}
            onReset={() => setClassification(defaults.classification_prompt)} isDefault={classIsDefault}
          />
          {!isPolice && (
            <Editor
              label="Political Sentiment Prompt — pro/anti the politician"
              hint="Sent to the target-aware sentiment LLM. Decides the final stored sentiment for this tenant."
              value={sentiment} onChange={setSentiment}
              onReset={() => setSentiment(defaults.sentiment_prompt)} isDefault={sentIsDefault}
            />
          )}
        </div>
      )}
    </div>
  );
}
