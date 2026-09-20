/**
 * Static content for the AI assistant: starter prompts, follow-up suggestions
 * and the retrieval window options.
 *
 * Kept out of the page so the prompt catalogue can be edited by anyone without
 * reading through chat state and request handling.
 */

import {
  AlertTriangle, TrendingUp, Users, MessageCircle, Activity, Network,
} from 'lucide-react';

export const TIME_WINDOW_OPTIONS = [
  { label: '24 hours', short: '24h', value: 1 },
  { label: '7 days', short: '7d', value: 7 },
  { label: '30 days', short: '30d', value: 30 },
  { label: 'All time', short: 'All', value: 0 },
];

export const WELCOME_MESSAGE = {
  role: 'assistant',
  content:
    "### 👋 SOC-EYE AI — Investigative Briefer\n\n" +
    "I'm connected to the live intelligence database (alerts, grievances, events, profiles, content). " +
    "Ask me investigation-grade questions and I'll surface evidence with cited sources.\n\n" +
    "**How to get the most from me:**\n" +
    "- Be specific: include a **handle**, **keyword**, **platform**, or **time window**\n" +
    "- Stack questions: I keep context across the conversation\n" +
    "- For deeper dives, ask for **profile activity, content samples, network amplifiers, or sentiment breakdowns**\n\n" +
    "Pick a starter below or type your own question.",
};

/** Categorised quick prompts for police investigations. */
export const PROMPT_CATEGORIES = [
  {
    title: 'Triage',
    tone: 'rose',
    icon: AlertTriangle,
    blurb: 'What needs attention right now',
    prompts: [
      'Top HIGH-risk alerts in the last 24 hours with platform & author',
      'Any escalation-worthy posts pending review right now?',
      'Show alerts mentioning communal, hate-speech or incitement language',
    ],
  },
  {
    title: 'Trends',
    tone: 'amber',
    icon: TrendingUp,
    blurb: 'What is moving this week',
    prompts: [
      'What narratives are trending across X and Facebook this week?',
      'Top 10 keywords by velocity, with dominant sentiment',
      'Compare alert volume this week vs last week, by category',
    ],
  },
  {
    title: 'Profiles',
    tone: 'violet',
    icon: Users,
    blurb: 'Who is behind it',
    prompts: [
      'Top 10 most active threat actors in the last 7 days',
      'Profile activity for @<handle> — recent posts, sentiment, reach',
      'Which accounts are amplifying farmer-protest content?',
    ],
  },
  {
    title: 'Grievances',
    tone: 'blue',
    icon: MessageCircle,
    blurb: 'Public complaints and backlog',
    prompts: [
      'How many grievances are unresolved and which are oldest?',
      'Break down grievances by category (criticism, suggestion, query)',
      'Departments with the highest pending grievance backlog',
    ],
  },
  {
    title: 'Viral',
    tone: 'orange',
    icon: Activity,
    blurb: 'Posts gaining speed',
    prompts: [
      'Top 5 viral posts in the last 24 hours and what is driving them',
      'Posts crossing engagement velocity thresholds, with reach',
      'Show me viral content geo-tagged to Hyderabad / Telangana',
    ],
  },
  {
    title: 'Network',
    tone: 'emerald',
    icon: Network,
    blurb: 'How accounts connect',
    prompts: [
      'Who are the top engagers on the latest HIGH-risk alert?',
      'Cluster of accounts repeatedly amplifying anti-government content',
      'Find connections between [profile A] and [profile B]',
    ],
  },
];

/** Per-tone classes, resolved at build time so Tailwind keeps them. */
export const TONE = {
  rose: {
    ring: 'hover:border-rose-300 dark:hover:border-rose-700/60',
    glow: 'group-hover:shadow-rose-500/10',
    chip: 'bg-rose-100 text-rose-600 dark:bg-rose-950/60 dark:text-rose-300',
    title: 'text-rose-700 dark:text-rose-300',
    bar: 'from-rose-500 to-rose-400',
  },
  amber: {
    ring: 'hover:border-amber-300 dark:hover:border-amber-700/60',
    glow: 'group-hover:shadow-amber-500/10',
    chip: 'bg-amber-100 text-amber-600 dark:bg-amber-950/60 dark:text-amber-300',
    title: 'text-amber-700 dark:text-amber-300',
    bar: 'from-amber-500 to-amber-400',
  },
  violet: {
    ring: 'hover:border-violet-300 dark:hover:border-violet-700/60',
    glow: 'group-hover:shadow-violet-500/10',
    chip: 'bg-violet-100 text-violet-600 dark:bg-violet-950/60 dark:text-violet-300',
    title: 'text-violet-700 dark:text-violet-300',
    bar: 'from-violet-500 to-violet-400',
  },
  blue: {
    ring: 'hover:border-blue-300 dark:hover:border-blue-700/60',
    glow: 'group-hover:shadow-blue-500/10',
    chip: 'bg-blue-100 text-blue-600 dark:bg-blue-950/60 dark:text-blue-300',
    title: 'text-blue-700 dark:text-blue-300',
    bar: 'from-blue-500 to-blue-400',
  },
  orange: {
    ring: 'hover:border-orange-300 dark:hover:border-orange-700/60',
    glow: 'group-hover:shadow-orange-500/10',
    chip: 'bg-orange-100 text-orange-600 dark:bg-orange-950/60 dark:text-orange-300',
    title: 'text-orange-700 dark:text-orange-300',
    bar: 'from-orange-500 to-orange-400',
  },
  emerald: {
    ring: 'hover:border-emerald-300 dark:hover:border-emerald-700/60',
    glow: 'group-hover:shadow-emerald-500/10',
    chip: 'bg-emerald-100 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-300',
    title: 'text-emerald-700 dark:text-emerald-300',
    bar: 'from-emerald-500 to-emerald-400',
  },
};

/** Follow-up suggestions surfaced under a reply, for natural drill-down. */
export const followupsFor = (text) => {
  const t = (text || '').toLowerCase();
  const set = new Set();
  if (t.includes('alert') || t.includes('high-risk') || t.includes('risk')) {
    set.add('Show the top engagers on these alerts');
    set.add('Group these alerts by category and platform');
  }
  if (t.includes('grievance') || t.includes('complaint')) {
    set.add('Which departments have the highest pending backlog?');
    set.add('Break this down by criticism / suggestion / grievance');
  }
  if (t.includes('keyword') || t.includes('topic') || t.includes('trend')) {
    set.add('What sentiment dominates each of these keywords?');
    set.add('Which accounts are pushing this narrative the most?');
  }
  if (t.includes('@') || t.includes('profile') || t.includes('account') || t.includes('handle')) {
    set.add('Summarise this profile’s activity in the last 7 days');
    set.add('Who are this profile’s most frequent engagers?');
  }
  if (t.includes('viral') || t.includes('velocity') || t.includes('engagement')) {
    set.add('What is driving the engagement on these posts?');
    set.add('Show similar viral posts from last week');
  }
  if (set.size === 0) {
    set.add('Drill into the highest-risk item from this answer');
    set.add('Summarise this for an evening briefing');
  }
  return Array.from(set).slice(0, 3);
};
