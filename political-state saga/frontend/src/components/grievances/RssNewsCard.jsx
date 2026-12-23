import React, { useState } from 'react';
import { Calendar, MapPin, ExternalLink, Rss, Globe, Tag, Clock, Trash2, BookOpen, Languages, Loader2 } from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '../../lib/utils';
import { getNewsStance, getNewsSentiment, needsReview } from '../../lib/sentiment';
import { VerdictBadge } from '../StanceBadge';
import { languageChip } from '../../lib/tenantLanguages';
import api from '../../lib/api';
import { toast } from 'sonner';

const CATEGORY_CONFIG = {
  crime:       { label: 'Crime',       color: 'bg-red-500    text-white' },
  politics:    { label: 'Politics',    color: 'bg-blue-600   text-white' },
  development: { label: 'Development', color: 'bg-emerald-600 text-white' },
  agriculture: { label: 'Agriculture', color: 'bg-amber-500  text-white' },
  health:      { label: 'Health',      color: 'bg-pink-500   text-white' },
  education:   { label: 'Education',   color: 'bg-indigo-600 text-white' },
  law_order:   { label: 'Law & Order', color: 'bg-orange-500 text-white' },
  accident:    { label: 'Accident',    color: 'bg-rose-600   text-white' },
  sports:      { label: 'Sports',      color: 'bg-teal-600   text-white' },
  culture:     { label: 'Culture',     color: 'bg-purple-600 text-white' },
  general:     { label: 'General',     color: 'bg-slate-500  text-white' },
};

/*
 * The language chip comes from lib/tenantLanguages. The table that used to live
 * here held four codes and fell back to EN, so an article in any other language
 * this client monitors was labelled English. See that file.
 */

/*
 * The old SENTIMENT_CONFIG chip lived here and read `analysis.sentiment` — the tone of
 * the HEADLINE. That cannot answer the question a user actually has of a news article:
 * is this good or bad for us? "CM's rival charged with fraud" is negative text and good
 * news for a client opposing that rival, and this card used to paint it red.
 *
 * The verdict now comes from `analysis.stance` via lib/sentiment.js and renders through
 * the shared StanceBadge, so this card, the alert cards and the mention cards cannot
 * disagree about the same story.
 */

function timeAgo(date) {
  if (!date) return '';
  const diff = Date.now() - new Date(date).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export const RssNewsCard = ({ article, onReadMore, onDelete, canDelete }) => {
  const [imgError, setImgError] = useState(false);
  // On-demand translation, the same service the alert cards use (no extra AI key).
  const [translated, setTranslated] = useState(null);
  const [showTranslated, setShowTranslated] = useState(false);
  const [translating, setTranslating] = useState(false);

  const pubDate       = article.published_date ? new Date(article.published_date) : null;
  const baseTitle     = article.title_english || article.title;
  const baseSummary   = article.summary_english || article.summary || article.content;
  const displayTitle  = showTranslated && translated ? translated.title : baseTitle;
  const displaySummary = showTranslated && translated ? translated.summary : baseSummary;
  // Offered when the article is not English and the engine stored no English copy.
  const canTranslate  = !!article.language && article.language !== 'en' && !article.title_english;

  // Google News titles end in " - <publisher>". Sent whole, Google Translate can return
  // only that suffix ("- NTV Telugu"), so the headline goes alone and the name is re-attached.
  const splitPublisher = (title) => {
    const i = String(title || '').lastIndexOf(' - ');
    return i > 0 ? [title.slice(0, i), title.slice(i)] : [title, ''];
  };

  const handleTranslate = async (e) => {
    e.stopPropagation();
    if (translated) { setShowTranslated((v) => !v); return; }
    setTranslating(true);
    try {
      const [head, publisher] = splitPublisher(baseTitle);
      const [t, s] = await Promise.all([
        api.post('/alerts/translate', { text: head }),
        baseSummary ? api.post('/alerts/translate', { text: String(baseSummary).slice(0, 2000) }) : null,
      ]);
      setTranslated({ title: t.data.translatedText ? t.data.translatedText + publisher : baseTitle, summary: s ? (s.data.translatedText || baseSummary) : baseSummary });
      setShowTranslated(true);
    } catch (err) {
      toast.error('Translation failed. Please try again.');
    } finally {
      setTranslating(false);
    }
  };
  const catConfig     = CATEGORY_CONFIG[article.category] || CATEGORY_CONFIG.general;
  const langConfig    = languageChip(article.language);
  const hasLocation   = article.detected_location?.location_found;
  // Prefer the constituency now that news is tagged against the tenant's own
  // assembly segments, so it lines up with the mentions/map rollups.
  const locationLabel = article.detected_location?.constituency
    || article.detected_location?.district
    || article.detected_location?.city
    || '';
  const verdict       = getNewsStance(article);
  // Raw tone, the fallback label when no stance was stored. Returns null when the
  // article has no tone either, so the badge is omitted rather than asserting one.
  const rawSentiment  = getNewsSentiment(article);

  return (
    <div
      className="bg-white rounded-2xl border border-slate-200 shadow-sm hover:shadow-lg hover:border-violet-300 hover:-translate-y-0.5 transition-all duration-200 overflow-hidden flex flex-col group cursor-pointer"
      onClick={() => onReadMore?.(article)}
    >
      {/* ── Image ── */}
      <div className="relative w-full h-44 shrink-0 overflow-hidden bg-gradient-to-br from-slate-100 to-violet-50">
        {article.image_url && !imgError ? (
          <img
            src={article.image_url}
            alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2">
            <Rss className="h-10 w-10 text-violet-200" />
            <span className="text-[10px] text-slate-400 font-medium uppercase tracking-wider">No Image</span>
          </div>
        )}

        {/* Category */}
        <span className={cn('absolute top-2.5 left-2.5 text-[10px] font-bold px-2 py-0.5 rounded-full shadow-md', catConfig.color)}>
          {catConfig.label}
        </span>

        {/* Language */}
        <span className={cn('absolute top-2.5 right-2.5 text-[10px] font-bold px-2 py-0.5 rounded-full border bg-white/90 backdrop-blur-sm', langConfig.color)}>
          {langConfig.label}
        </span>

        {/* Location */}
        {hasLocation && locationLabel && (
          <span className="absolute bottom-2.5 left-2.5 flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-black/50 text-white backdrop-blur-sm">
            <MapPin className="h-2.5 w-2.5" />{locationLabel}
          </span>
        )}

        {/* Delete button — bottom-right of image (only for permitted users) */}
        {canDelete && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onDelete?.(article._id || article.id); }}
            className="absolute bottom-2.5 right-2.5 p-1.5 rounded-full bg-red-500 text-white opacity-0 group-hover:opacity-100 transition-opacity shadow-md hover:bg-red-700"
            title="Delete article"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* ── Content ── */}
      <div className="flex flex-col flex-1 p-4 gap-2.5 min-w-0 relative">

        {/* Source + time */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Globe className="h-3 w-3 text-violet-400 shrink-0" />
            <span className="text-[11px] font-semibold text-violet-700 truncate">
              {article.source_name || article.source_domain || 'Unknown'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {/* One verdict badge: the stance label when stored, else the raw tone.
                Nothing at all until the article has been analysed, so an untouched
                article never shows a reassuring label. */}
            {article.analysis?.analyzed_at && (
              <VerdictBadge
                verdict={verdict}
                sentiment={rawSentiment}
                source={article.analysis?.stance_source}
                review={needsReview(article)}
              />
            )}
            {article.scraped_at && (
              <span className="flex items-center gap-1 text-[10px] text-slate-400">
                <Clock className="h-2.5 w-2.5" />{timeAgo(article.scraped_at)}
              </span>
            )}
          </div>
        </div>

        {/* Title */}
        <h3 className="text-sm font-bold text-slate-900 leading-snug line-clamp-2 group-hover:text-violet-700 transition-colors">
          {displayTitle}
        </h3>

        {/* Summary */}
        {displaySummary && (
          <p className="text-[11px] text-slate-500 leading-relaxed line-clamp-3 flex-1">
            {displaySummary}
          </p>
        )}

        {/* Keywords */}
        {article.keywords_matched?.length > 0 && (
          <div className="flex items-center gap-1 flex-wrap">
            <Tag className="h-2.5 w-2.5 text-slate-300 shrink-0" />
            {article.keywords_matched.slice(0, 4).map((kw, i) => (
              <span key={i} className="text-[9px] px-1.5 py-0.5 bg-violet-50 text-violet-600 rounded-md font-semibold border border-violet-100">
                {kw}
              </span>
            ))}
            {article.keywords_matched.length > 4 && (
              <span className="text-[9px] text-slate-400">+{article.keywords_matched.length - 4}</span>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 mt-auto">
          {pubDate && (
            <span className="flex items-center gap-1 text-[10px] text-slate-400">
              <Calendar className="h-2.5 w-2.5" />{format(pubDate, 'dd MMM yyyy')}
            </span>
          )}
          <div className="flex items-center gap-2 ml-auto">
            {canTranslate && (
              <button
                type="button"
                onClick={handleTranslate}
                disabled={translating}
                className="flex items-center gap-1 text-[11px] font-bold text-slate-400 hover:text-violet-700 transition-colors"
              >
                {translating ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <Languages className="h-2.5 w-2.5" />}
                {showTranslated ? 'Original' : (translating ? 'Translating…' : 'Translate')}
              </button>
            )}
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onReadMore?.(article); }}
              className="flex items-center gap-1 text-[11px] font-bold text-violet-600 hover:text-violet-800 transition-colors"
            >
              <BookOpen className="h-2.5 w-2.5" /> Read More
            </button>
            <a
              href={article.source_url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-1 text-[11px] font-bold text-slate-400 hover:text-slate-700 transition-colors"
            >
              <ExternalLink className="h-2.5 w-2.5" /> Source
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};

export default RssNewsCard;
