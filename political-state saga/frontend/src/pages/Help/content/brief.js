import { FileSearch } from 'lucide-react';

/**
 * Help content: Intelligence Brief.
 *
 * Shared by every tenant, so nothing here names a party, a person or a state.
 * Block types are listed in ../HelpArticle.jsx. In text: **bold**, `code`, [[positive|Badge]].
 * Markers: x and y are the target, in percent of the picture; side and at place the number.
 */

const brief = {
  id: 'brief',
  page: '/brief',
  // The same pages that show it in the menu (Layout.js, BRIEF_ACCESS).
  accessVia: ['/brief', '/intelligence-dashboard', '/analytics', '/unified-reports', '/dashboard'],
  title: 'Intelligence Brief',
  icon: FileSearch,
  summary: 'One page that answers “how are we doing?”. It adds up the posts, news articles and alerts of a period, shows who supports you and who does not, and lists what needs your attention.',
  tasks: [
    { text: 'Read the whole brief in five minutes', to: 'daily' },
    { text: 'Choose the period', to: 'choose' },
    { text: 'See the brief for one leader', to: 'choose' },
    { text: 'Understand a number like +64 or -43', to: 'net' },
    { text: 'See which issue is hurting us', to: 'issues' },
    { text: 'Know what to act on first', to: 'attention' },
    { text: 'Download the brief as a PDF', to: 'export' },
    { text: 'Fix something that looks wrong', to: 'problems' },
  ],
  sections: [
    // ══════════════════════════════════════════ START HERE
    {
      id: 'what-it-is',
      group: 'Start here',
      title: 'What the brief is for',
      blurb: 'How it differs from the other pages, and when to use it.',
      blocks: [
        {
          type: 'p',
          text: 'Other pages show single posts. The brief shows the picture they make together: how many people took a side, which issues are moving, and where.',
        },
        {
          type: 'terms',
          items: [
            { name: 'Mentions', text: 'Posts about you, one by one.' },
            { name: 'Alerts', text: 'Posts from the accounts you watch, one by one.' },
            { name: 'Intelligence Brief', text: 'All of them counted together, with the news, for the period you choose.' },
          ],
        },
        {
          type: 'callout',
          tone: 'tip',
          title: 'When to use it',
          text: 'Before a morning meeting, before a speech or a press meet, and at the end of each week.',
        },
      ],
    },
    {
      id: 'screen',
      group: 'Start here',
      title: 'The page at a glance',
      blurb: 'The totals are at the top. The details follow as you scroll down.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/overview.png',
          dims: [2000, 1125],
          alt: 'The top of the Intelligence Brief page',
          caption: 'The top of the page. In the screenshots of this guide, account names are hidden, and the leader and the party have sample names.',
          markers: [
            { n: 1, x: 7.4, y: 18.6, side: 'left', at: 17.5, label: 'What is counted', text: 'At first, everything about your main leader, or from their constituency and district.' },
            { n: 2, x: 8.4, y: 24.8, side: 'left', at: 25.5, label: 'Period', text: 'The last 7, 14, 30, 60 or 90 days.' },
            { n: 3, x: 37.9, y: 22.6, side: 'top', at: 37.9, label: 'Leader', text: 'Show the brief for one leader.' },
            { n: 4, x: 52.3, y: 22.6, side: 'top', at: 52.3, label: 'Account', text: 'Show only the posts of one account.' },
            { n: 5, x: 93.7, y: 14.1, side: 'top', at: 93.7, label: 'Export', text: 'Download the Narrative Brief as a PDF.' },
            { n: 6, x: 96.8, y: 24.8, side: 'right', at: 24.8, label: 'Refresh', text: 'Count everything again, now.' },
            { n: 7, x: 98.2, y: 38, side: 'right', at: 38, label: 'The five totals', text: 'See “The five totals”.' },
            { n: 8, x: 98.2, y: 64, side: 'right', at: 64, label: 'The three cards', text: 'Your leader, your party, and where the opinions come from.' },
          ],
        },
        {
          type: 'terms',
          items: [
            { name: 'Issues', text: '**Issue Tracker** and **Balance of opinion**: what people talk about, and which side they take.' },
            { name: 'Change over time', text: '**Sentiment Trend** and **Who Is Talking**: how it changed each day, and who is speaking.' },
            { name: 'What to do', text: '**Needs Attention** and **Top Locations**: what to act on, and where.' },
            { name: 'The latest', text: '**Recent Mentions**, **Media Stance** and **Alerts**.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'Is the page missing from your menu?',
          text: 'The brief covers the whole state. It is not shown to a login that is limited to a constituency. Others can ask their administrator for it.',
        },
      ],
    },
    {
      id: 'choose',
      group: 'Start here',
      title: 'Choosing what the brief covers',
      blurb: 'The period, the leader and the account decide what is counted.',
      blocks: [
        {
          type: 'steps',
          items: [
            { text: 'Click a **period**. 30 days is chosen when the page opens.' },
            { text: 'To look at one person, choose them under **All leaders**. The number in brackets is how many mentions they have.' },
            { text: 'To look at one account, choose it under **All accounts**.' },
            { text: 'Click **Clear** to go back to the normal view.' },
          ],
        },
        {
          type: 'terms',
          items: [
            { name: '7 or 14 days', text: 'What is happening now. The figures are small, so they jump easily.' },
            { name: '30 days', text: 'The best view for most work.' },
            { name: '60 or 90 days', text: 'Slow changes, and issues that keep coming back.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'When you choose a leader',
          text: 'Everything on the page is then about that person, and the first card becomes theirs.',
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'When you choose an account',
          text: 'You see the posts and alerts of that account only. Articles show 0, because a news article has no account.',
        },
      ],
    },

    // ══════════════════════════════════════════ THE FIGURES
    {
      id: 'figures',
      group: 'Reading the figures',
      title: 'The five totals',
      blurb: 'Read them from left to right: everything that was found, how many took a side, and which side.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/figures.png',
          dims: [1838, 189],
          alt: 'The five totals',
          caption: 'The small line under each number splits it into mentions, articles and alerts.',
          markers: [
            { n: 1, x: 6.8, y: 14, side: 'top', at: 6.8, label: 'Total items', text: 'Public posts, news articles and alerts, added together.' },
            { n: 2, x: 27, y: 14, side: 'top', at: 27, label: 'Took a side', text: 'Items that are clearly for you or against you. The rest are neutral or not about you.' },
            { n: 3, x: 46.8, y: 14, side: 'top', at: 46.8, label: 'Supportive', text: 'For you. The % is out of those who took a side.' },
            { n: 4, x: 66.5, y: 14, side: 'top', at: 66.5, label: 'Opposing', text: 'Against you. The % is out of those who took a side.' },
            { n: 5, x: 85.8, y: 14, side: 'top', at: 85.8, label: 'Alerts', text: 'Click it to open the Alerts page.' },
          ],
        },
        {
          type: 'p',
          text: 'In this picture, 535 items were found and 353 took a side. Of those, 321 are supportive and 32 are opposing. About nine in every ten are on your side.',
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'Your own posts are not counted',
          text: 'Posts from your own accounts are left out of these totals. If they were counted, posting more would look like more support.',
        },
      ],
    },
    {
      id: 'cards',
      group: 'Reading the figures',
      title: 'Your leader, your party and the sources',
      blurb: 'Three cards that show the same opinions from three directions.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/cards.png',
          dims: [1838, 396],
          alt: 'The three cards',
          caption: 'The leader, the party, and the stance by source.',
          markers: [
            { n: 1, x: 7.7, y: 7, side: 'top', at: 7.7, label: 'Your leader', text: 'Mentions that name them.' },
            { n: 2, x: 28, y: 11, side: 'top', at: 28, label: 'The verdict', text: 'The result in words. See the next section.' },
            { n: 3, x: 1.7, y: 66, side: 'left', at: 66, label: 'The ring', text: 'How much is supportive, out of those who took a side.' },
            { n: 4, x: 40.8, y: 7, side: 'top', at: 42, label: 'Your party', text: 'Mentions and headlines that name the party.' },
            { n: 5, x: 78.2, y: 7, side: 'top', at: 78.2, label: 'Stance by source', text: 'The same split for mentions, articles and alerts. Click a line to open that page.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'Do not add the two cards together',
          text: 'One post can name both the leader and the party. It is then counted in both cards.',
        },
      ],
    },
    {
      id: 'net',
      group: 'Reading the figures',
      title: 'The score and the verdict',
      blurb: 'What a number like **+64** or **-43** means.',
      blocks: [
        {
          type: 'p',
          text: 'The score goes from **-100** (everyone who took a side is against you) to **+100** (everyone is for you). **0** means the two sides are equal. You see it in the Issue Tracker and in Media Stance.',
        },
        {
          type: 'compare',
          items: [
            {
              name: 'The verdict', text: 'The same score in words, on the leader and party cards.',
              values: [
                { tone: 'positive', label: 'Mostly supportive', text: '+40 or more.' },
                { tone: 'positive', label: 'Leaning supportive', text: '+15 to +39.' },
                { tone: 'neutral', label: 'Balanced', text: 'Between -14 and +14.' },
                { tone: 'negative', label: 'Leaning opposing', text: '-15 to -39.' },
                { tone: 'negative', label: 'Mostly opposing', text: '-40 or less.' },
                { tone: 'neutral', label: 'Low volume', text: 'Too few mentions to be sure.' },
                { tone: 'neutral', label: 'No reading', text: 'Nobody took a side.' },
              ],
            },
          ],
        },
        {
          type: 'callout',
          tone: 'tip',
          title: 'Look at the count as well',
          text: 'A score of +100 from 3 posts says much less than +60 from 300 posts.',
        },
      ],
    },

    {
      id: 'evidence',
      group: 'Reading the figures',
      title: 'From a figure to the posts',
      blurb: 'Every link in the brief opens exactly the posts that were counted.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/evidence.png',
          dims: [1763, 125],
          alt: 'The top of Mentions, opened from the brief',
          caption: 'The brief counted 5 opposing posts on Corruption. “See the evidence” opens these 5.',
          markers: [
            { n: 1, x: 6.6, y: 13, side: 'top', at: 10, label: 'Filtered by', text: 'What the link asked for: the period and leader of the brief, the issue and the stance.' },
            { n: 2, x: 37.4, y: 14, side: 'top', at: 37.4, label: 'Remove one', text: 'Click a cross to take that filter away.' },
            { n: 3, x: 96.7, y: 13, side: 'top', at: 94, label: 'Clear all', text: 'Shows every mention again.' },
            { n: 4, x: 94.6, y: 92, side: 'bottom', at: 90, label: 'The count', text: 'The same number as in the brief.' },
          ],
        },
        {
          type: 'terms',
          items: [
            { name: 'An issue', text: 'Click the small arrow at the end of its line.' },
            { name: 'A finding', text: 'Click **See the evidence**.' },
            { name: 'A district', text: 'Click its name.' },
            { name: 'A stance or an account', text: 'Click it in **Recent Mentions**.' },
          ],
        },
        {
          type: 'callout',
          tone: 'tip',
          title: 'Check before you quote',
          text: 'Open the posts behind a number before you use it in a meeting. It takes one click.',
        },
      ],
    },

    // ══════════════════════════════════════════ ISSUES AND PEOPLE
    {
      id: 'issues',
      group: 'Issues, people and places',
      title: 'Issue Tracker',
      blurb: 'What people talk about, which side they take, and whether it is getting better or worse.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/issues.png',
          dims: [1220, 589],
          alt: 'The Issue Tracker with the first issue open',
          caption: 'Click an issue to open it. Here the first one is open.',
          markers: [
            { n: 1, x: 2, y: 17.1, side: 'left', at: 14, label: 'The issue', text: 'With the number of public mentions.' },
            { n: 2, x: 56.8, y: 15.6, side: 'top', at: 54, label: 'The bar', text: 'Green is supportive, red is opposing.' },
            { n: 3, x: 86.9, y: 14.6, side: 'top', at: 84.5, label: 'The score', text: 'From -100 to +100.' },
            { n: 4, x: 91.3, y: 14.9, side: 'top', at: 93, label: 'The direction', text: 'Up is improving, down is getting worse. A dash means no clear change, or too few posts to tell.' },
            { n: 5, x: 94.1, y: 19.4, side: 'right', at: 24, label: 'Open the posts', text: 'Opens the mentions of this issue.' },
            { n: 6, x: 1.4, y: 25.5, side: 'left', at: 25.5, label: 'First half and second half', text: 'The period is cut in two. The first number is the earlier half, the second is the later half.' },
            { n: 7, x: 3, y: 45, side: 'left', at: 45, label: 'Day by day', text: 'Above the line people were for you, below it they were against you. Point at the graph for the figures.' },
            { n: 8, x: 89.9, y: 81.9, side: 'right', at: 81.9, label: 'A grey score', text: 'Too few people took a side on this issue. Do not rely on it yet.' },
          ],
        },
        {
          type: 'terms',
          items: [
            { name: 'Stance', text: 'The score in the first half, then in the second half.' },
            { name: 'Change', text: 'The difference between the two.' },
            { name: 'Our posts', text: 'How often your own accounts posted on this issue in each half.' },
            { name: 'Opposition', text: 'How often the opposition’s accounts posted on it.' },
          ],
        },
        {
          type: 'p',
          text: 'In the picture, **Governance & Administration** has a score of +92 and a red arrow. That is still very good. The arrow only says it was a little better in the first half: 100, and then 90.',
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'An issue is not in the list?',
          text: 'Up to eight issues are shown, and only those with enough mentions. Choose a longer period to see more.',
        },
      ],
    },
    {
      id: 'trend',
      group: 'Issues, people and places',
      title: 'The trend, and who is talking',
      blurb: 'When opinion moved, and whose voices are in the figures.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/trend.png',
          dims: [1838, 426],
          alt: 'Sentiment Trend and Who Is Talking',
          caption: 'Point at any day on the graph to see its figures.',
          markers: [
            { n: 1, x: 1.8, y: 58, side: 'left', at: 58, label: 'The two lines', text: 'Supportive and opposing public posts on each day.' },
            { n: 2, x: 54, y: 37, side: 'top', at: 54, label: 'A peak', text: 'Something happened on this day. Find out what people were talking about.' },
            { n: 3, x: 99.3, y: 27, side: 'right', at: 23, label: 'Public', text: 'Everyone else. The figures on this page come from them.' },
            { n: 4, x: 99.3, y: 34.6, side: 'right', at: 38, label: 'Our accounts', text: 'The accounts of your party and its partners.' },
            { n: 5, x: 99.3, y: 42.2, side: 'right', at: 53, label: 'Press', text: 'News accounts that are on your list.' },
            { n: 6, x: 99.3, y: 49.8, side: 'right', at: 68, label: 'Opposition', text: 'The opposition’s accounts that are on your list.' },
          ],
        },
        {
          type: 'p',
          text: '**Balance of opinion**, beside the Issue Tracker, shows the public posts of the whole period: how many are supportive and how many are opposing.',
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'Press or Opposition shows 0?',
          text: 'Their accounts may not be on your list. Their posts are then counted as public. Ask your administrator to add the accounts.',
        },
      ],
    },
    {
      id: 'places',
      group: 'Issues, people and places',
      title: 'Top Locations',
      blurb: 'The six districts people talk about the most.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/places.png',
          dims: [608, 438],
          alt: 'Top Locations',
          caption: 'Click a district to open its mentions.',
          markers: [
            { n: 1, x: 3, y: 31.4, side: 'left', at: 31.4, label: 'District', text: 'The longest bar is the most talked about.' },
            { n: 2, x: 69, y: 18, side: 'top', at: 66, label: 'Mentions', text: 'Public posts from or about the district.' },
            { n: 3, x: 95.8, y: 32.9, side: 'right', at: 32.9, label: 'Adverse', text: 'How many are against you, out of those who took a side.' },
          ],
        },
        {
          type: 'compare',
          items: [
            {
              name: 'The colour of Adverse', text: 'It shows where to look first.',
              values: [
                { tone: 'positive', label: 'Green', text: 'Below 25%.' },
                { tone: 'amber', label: 'Yellow', text: '25% to 49%.' },
                { tone: 'negative', label: 'Red', text: '50% or more.' },
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'recent',
      group: 'Issues, people and places',
      title: 'Recent Mentions, media and alerts',
      blurb: 'The last part of the page: the newest posts, and what the news is saying.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/recent.png',
          dims: [1838, 641],
          alt: 'Recent Mentions, Media Stance and Alerts',
          caption: 'The ten newest mentions on the left, the news and the alerts on the right.',
          markers: [
            { n: 1, x: 0.8, y: 20, side: 'left', at: 20, label: 'Mention', text: 'Click the text to open the original post.' },
            { n: 2, x: 57.9, y: 98.4, side: 'bottom', at: 50, label: 'Stance', text: 'Click it to see every mention with the same stance.' },
            { n: 3, x: 63, y: 4, side: 'top', at: 60, label: 'View All', text: 'Opens the full list on its own page.' },
            { n: 4, x: 31.7, y: 11.6, side: 'top', at: 31.7, label: 'Account', text: 'Click a name to see all posts of that account.' },
            { n: 5, x: 99.2, y: 15.8, side: 'right', at: 15.8, label: 'Media Stance', text: 'The score of each news source, from -100 to +100.' },
            { n: 6, x: 99.2, y: 29.2, side: 'right', at: 33, label: '1 of 3', text: 'One of its three articles is against you.' },
            { n: 7, x: 99.2, y: 80, side: 'right', at: 80, label: 'Alerts', text: 'The alerts of the period, by stance, and how many are high risk.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'This list includes everyone',
          text: 'Recent Mentions also shows posts from your own accounts. The figures above do not count them.',
        },
      ],
    },

    // ══════════════════════════════════════════ ACTING ON IT
    {
      id: 'attention',
      group: 'Acting on it',
      title: 'Needs Attention',
      blurb: 'The system goes through all the figures and writes down what stands out, the most serious first.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/attention.png',
          dims: [1220, 530],
          alt: 'The Needs Attention list',
          caption: 'Four of the six findings of this period. Scroll inside the box for the rest.',
          markers: [
            { n: 1, x: 2.2, y: 19.6, side: 'left', at: 17, label: 'The finding', text: 'What stands out, in one line.' },
            { n: 2, x: 47, y: 15.8, side: 'top', at: 45, label: 'The figure', text: 'How big it is.' },
            { n: 3, x: 2.2, y: 28, side: 'left', at: 29, label: 'The details', text: 'The numbers behind it.' },
            { n: 4, x: 2.2, y: 34.6, side: 'left', at: 38, label: 'Repeated words', text: 'Words that keep coming up in the critical posts, and in how many posts.' },
            { n: 5, x: 2.2, y: 40.4, side: 'left', at: 47, label: 'Do', text: 'A suggested next step.' },
            { n: 6, x: 2.2, y: 46, side: 'left', at: 56, label: 'See the evidence', text: 'Opens the posts or alerts behind the finding.' },
            { n: 7, x: 98.6, y: 5.8, side: 'right', at: 5.8, label: 'Count', text: 'How many findings there are.' },
          ],
        },
        {
          type: 'compare',
          items: [
            {
              name: 'The colours', text: 'How much it matters, compared with everything else in the period.',
              values: [
                { tone: 'negative', label: 'Red', text: 'Critical.', action: 'Act today.' },
                { tone: 'amber', label: 'Orange or yellow', text: 'Serious, or growing.', action: 'Decide this week.' },
                { tone: 'blue', label: 'Blue', text: 'Good to know.', action: 'Keep an eye on it.' },
                { tone: 'positive', label: 'Green', text: 'It is working for you.', action: 'Say more of it.' },
                { tone: 'neutral', label: 'Grey', text: 'A note about the data, not about opinion.', action: 'Tell your administrator.' },
              ],
            },
          ],
        },
        {
          type: 'terms',
          items: [
            { name: 'Issues', text: 'More than half of those who took a side are against you.' },
            { name: 'Districts', text: 'Critical posts and articles from one place.' },
            { name: 'Leaders', text: 'One of your leaders is drawing criticism.' },
            { name: 'News sources', text: 'One source is mostly against you.' },
            { name: 'Spreading posts', text: 'A critical post is getting many reactions.' },
            { name: 'Silence', text: 'The opposition posts on a subject and you do not.' },
            { name: 'What works', text: 'The subject where people are most on your side.' },
          ],
        },
        {
          type: 'callout',
          tone: 'warn',
          title: 'Read the posts before you act',
          text: 'The suggestions are written by fixed rules, from the numbers. They do not know the full story. Click **See the evidence** and read some of the posts first.',
        },
      ],
    },
    {
      id: 'export',
      group: 'Acting on it',
      title: 'Export: the Narrative Brief',
      blurb: 'A PDF report you can read in a meeting or share: what supports you, what is said against you, and what to say back.',
      blocks: [
        {
          type: 'shot',
          src: '/help/brief/export.png',
          dims: [640, 565],
          alt: 'The Export Narrative Brief window',
          caption: 'It starts with the period you have on the page.',
          markers: [
            { n: 1, x: 3.9, y: 36.5, side: 'left', at: 36.5, label: 'Period', text: 'Up to 400 days.' },
            { n: 2, x: 96, y: 36.5, side: 'right', at: 36.5, label: 'Custom', text: 'Choose your own first and last day.' },
            { n: 3, x: 3.9, y: 64.7, side: 'left', at: 64.7, label: 'One report', text: 'The whole period in one PDF.' },
            { n: 4, x: 96, y: 64.7, side: 'right', at: 64.7, label: 'One per day', text: 'A separate PDF for each day. For periods of up to 31 days.' },
            { n: 5, x: 96, y: 91.6, side: 'right', at: 91.6, label: 'Download PDF', text: 'Makes the report and saves it on your device.' },
          ],
        },
        {
          type: 'steps',
          items: [
            { text: 'Click **Export** at the top of the page.' },
            { text: 'Choose the **period**, and **One report** or **One per day**.' },
            { text: 'Click **Download PDF** and wait. A bar shows how far it is.', note: 'The first report of a period reads every post, so it can take several minutes. The next one is much faster.' },
          ],
        },
        {
          type: 'terms',
          items: [
            { name: 'At a glance', text: 'The subjects that support you and the ones that hurt you, with the number of posts.' },
            { name: 'Positive instances', text: 'For each subject: what it is about, real examples, a message to use, and where to start.' },
            { name: 'Negative instances', text: 'For each subject: what critics say, examples, what to turn it into, and what to avoid sharing.' },
            { name: 'Who is speaking', text: 'Media, public, your own side, partners and rivals.' },
            { name: 'Districts', text: 'Where each subject matters, and a next step for each district.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'It covers the whole party',
          text: 'The leader and account you chose on the page do not change the PDF. It also counts your own side’s posts, so its figures differ from the page.',
        },
        {
          type: 'callout',
          tone: 'warn',
          title: 'Before you share it',
          text: 'Posts are sorted automatically. Read the examples first, and send it only to people who should see it.',
        },
      ],
    },

    // ══════════════════════════════════════════ EVERY DAY
    {
      id: 'daily',
      group: 'Every day',
      title: 'A five-minute reading',
      blurb: 'The order that gives you the most in the least time.',
      blocks: [
        {
          type: 'steps',
          items: [
            { text: 'Choose **7 days** and read the five totals. Is **Opposing** higher than usual?' },
            { text: 'Read **Needs Attention** from the top.' },
            { text: 'In the **Issue Tracker**, look for a red arrow or a long red bar. Open that issue.' },
            { text: 'Look at **Sentiment Trend** for a sudden peak in the red line.' },
            { text: 'Check **Top Locations** for a yellow or red mark.' },
            { text: 'Change to **30 days** and see whether it is a new problem or an old one.' },
            { text: 'Before the weekly meeting, click **Export** and take the PDF with you.' },
          ],
        },
      ],
    },
    {
      id: 'problems',
      group: 'Every day',
      title: 'Common problems',
      blurb: 'What you may see, why, and what to do.',
      blocks: [
        {
          type: 'fixes',
          items: [
            { problem: 'The number here differs from Mentions', why: 'You opened Mentions from the menu. It then shows everyone’s posts, about everything, for all dates.', fix: 'Click the figure in the brief instead. It opens exactly the posts it counted.' },
            { problem: 'The card says “No reading”', why: 'Nobody took a side in this period.', fix: 'Choose a longer period.' },
            { problem: 'The card says “Low volume”', why: 'There are too few mentions.', fix: 'Choose a longer period before you draw a conclusion.' },
            { problem: 'No issue is shown', why: 'No issue has enough mentions yet.', fix: 'Choose **60** or **90 days**.' },
            { problem: 'The figures are pale', why: 'The page is still counting, and shows the figures of your last choice.', fix: 'Wait until the blue line at the top disappears.' },
            { problem: '“Could not load the brief”', why: 'The connection was lost, or the server was busy.', fix: 'Click **Try again**.' },
            { problem: 'The export says there are too few posts', why: 'A report needs at least five posts that take a side.', fix: 'Choose a longer period.' },
            { problem: 'I closed the export window too early', why: 'The report is still being read on the server.', fix: 'Wait a little, then export the same period again. It will be quick.' },
          ],
        },
      ],
    },
  ],
};

export default brief;
