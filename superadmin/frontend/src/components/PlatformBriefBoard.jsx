import React, { useState } from 'react';
import { Check, Copy, ChevronDown, ChevronUp, FileText } from 'lucide-react';
import { canonicalPlatform } from './socialPlatforms';

// Extracted from the creator's Assignments workspace so the AUCTION view can show the
// identical board. A creator decides what to bid based on what they would have to
// produce, so seeing the per-platform brief only after winning is too late.
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

// An override only counts as "custom" once it actually carries something. A row saved
// with every field blank is an empty shell — rendering it as a custom block would tell
// the creator to publish nothing, so it inherits the shared creative like any other.
const hasOverrideContent = (o) => !!(
  String(o?.title || '').trim() ||
  String(o?.contentType || '').trim() ||
  String(o?.caption || '').trim() ||
  (Array.isArray(o?.hashtags) && o.hashtags.filter(Boolean).length) ||
  (Array.isArray(o?.assets) && o.assets.length)
);

const withHash = (tags) => (tags || []).filter(Boolean).map((t) => (String(t).startsWith('#') ? String(t) : `#${t}`));

/**
 * One row per platform the creator is contracted to post on, each resolved to the copy
 * that will REALLY be published there.
 *
 * Fields fall back INDEPENDENTLY: a client who overrode only the caption still expects
 * the shared media to go out with it, so a per-field `inherited` flag rides along and
 * the row can say which parts were written for this platform and which came from above.
 */
const effectivePlatformBrief = (campaign) => {
  const platforms = (campaign?.platforms || []).filter(Boolean);
  if (!platforms.length) return [];
  const overrides = Array.isArray(campaign?.platformContent) ? campaign.platformContent : [];
  const shared = {
    title: campaign?.title || '',
    contentType: campaign?.mediaType || '',
    caption: campaign?.caption || '',
    hashtags: (campaign?.hashtags || []).filter(Boolean),
    assets: campaign?.assets || [],
  };

  return platforms.map((p) => {
    const key = canonicalPlatform(p).toLowerCase();
    const o = overrides.find((x) => x && canonicalPlatform(x.platform).toLowerCase() === key);
    const custom = hasOverrideContent(o);

    const ownTitle = custom ? String(o.title || '').trim() : '';
    const ownType = custom ? String(o.contentType || '').trim() : '';
    const ownCaption = custom ? String(o.caption || '').trim() : '';
    const ownTags = custom ? (o.hashtags || []).filter(Boolean) : [];
    const ownAssets = custom ? (o.assets || []).filter((a) => a && a.url) : [];

    return {
      platform: p,
      custom,
      title: ownTitle || shared.title,
      contentType: ownType || shared.contentType,
      caption: ownCaption || shared.caption,
      hashtags: ownTags.length ? ownTags : shared.hashtags,
      assets: ownAssets.length ? ownAssets : shared.assets,
      inherited: {
        title: !ownTitle,
        contentType: !ownType,
        caption: !ownCaption,
        hashtags: !ownTags.length,
        assets: !ownAssets.length,
      },
    };
  });
};

// Captions and tag blocks go out verbatim, so retyping them is a correctness risk and
// not just a chore. The text is also `select-all` in case the clipboard API is blocked.
const CopyBtn = ({ text, label }) => {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard?.writeText(text); } catch { /* select-all is the fallback */ }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <button type="button" onClick={copy}
      className="flex-shrink-0 inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-gray-500 dark:text-slate-400 hover:text-[#F97316] hover:border-[#F97316]/40 transition cursor-pointer">
      {done ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
      <span>{done ? 'Copied' : label}</span>
    </button>
  );
};

const InheritedTag = () => (
  <span className="ml-1 text-[9px] font-semibold normal-case tracking-normal text-gray-400 dark:text-slate-500">· from shared creative</span>
);

/**
 * "What gets posted where" — the awarded creator's answer to the only question they
 * have before publishing.
 *
 * The client can brief each platform differently (a reel on Instagram, a tweet on X),
 * and the creator is the person who actually posts, so an override hidden behind a
 * disclosure triangle is an override they will miss: the board is EXPANDED by default
 * and its single toggle collapses the whole thing, never one platform at a time.
 * EVERY contracted platform is listed, including the ones running on the shared
 * creative — "use the general copy here" is a decision the creator must see stated,
 * not an absence they are left to infer.
 */
const PlatformBriefBoard = ({ campaign }) => {
  const [open, setOpen] = useState(true);
  const rows = effectivePlatformBrief(campaign);
  // Nothing to say: no platforms contracted, or a brief carrying neither an override
  // nor any shared copy to inherit — a board of empty rows would be pure noise.
  if (!rows.length || !rows.some((r) => r.custom || r.caption || r.hashtags.length || r.assets.length)) return null;

  const customCount = rows.filter((r) => r.custom).length;

  return (
    <div className="bg-white dark:bg-[#162033] rounded-xl border border-[#EAECEF] dark:border-slate-800 p-8 shadow-xs space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <Send className="h-4.5 w-4.5 text-[#F97316]" />
            <span>What gets posted where</span>
          </h3>
          <p className="text-[11px] font-semibold text-gray-400 dark:text-slate-500 mt-1">
            {customCount
              ? `${customCount} of ${rows.length} platform${rows.length === 1 ? '' : 's'} has its own copy — publish each one exactly as written.`
              : 'Every platform runs on the shared campaign creative.'}
          </p>
        </div>
        <button type="button" onClick={() => setOpen((o) => !o)}
          className="flex-shrink-0 inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[10px] font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400 hover:text-[#F97316] hover:border-[#F97316]/40 transition cursor-pointer">
          {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          <span>{open ? 'Hide' : `Show all ${rows.length}`}</span>
        </button>
      </div>

      {open && (
        <div className="space-y-3">
          {rows.map((r, idx) => {
            const tagLine = withHash(r.hashtags).join(' ');
            return (
              <div key={`${r.platform}-${idx}`}
                className={`rounded-xl border p-4 space-y-3 ${r.custom
                  ? 'border-[#F97316]/30 dark:border-[#F97316]/25 bg-orange-50/40 dark:bg-orange-950/10'
                  : 'border-slate-100 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/20'}`}>

                {/* Platform first, then how it was briefed — the reader is scanning for
                    "is the X copy right?", so both must land in one glance. */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-gray-900 dark:text-slate-100 uppercase tracking-wider">{r.platform}</span>
                  {r.custom ? (
                    <span className="text-[9px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full bg-[#F97316]/10 text-[#F97316] border border-[#F97316]/20">
                      Custom
                    </span>
                  ) : (
                    <span className="text-[9px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full bg-slate-500/10 text-gray-400 dark:text-slate-500 border border-slate-200 dark:border-slate-700">
                      Uses shared creative
                    </span>
                  )}
                  {r.contentType && (
                    <span className="text-[9px] font-bold uppercase tracking-wide px-2 py-0.5 rounded bg-slate-500/10 text-gray-500 dark:text-slate-400">
                      {r.contentType}
                    </span>
                  )}
                </div>

                {r.title && (
                  <p className={`text-sm leading-snug ${r.custom && !r.inherited.title
                    ? 'font-bold text-gray-900 dark:text-slate-100'
                    : 'font-semibold text-gray-500 dark:text-slate-400'}`}>
                    {r.title}
                    {r.custom && r.inherited.title && <InheritedTag />}
                  </p>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">
                      Caption to post{r.custom && r.inherited.caption && <InheritedTag />}
                    </p>
                    {!!r.caption && <CopyBtn text={r.caption} label="Copy caption" />}
                  </div>
                  {r.caption ? (
                    <p className={`text-xs leading-relaxed whitespace-pre-wrap select-all rounded-lg border p-3 ${r.custom && !r.inherited.caption
                      ? 'bg-white dark:bg-[#162033] border-[#F97316]/20 text-gray-800 dark:text-slate-200'
                      : 'bg-white/60 dark:bg-slate-900/30 border-slate-100 dark:border-slate-800 text-gray-500 dark:text-slate-400'}`}>
                      {r.caption}
                    </p>
                  ) : (
                    <p className="text-[11px] text-gray-400 dark:text-slate-500 italic">
                      No caption supplied — follow the campaign guidelines above.
                    </p>
                  )}
                </div>

                {!!r.hashtags.length && (
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">
                        Hashtags{r.custom && r.inherited.hashtags && <InheritedTag />}
                      </p>
                      <CopyBtn text={tagLine} label="Copy tags" />
                    </div>
                    <div className="flex flex-wrap gap-1.5 select-all">
                      {withHash(r.hashtags).map((h, i) => (
                        <span key={i}
                          className={`text-[10px] font-bold px-2 py-0.5 rounded border ${r.custom && !r.inherited.hashtags
                            ? 'bg-orange-500/10 text-[#F97316] border-[#F97316]/10'
                            : 'bg-slate-500/10 text-gray-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'}`}>
                          {h}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {!!r.assets.length && (
                  <div>
                    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider mb-1.5">
                      Media{r.custom && r.inherited.assets && <InheritedTag />}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {r.assets.map((asset, i) => {
                        const src = asset.url?.startsWith('/uploads') ? `${API_URL}${asset.url}` : asset.url;
                        return (
                          <a key={i} href={src} target="_blank" rel="noreferrer"
                            title={asset.originalName || asset.type || 'Asset'}
                            className={`h-14 w-14 rounded-lg border overflow-hidden flex items-center justify-center bg-white dark:bg-slate-900/40 text-gray-400 hover:border-[#F97316]/40 transition ${r.custom && !r.inherited.assets ? 'border-[#F97316]/20' : 'border-slate-200 dark:border-slate-700 opacity-80'}`}>
                            {asset.type === 'image' ? (
                              <img src={src} alt={asset.originalName || 'Campaign asset'} className="h-full w-full object-cover" />
                            ) : (
                              <FileText className="h-4 w-4" />
                            )}
                          </a>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const WorkflowStep = ({ num, title, desc }) => (
  <div className="flex flex-col items-center text-center max-w-[140px] space-y-2 opacity-50 dark:opacity-40">
    <div className="h-9 w-9 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-xs font-bold text-gray-500 dark:text-slate-400">
      {num}
    </div>
    <div className="space-y-0.5">
      <p className="text-[11px] font-bold text-gray-800 dark:text-slate-200">{title}</p>
      <p className="text-[9px] text-gray-400 dark:text-slate-500 leading-tight">{desc}</p>
    </div>
  </div>
);

export default PlatformBriefBoard;
export { effectivePlatformBrief };
