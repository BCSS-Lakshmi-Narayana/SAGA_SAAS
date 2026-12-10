/**
 * ConfigurationDiagnostics — the two checks an operator runs before trusting a tenant's
 * setup (tracker T3.1).
 *
 * Both probes exist because their failures are silent. An unconfigured geography tags
 * nothing, so every constituency-scoped screen is empty and looks exactly like "the
 * monitors have not run yet". A model server that answers but holds its model on the CPU
 * reports itself healthy while analysis takes minutes per post.
 *
 * Nothing on this screen writes configuration, so running a probe can never be the cause
 * of the problem it was opened to investigate.
 *
 * The two result blocks are separate exported components on purpose: there is no jsdom
 * suite here, so the only way to prove they survive a malformed payload is to render them
 * directly. See tests/settingsDiagnosticsPanels.test.js.
 */
import React, { useState } from 'react';
import {
    MapPin, Cpu, Loader2, CheckCircle2, AlertTriangle, XCircle, Play, Info,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { Card } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Label } from '../components/ui/label';

const LEVEL_ICON = {
    ok: <CheckCircle2 size={14} className="text-green-600 shrink-0 mt-0.5" />,
    warn: <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />,
    error: <XCircle size={14} className="text-red-600 shrink-0 mt-0.5" />,
};

const LEVEL_TEXT = { ok: 'text-gray-700', warn: 'text-amber-800', error: 'text-red-800' };

/** A value the pipeline did not find prints as an em dash, never as a blank or a zero. */
const Field = ({ label, value }) => (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
        <span className="text-gray-500">{label}</span>
        <span className="font-medium text-gray-900 text-right">{value || '—'}</span>
    </div>
);

/**
 * The classifier verdict.
 *
 * Three distinct outcomes, and conflating any two of them misdirects the operator:
 * the request was rejected, the tenant has no geography at all, or the classifier ran
 * and this text names no configured place.
 */
const ClassificationResult = ({ classification }) => {
    if (!classification) return null;

    if (classification.ok === false) {
        return (
            <div className="mt-4 pt-4 border-t border-gray-100">
                <p className="text-sm text-amber-800">{classification.message}</p>
            </div>
        );
    }

    const detected = classification.detected || {};

    return (
        <div className="mt-4 pt-4 border-t border-gray-100">
            {/* An unconfigured tenant is said to be unconfigured. Reporting it as
                "no location found" sends the operator after a classifier bug instead
                of a config gap. */}
            {classification.warning && (
                <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg mb-3">
                    <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                    <p className="text-xs text-amber-900">{classification.warning}</p>
                </div>
            )}

            {!classification.warning && (
                <p className={`text-sm font-medium mb-2 ${classification.matched ? 'text-green-700' : 'text-gray-600'}`}>
                    {classification.matched
                        ? 'Matched a location'
                        : 'No location found in this text — the classifier ran, and this text names no configured place.'}
                </p>
            )}

            <dl className="divide-y divide-gray-100">
                <Field label="Constituency" value={detected.constituency} />
                <Field label="District" value={detected.district} />
                <Field label="Village / mandal" value={detected.village} />
            </dl>

            <p className="text-[11px] text-gray-400 mt-3">
                Config: {classification.config_summary?.assembly_segments ?? 0} assembly segment(s),{' '}
                {classification.config_summary?.villages ?? 0} village(s).
            </p>
        </div>
    );
};

/** The model-server verdict. */
const ProbeResult = ({ probe }) => {
    if (!probe) return null;

    const checks = Array.isArray(probe.checks) ? probe.checks : [];
    const installed = Array.isArray(probe.installed_models) ? probe.installed_models : [];

    return (
        <div className="mt-4 pt-4 border-t border-gray-100">
            <div className="flex items-center gap-2 mb-3">
                {probe.ok
                    ? <CheckCircle2 size={16} className="text-green-600" />
                    : <XCircle size={16} className="text-red-600" />}
                <span className={`text-sm font-semibold ${probe.ok ? 'text-green-700' : 'text-red-700'}`}>
                    {probe.ok ? 'Usable' : 'Not usable'}
                </span>
            </div>

            <ul className="space-y-2 mb-3">
                {checks.map((c, i) => (
                    <li key={i} className="flex items-start gap-2">
                        {LEVEL_ICON[c?.level] || LEVEL_ICON.warn}
                        <span className={`text-xs ${LEVEL_TEXT[c?.level] || 'text-gray-700'}`}>
                            {c?.message || ''}
                        </span>
                    </li>
                ))}
            </ul>

            <dl className="divide-y divide-gray-100">
                <Field label="Server" value={probe.base_url} />
                <Field label="Configured model" value={probe.configured_model} />
                <Field
                    label="In VRAM"
                    /* null means "could not tell", which is NOT the same as "no" — and
                       printing "No" for unknown would send someone restarting a healthy
                       server. */
                    value={probe.in_vram === null || probe.in_vram === undefined
                        ? 'Unknown'
                        : probe.in_vram ? 'Yes' : 'No — on CPU'}
                />
                {probe.generated && (
                    <Field
                        label="Generation"
                        value={`${probe.generated.total_ms ?? '—'} ms${
                            probe.generated.load_ms ? ` (${probe.generated.load_ms} ms load)` : ''}`}
                    />
                )}
            </dl>

            {installed.length > 0 && (
                <p className="text-[11px] text-gray-400 mt-3">Installed: {installed.join(', ')}</p>
            )}
        </div>
    );
};

const ConfigurationDiagnostics = () => {
    const [text, setText] = useState('');
    const [classifying, setClassifying] = useState(false);
    const [classification, setClassification] = useState(null);

    const [probing, setProbing] = useState(false);
    const [probe, setProbe] = useState(null);

    const runClassifier = async () => {
        if (!text.trim()) {
            toast.error('Paste some text to classify.');
            return;
        }
        try {
            setClassifying(true);
            const res = await api.post('/settings/classify-location', { text });
            setClassification(res.data);
        } catch (error) {
            // A 400 carries the service's own explanation; prefer it over a generic line.
            const payload = error.response?.data;
            if (payload && typeof payload === 'object' && 'ok' in payload) {
                setClassification(payload);
            } else {
                toast.error(payload?.message || 'The classifier preview failed.');
            }
        } finally {
            setClassifying(false);
        }
    };

    const runProbe = async (generate = false) => {
        try {
            setProbing(true);
            const res = await api.post('/settings/test-ollama', { generate });
            setProbe(res.data);
        } catch (error) {
            toast.error(error.response?.data?.message || 'The model-server check failed to run.');
        } finally {
            setProbing(false);
        }
    };

    return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* ── Location classifier preview ─────────────────────────────────── */}
            <Card className="p-4">
                <div className="flex items-start gap-2 mb-1">
                    <MapPin size={16} className="text-indigo-600 mt-0.5" />
                    <div>
                        <h3 className="text-sm font-semibold text-gray-900">Location classifier</h3>
                        <p className="text-xs text-gray-500 mt-0.5">
                            Runs this tenant&apos;s own classifier over text you paste, using the same config the
                            ingestion pipeline uses.
                        </p>
                    </div>
                </div>

                <div className="mt-3">
                    <Label className="text-xs">Sample text</Label>
                    <textarea
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        rows={4}
                        placeholder="Paste a post, a complaint, or any text that should name a place…"
                        className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-lg text-sm resize-y"
                    />
                </div>

                <Button onClick={runClassifier} disabled={classifying} size="sm" className="mt-3">
                    {classifying
                        ? <Loader2 size={14} className="animate-spin mr-1.5" />
                        : <Play size={14} className="mr-1.5" />}
                    Classify
                </Button>

                <ClassificationResult classification={classification} />
            </Card>

            {/* ── Model server ────────────────────────────────────────────────── */}
            <Card className="p-4">
                <div className="flex items-start gap-2 mb-1">
                    <Cpu size={16} className="text-indigo-600 mt-0.5" />
                    <div>
                        <h3 className="text-sm font-semibold text-gray-900">Model server</h3>
                        <p className="text-xs text-gray-500 mt-0.5">
                            Checks three separate things: the server answers, the configured model is installed, and
                            it is resident in VRAM rather than on the CPU.
                        </p>
                    </div>
                </div>

                <div className="flex items-start gap-2 p-3 bg-gray-50 border border-gray-200 rounded-lg mt-3">
                    <Info size={13} className="text-gray-400 shrink-0 mt-0.5" />
                    <p className="text-[11px] text-gray-600">
                        The check itself costs nothing — it only reads server metadata. &ldquo;Check and
                        generate&rdquo; additionally runs one tiny prompt, which uses the shared GPU.
                    </p>
                </div>

                <div className="flex gap-2 mt-3">
                    <Button onClick={() => runProbe(false)} disabled={probing} size="sm">
                        {probing
                            ? <Loader2 size={14} className="animate-spin mr-1.5" />
                            : <Play size={14} className="mr-1.5" />}
                        Check
                    </Button>
                    <Button onClick={() => runProbe(true)} disabled={probing} size="sm" variant="outline">
                        Check and generate
                    </Button>
                </div>

                <ProbeResult probe={probe} />
            </Card>
        </div>
    );
};

export const helpers = { LEVEL_TEXT };
export const panels = { Field, ClassificationResult, ProbeResult };

export default ConfigurationDiagnostics;
