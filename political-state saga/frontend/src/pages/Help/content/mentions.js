import { MessageSquare } from 'lucide-react';

/**
 * Help content: Mentions.
 *
 * Shared by every tenant, so nothing here names a party, a person or a state.
 * Block types are listed in ../HelpArticle.jsx. In text: **bold**, `code`, [[positive|Badge]].
 * Markers: x and y are the target, in percent of the picture; side and at place the number.
 */

const mentions = {
  id: 'mentions',
  page: '/grievances',
  title: 'Mentions',
  icon: MessageSquare,
  summary: 'Every public post and news article about your leader, your party and your area, in one feed. Each one is marked as helping you, hurting you, or neither.',
  tasks: [
    { text: 'See what people are saying against us', to: 'filters' },
    { text: 'Understand a badge on a post', to: 'tone-stance' },
    { text: 'Add a post that is missing', to: 'add-tweet' },
    { text: 'Follow a new name or hashtag', to: 'keywords' },
    { text: 'Find our supporters and critics', to: 'leaders' },
    { text: 'Read what the newspapers say', to: 'rss' },
    { text: 'Watch a channel while it is live', to: 'live' },
    { text: 'Fix something that looks wrong', to: 'problems' },
  ],
  sections: [
    // ══════════════════════════════════════════ START HERE
    {
      id: 'what-it-is',
      group: 'Start here',
      title: 'What Mentions is for',
      blurb: 'What the page collects, and the questions it answers.',
      blocks: [
        {
          type: 'p',
          text:
            'Mentions collects posts from X, Facebook, Instagram and YouTube, and articles from news sites. It looks for your keywords and for posts that tag your official accounts. You do not search each platform yourself.',
        },
        {
          type: 'terms',
          items: [
            { name: 'What are people saying?', text: 'Read the feed, newest first.' },
            { name: 'Is it good or bad for us?', text: 'Look at the coloured stance badge on each card.' },
            { name: 'Where is it happening?', text: 'Filter by location.' },
            { name: 'Who is saying it?', text: 'Open **Sentiment Leaders**.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'Two names for the same page',
          text: 'The menu says **Mentions**. The heading on the page says **Grievance Management**. You are in the right place.',
        },
      ],
    },
    {
      id: 'screen',
      group: 'Start here',
      title: 'A tour of the screen',
      blurb: 'Every button on the page, numbered.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/overview.png',
          dims: [2000, 1125],
          alt: 'The Mentions page',
          caption: 'The Mentions page. Names, handles and profile photos are hidden in every screenshot of this guide.',
          markers: [
            { n: 1, x: 15.1, y: 19.2, side: 'top', at: 13, label: 'Search', text: 'Find a handle, a name or a word in the post. Type a #hashtag to also search X.' },
            { n: 2, x: 45.1, y: 19.2, side: 'top', at: 42, label: 'Filters', text: 'Topic, tone, stance and confidence. See “Filters”.' },
            { n: 3, x: 61.7, y: 19.2, side: 'top', at: 59, label: 'Date range', text: 'Show only posts published between two dates.' },
            { n: 4, x: 67.8, y: 19.2, side: 'top', at: 68, label: 'Refresh', text: 'Loads the newest saved mentions. It does not start a new collection.' },
            { n: 5, x: 83.3, y: 19.2, side: 'top', at: 84, label: 'Sentiment Leaders, Add Tweet, Keywords', text: 'Three tools, each explained in its own section.' },
            { n: 6, x: 9.9, y: 27.2, side: 'left', at: 27, label: 'Platform tabs', text: 'All, or one platform at a time. RSS News and YouTube LIVE open their own screens.' },
            { n: 7, x: 85.4, y: 32.4, side: 'right', at: 20.5, label: 'Location and Official Handle', text: 'Show one place, or only the posts that tag one of your accounts.' },
            { n: 8, x: 95.3, y: 34.1, side: 'right', at: 31, label: 'Add Account', text: 'Add an official account to follow.' },
            { n: 9, x: 9.5, y: 41, side: 'left', at: 41, label: 'Tone buttons', text: 'All, Positive, Moderate, Negative, each with its count. Click one to filter.' },
            { n: 10, x: 85, y: 39.2, side: 'right', at: 39.4, label: 'List or grid', text: 'Choose one wide column or several cards side by side. Your choice is remembered.' },
            { n: 11, x: 9.4, y: 62, side: 'left', at: 62, label: 'A mention card', text: 'One post. See “Reading a card”.' },
          ],
        },
        {
          type: 'p',
          text: 'The feed loads in parts. Scroll to the end and click **Load More** for older mentions.',
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'A button is missing?',
          text:
            'Sentiment Leaders, Add Tweet, Keywords and Add Account are shown only to users who have been given them. Ask your administrator if you need one.',
        },
      ],
    },

    // ══════════════════════════════════════════ READING A MENTION
    {
      id: 'card',
      group: 'Reading a mention',
      title: 'Reading a card',
      blurb: 'What each part of a mention tells you.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/card.png',
          dims: [581, 751],
          alt: 'One mention card',
          caption: 'One mention from X.',
          markers: [
            { n: 1, x: 35, y: 2.8, side: 'top', at: 30, label: 'Who and when', text: 'The account, a blue tick if it is verified, and how long ago it was posted.' },
            { n: 2, x: 86, y: 2.6, side: 'top', at: 80, label: 'Download', text: 'Saves the post’s picture or video.' },
            { n: 3, x: 96.3, y: 5.5, side: 'right', at: 5.5, label: 'Delete', text: 'Removes the mention for everyone. Only administrators see it.' },
            { n: 4, x: 15, y: 40.4, side: 'left', at: 40.4, label: 'Translate', text: 'Translates the post. Click **Show Original** to go back.' },
            { n: 5, x: 96, y: 61, side: 'right', at: 61, label: 'Picture or video', text: 'Click to open it large.' },
            { n: 6, x: 14.8, y: 84, side: 'left', at: 80, label: 'Reactions', text: 'Replies, reposts, likes and views when the post was collected.' },
            { n: 7, x: 4.6, y: 91.6, side: 'left', at: 91, label: 'Platform', text: 'Where it was posted.' },
            { n: 8, x: 10, y: 98.2, side: 'bottom', at: 8, label: 'Location', text: 'The place the post is about, when one was found.' },
            { n: 9, x: 23.6, y: 93.6, side: 'bottom', at: 23.6, label: 'Stance', text: 'What the post means for you. This is the most important badge.' },
            { n: 10, x: 56, y: 93.6, side: 'bottom', at: 56, label: 'Topic', text: 'The type of post, such as Political Criticism or Public Complaint.' },
            { n: 11, x: 75, y: 95.4, side: 'bottom', at: 77, label: 'Analysis', text: 'Why the system gave this verdict.' },
            { n: 12, x: 95.2, y: 93.8, side: 'right', at: 93.8, label: 'Details', text: 'The full record, and the link to the original post.' },
          ],
        },
        {
          type: 'p',
          text: 'The thin stripe on the left edge of the card repeats the stance: green for supportive, red for opposing, amber for neutral.',
        },
        {
          type: 'callout',
          tone: 'warn',
          title: 'The REVIEW badge',
          text:
            'A yellow [[amber|REVIEW]] badge means the system is not sure of its verdict. Read the post yourself before you use it in a report.',
        },
      ],
    },
    {
      id: 'tone-stance',
      group: 'Reading a mention',
      title: 'Tone and stance',
      blurb: 'How a post sounds, and what it means for you.',
      blocks: [
        {
          type: 'p',
          text: 'Every mention gets two separate answers. An angry post about your opponent has a negative tone, but it can still be supportive of you.',
        },
        {
          type: 'compare',
          items: [
            {
              name: 'Tone', text: 'How do the words sound?',
              values: [
                { tone: 'positive', label: 'Positive', text: 'Praise, thanks, good news.' },
                { tone: 'amber', label: 'Moderate', text: 'Plain facts, with no strong feeling.' },
                { tone: 'negative', label: 'Negative', text: 'Anger, complaint, criticism.' },
              ],
            },
            {
              name: 'Stance', text: 'What does the post mean for you?',
              values: [
                { tone: 'positive', label: 'Supportive', text: 'Good for your leader or party.', action: 'Share it, or thank the person.' },
                { tone: 'negative', label: 'Opposing', text: 'Against your leader or party.', action: 'Read it, then decide whether to answer.' },
                { tone: 'neutral', label: 'Neutral', text: 'About you, but takes no side.', action: 'Read it when you have time.' },
                { tone: 'neutral', label: 'Unrelated', text: 'Not about you or your politics.', action: 'Ignore it.' },
                { tone: 'muted', label: 'Not analysed', text: 'Not read by the system yet.', action: 'Come back later.' },
              ],
            },
          ],
        },
        {
          type: 'examples',
          title: 'Examples',
          items: [
            { quote: 'Thank you for the new road to our village.', badges: [{ name: 'Tone', tone: 'positive', label: 'Positive' }, { name: 'Stance', tone: 'positive', label: 'Supportive' }] },
            { quote: 'Your leader promised us water and did nothing.', badges: [{ name: 'Tone', tone: 'negative', label: 'Negative' }, { name: 'Stance', tone: 'negative', label: 'Opposing' }] },
            { quote: 'The other party has cheated this town for years.', badges: [{ name: 'Tone', tone: 'negative', label: 'Negative' }, { name: 'Stance', tone: 'positive', label: 'Supportive' }] },
          ],
        },
        {
          type: 'callout',
          tone: 'tip',
          title: 'Which one to use',
          text: 'To find what is hurting you, filter by stance [[negative|Opposing]]. The Negative tone button also brings in posts that criticise your opponents.',
        },
      ],
    },
    {
      id: 'analysis',
      group: 'Reading a mention',
      title: 'Why a mention got its verdict',
      blurb: 'Click **Analysis** on a card to see how the system read the post.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/analysis.png',
          dims: [840, 1013],
          alt: 'The analysis window',
          caption: 'The analysis window. Scroll down inside it for the post itself.',
          markers: [
            { n: 1, x: 3, y: 16.8, side: 'left', at: 16.8, label: 'Risk level', text: 'How serious the post is: from low to critical.' },
            { n: 2, x: 97, y: 16.8, side: 'right', at: 16.8, label: 'Risk score', text: 'The same answer as a number, from 0 to 100%.' },
            { n: 3, x: 3, y: 27.5, side: 'left', at: 27.5, label: 'Sentiment', text: 'The tone of the words.' },
            { n: 4, x: 3, y: 34.7, side: 'left', at: 34.7, label: 'Stance', text: 'What the post means for you.' },
            { n: 5, x: 3, y: 45.2, side: 'left', at: 45.2, label: 'Moderation category', text: 'Shows hate speech, threats and similar. Normal means nothing was found.' },
            { n: 6, x: 3, y: 55.7, side: 'left', at: 55.7, label: 'Topic', text: 'The type of post, with a one-line summary under it.' },
            { n: 7, x: 97, y: 74.5, side: 'right', at: 74.5, label: 'Reasoning', text: 'The reason for the verdict. It can be a short technical note.' },
            { n: 8, x: 3, y: 84.5, side: 'left', at: 84.5, label: 'Laws and platform policies', text: 'Laws or platform rules the post may break. It is a hint, not legal advice.' },
          ],
        },
      ],
    },
    {
      id: 'details',
      group: 'Reading a mention',
      title: 'The full record of a mention',
      blurb: 'Click **Details** on a card for the complete record. Use it when you need to quote or report a post.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/details.png',
          dims: [840, 888],
          alt: 'The details window',
          caption: 'The details window.',
          markers: [
            { n: 1, x: 3, y: 12, side: 'left', at: 12, label: 'Complaint code', text: 'The number of this mention. Quote it when you talk to your team.' },
            { n: 2, x: 81.5, y: 19.8, side: 'right', at: 19.8, label: 'Date received', text: 'The date and time of the post.' },
            { n: 3, x: 3, y: 27.4, side: 'left', at: 27.4, label: 'Current status', text: 'Received means nobody has worked on it yet.' },
            { n: 4, x: 3, y: 35.3, side: 'left', at: 35.3, label: 'Tagged account', text: 'Which of your accounts or keywords brought this post in.' },
            { n: 5, x: 94, y: 55, side: 'right', at: 55, label: 'Content', text: 'The full text of the post.' },
            { n: 6, x: 33.5, y: 80, side: 'right', at: 80, label: 'Media', text: 'All pictures and videos. Click to open.' },
            { n: 7, x: 3, y: 94.2, side: 'left', at: 94.2, label: 'View Original Post', text: 'Opens the post on its own platform.' },
          ],
        },
      ],
    },

    // ══════════════════════════════════════════ FINDING WHAT MATTERS
    {
      id: 'filters',
      group: 'Finding what matters',
      title: 'Filters',
      blurb: 'Narrow the list to what you need.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/filters.png',
          dims: [1765, 300],
          alt: 'The filter row with two filters chosen',
          caption: 'Corruption complaints that are against you: one topic and one stance chosen together.',
          markers: [
            { n: 1, x: 7.2, y: 14.5, side: 'top', at: 7, label: 'Search', text: 'Handle, name or words in the post.' },
            { n: 2, x: 20.5, y: 14.5, side: 'top', at: 20, label: 'Topic', text: 'The type of post.' },
            { n: 3, x: 31.7, y: 14.5, side: 'top', at: 31.5, label: 'All Risk Levels', text: 'Despite its name, this filters the **tone**: positive, moderate or negative.' },
            { n: 4, x: 41.2, y: 14.5, side: 'top', at: 42.5, label: 'Stance', text: 'Supportive, Opposing, Neutral, Unrelated or Not analysed.' },
            { n: 5, x: 51, y: 14.5, side: 'top', at: 53.5, label: 'Confidence', text: '**Needs review** shows the doubtful ones. **Confident only** hides them.' },
            { n: 6, x: 60, y: 14.5, side: 'top', at: 64.5, label: 'Date range', text: 'See “Choosing dates”.' },
            { n: 7, x: 11.5, y: 95, side: 'bottom', at: 11.5, label: 'Filtered by', text: 'The filters in use. Click the × on one to remove it.' },
            { n: 8, x: 96.3, y: 96, side: 'bottom', at: 96.3, label: 'Clear all', text: 'Removes the filters listed in this bar.' },
          ],
        },
        { type: 'p', text: 'Filters work together. Each one you add makes the list shorter.' },
        {
          type: 'callout',
          tone: 'warn',
          title: 'Clear all does not clear everything',
          text:
            'Search, stance, confidence and dates stay as you set them and are not shown in the “Filtered by” bar. Set them back yourself: **All Stances**, **Any Confidence**, and the × on the date.',
        },
        {
          type: 'recipes',
          title: 'Useful combinations',
          items: [
            { goal: 'Attacks on you this week', pick: [{ filter: 'Stance', tone: 'negative', value: 'Opposing' }, { filter: 'Date range', tone: 'neutral', value: 'Last 7 days' }] },
            { goal: 'Praise you can share', pick: [{ filter: 'Stance', tone: 'positive', value: 'Supportive' }, { filter: 'Confidence', tone: 'neutral', value: 'Confident only' }] },
            { goal: 'Doubtful verdicts to check', pick: [{ filter: 'Confidence', tone: 'amber', value: 'Needs review' }] },
            { goal: 'Problems in one town', pick: [{ filter: 'Location', tone: 'neutral', value: 'The town' }, { filter: 'Topic', tone: 'neutral', value: 'Public Complaint' }] },
            { goal: 'Posts that tag one account', pick: [{ filter: 'Official Handle', tone: 'neutral', value: 'The account' }] },
          ],
        },
      ],
    },
    {
      id: 'dates',
      group: 'Finding what matters',
      title: 'Choosing dates',
      blurb: 'Quick choices, or your own first and last day.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/date.png',
          dims: [675, 531],
          alt: 'The date range calendar',
          caption: 'The Date range calendar.',
          markers: [
            { n: 1, x: 86.5, y: 2.2, side: 'top', at: 86.5, label: 'Date range', text: 'Opens the calendar.' },
            { n: 2, x: 7.2, y: 15.1, side: 'left', at: 13, label: 'Quick choices', text: 'Last 7, 30 or 90 days in one click.' },
            { n: 3, x: 7.8, y: 26.2, side: 'left', at: 27, label: 'Change month', text: 'The arrows on both sides move one month back or forward.' },
            { n: 4, x: 7.2, y: 61.9, side: 'left', at: 61.9, label: 'Days', text: 'Click the first day, then the last day. Days in grey are in the future.' },
          ],
        },
        {
          type: 'p',
          text: 'Dates mean the day the post was **published**, not the day the system found it. Click the × on the date button to show all dates again.',
        },
      ],
    },
    {
      id: 'hashtag',
      group: 'Finding what matters',
      title: 'Searching a hashtag on X',
      blurb: 'Look on X itself, not only in saved mentions.',
      blocks: [
        {
          type: 'p',
          text: 'A normal search looks only at mentions that are already saved. For a hashtag you can also look on X itself.',
        },
        {
          type: 'steps',
          items: [
            { text: 'Type the hashtag in the search box, starting with `#`.' },
            { text: 'Click the **Fetch** button that appears.' },
            { text: 'Wait for the message. New posts are added to your feed and then analysed.' },
          ],
        },
        {
          type: 'callout',
          tone: 'tip',
          title: 'Need it every day?',
          text: 'Fetch looks once. To follow a hashtag all the time, add it under **Keywords**.',
        },
      ],
    },
    {
      id: 'leaders',
      group: 'Finding what matters',
      title: 'Sentiment Leaders',
      blurb: 'The 100 accounts with the most positive, negative or moderate posts. Use it to find your strongest supporters and most active critics.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/leaders.png',
          dims: [1280, 956],
          alt: 'The Sentiment Leaders window',
          caption: 'The Sentiment Leaders window.',
          markers: [
            { n: 1, x: 1.9, y: 13.7, side: 'left', at: 13.7, label: 'Tone', text: 'Positive, Negative or Moderate, with the number of accounts.' },
            { n: 2, x: 59.7, y: 10.6, side: 'top', at: 59.7, label: 'Platform', text: 'All platforms or one.' },
            { n: 3, x: 98, y: 13.7, side: 'right', at: 13.7, label: 'Search', text: 'Find one account in the list.' },
            { n: 4, x: 2, y: 27.8, side: 'left', at: 27.8, label: 'Account', text: 'The name and handle, highest number of posts first.' },
            { n: 5, x: 64, y: 93.4, side: 'bottom', at: 64, label: 'Posts', text: 'How many posts with this tone.' },
            { n: 6, x: 96.4, y: 27.8, side: 'right', at: 27.8, label: 'View Posts', text: 'Closes the window and shows only this account’s posts in the feed.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'This list counts tone',
          text: 'An account high in the Negative list may be criticising your opponents. Click **View Posts** and read a few before you decide.',
        },
      ],
    },

    // ══════════════════════════════════════════ BRINGING IN MORE
    {
      id: 'keywords',
      group: 'Choosing what is collected',
      title: 'Keywords',
      blurb: 'Keywords decide what comes into your feed. If something important is missing, look here first.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/keywords.png',
          dims: [840, 568],
          alt: 'The Keywords window',
          caption: 'The Keywords window.',
          markers: [
            { n: 1, x: 3, y: 27.8, side: 'left', at: 27.8, label: 'New keyword', text: 'A name, hashtag, phrase or place, in any language.' },
            { n: 2, x: 69.2, y: 22.8, side: 'top', at: 67, label: 'Category', text: 'Leave it on Mention, or choose Hate, Threat or Violence for warning words.' },
            { n: 3, x: 81, y: 22.8, side: 'top', at: 82, label: 'Language', text: 'The language of the word.' },
            { n: 4, x: 97, y: 27.1, side: 'right', at: 27.1, label: 'Add', text: 'Saves the keyword.' },
            { n: 5, x: 3, y: 53, side: 'left', at: 53, label: 'Your keywords', text: 'Everything being tracked now.' },
            { n: 6, x: 95.6, y: 45.2, side: 'right', at: 45.2, label: 'Remove', text: 'Stops tracking this word.' },
            { n: 7, x: 97, y: 91.4, side: 'right', at: 91.4, label: 'Fetch now', text: 'Starts a collection at once. You can close the window while it runs.' },
          ],
        },
        {
          type: 'steps',
          items: [
            { text: 'Click **Keywords** at the top of the page.' },
            { text: 'Type one word or phrase, and choose its language.' },
            { text: 'Click **Add**.', note: 'It is used from the next automatic collection.' },
            { text: 'Click **Fetch now** if you do not want to wait.' },
          ],
        },
        {
          type: 'dodont',
          title: 'Choosing good keywords',
          items: [
            { good: 'The leader’s full name', poor: 'Only a common first name', why: 'A common name brings in strangers.' },
            { good: 'The name in the local script as well', poor: 'English only', why: 'Many people post in their own language.' },
            { good: 'A place name with the leader’s or party’s name', poor: 'Only the place name', why: 'A place alone brings in weather, sports and adverts.' },
          ],
        },
      ],
    },
    {
      id: 'add-account',
      group: 'Choosing what is collected',
      title: 'Add Account',
      blurb: 'Add your own official accounts. Posts that tag them come into the feed.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/addaccount.png',
          dims: [560, 575],
          alt: 'The Add Account window',
          caption: 'The Add Account window.',
          markers: [
            { n: 1, x: 94, y: 35.9, side: 'right', at: 35.9, label: 'Platform', text: 'X or Facebook.' },
            { n: 2, x: 6, y: 54.1, side: 'left', at: 54.1, label: 'Handle', text: 'The account name, without the @.' },
            { n: 3, x: 6, y: 77.6, side: 'left', at: 77.6, label: 'Department', text: 'Optional. A note for your team.' },
            { n: 4, x: 94, y: 90.7, side: 'right', at: 90.7, label: 'Add Source', text: 'Saves the account.' },
          ],
        },
        {
          type: 'list',
          items: [
            'There is a limit on how many accounts you can add for each platform. The page tells you when you reach it.',
            'To see one account’s posts, choose it under **Official Handle**.',
            'To stop following an account, open **Official Handle** on the **All** tab and click the bin beside it.',
          ],
        },
      ],
    },
    {
      id: 'add-tweet',
      group: 'Choosing what is collected',
      title: 'Add Tweet',
      blurb: 'Bring in a post on X that is not in your feed yet.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/addtweet.png',
          dims: [560, 268],
          alt: 'The Add Tweet window',
          caption: 'The Add Tweet window.',
          markers: [
            { n: 1, x: 6, y: 58.9, side: 'left', at: 58.9, label: 'Link', text: 'Paste the full link of the post, or its number.' },
            { n: 2, x: 94, y: 80.8, side: 'right', at: 80.8, label: 'Import', text: 'Brings the post in and analyses it.' },
          ],
        },
        { type: 'p', text: 'If the post is already in your feed, the page says so and nothing is added twice.' },
      ],
    },

    // ══════════════════════════════════════════ NEWS AND LIVE
    {
      id: 'rss',
      group: 'News and live video',
      title: 'RSS News',
      blurb: 'What the newspapers and news sites say.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/rss.png',
          dims: [1760, 780],
          alt: 'The RSS News tab',
          caption: 'The RSS News tab, on Articles Feed.',
          markers: [
            { n: 1, x: 0.3, y: 11.8, side: 'left', at: 10, label: 'Four screens', text: 'Articles Feed, Live Search, District Coverage and Keywords.' },
            { n: 2, x: 1.3, y: 22, side: 'left', at: 21, label: 'Search and filters', text: 'By words, place, category, source, leader and dates.' },
            { n: 3, x: 1.3, y: 27.9, side: 'left', at: 32, label: 'Tone', text: 'How the article sounds.' },
            { n: 4, x: 25.4, y: 30.4, side: 'bottom', at: 25.2, label: 'Impact', text: 'What it means for you: Against you, For you, Neutral, Unrelated or Not analysed.' },
            { n: 5, x: 87.6, y: 30.8, side: 'right', at: 33, label: 'Clear All', text: 'Deletes every article. Only some users see it.' },
            { n: 6, x: 16.9, y: 96.6, side: 'bottom', at: 13, label: 'Read More', text: 'Opens the article inside the page.' },
            { n: 7, x: 21.8, y: 96.6, side: 'bottom', at: 19.4, label: 'Source', text: 'Opens it on the news site.' },
          ],
        },
        {
          type: 'terms',
          items: [
            { name: 'Articles Feed', text: 'Articles already collected and analysed. Start here.' },
            { name: 'Live Search', text: 'Searches Google News now. The results are **not saved** and are not analysed.' },
            { name: 'District Coverage', text: 'Which newspapers write about a district, and how much of it is for or against you.' },
            { name: 'Keywords', text: 'The words used to collect news.' },
          ],
        },
        {
          type: 'callout',
          tone: 'danger',
          title: 'Clear All cannot be undone',
          text: 'It deletes all collected articles for everyone, not only the ones on your screen. To hide articles, use the filters.',
        },
      ],
    },
    {
      id: 'live',
      group: 'News and live video',
      title: 'YouTube LIVE',
      blurb: 'Follow a channel while it is live. The system reads the chat as people write and counts how much of it is positive or negative.',
      blocks: [
        {
          type: 'shot',
          src: '/help/mentions/live.png',
          dims: [1765, 700],
          alt: 'The YouTube LIVE tab',
          caption: 'The YouTube LIVE tab with one channel on air.',
          markers: [
            { n: 1, x: 81.7, y: 0.9, side: 'top', at: 81.7, label: 'Check for live', text: 'Looks now whether your channels are on air.' },
            { n: 2, x: 95.5, y: 2.2, side: 'top', at: 95.5, label: 'Auto-check', text: 'How often the page looks by itself: from 3 minutes to 1 hour.' },
            { n: 3, x: 0.4, y: 12.5, side: 'left', at: 12.5, label: 'Add a channel', text: 'Type its @name, its ID or its YouTube link, then click **Add Channel**.' },
            { n: 4, x: 0.4, y: 27.5, side: 'left', at: 27.5, label: 'Your channels', text: 'A red LIVE mark means it is on air. Click a channel to watch it. The bin removes it.' },
            { n: 5, x: 9.7, y: 37.8, side: 'left', at: 41, label: 'Reading speed', text: 'How often the chat of this channel is read.' },
            { n: 6, x: 69.8, y: 19, side: 'top', at: 69.8, label: 'Unmute', text: 'The video starts without sound. Click to hear it.' },
            { n: 7, x: 98.6, y: 36, side: 'right', at: 36, label: 'Chat Sentiment', text: 'Messages read so far, by tone.' },
            { n: 8, x: 98.6, y: 61, side: 'right', at: 61, label: 'Top Participants', text: 'Who writes the most, and how many of their messages are negative.' },
          ],
        },
        {
          type: 'p',
          text: 'Below the video is the live chat. Click **Freeze view** to stop it moving while you read, or use its search box to find a word.',
        },
      ],
    },

    // ══════════════════════════════════════════ EVERY DAY
    {
      id: 'daily',
      group: 'Every day',
      title: 'A ten-minute daily check',
      blurb: 'Seven steps to stay on top of everything.',
      blocks: [
        {
          type: 'steps',
          items: [
            { text: 'Open **Mentions** and click **Refresh**.' },
            { text: 'Set the stance to **Opposing** and the date to **Last 7 days**. Read the newest ones first.' },
            { text: 'Open **Details** on anything serious, and pass its complaint code to your team.' },
            { text: 'Set the stance to **Supportive** and pick a post or two worth sharing.' },
            { text: 'Set the confidence to **Needs review** and check the doubtful ones.' },
            { text: 'Open **RSS News** and click **Against you**.' },
            { text: 'Set the filters back when you finish.' },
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
            { problem: 'The list is empty or too short', why: 'A filter is still on.', fix: 'Click **Clear all**, then set stance, confidence, dates and search back yourself.' },
            { problem: 'Refresh brings nothing new', why: 'Refresh shows saved mentions only.', fix: 'Wait for the next collection, or click **Keywords**, then **Fetch now**.' },
            { problem: 'An important post is missing', why: 'It did not match a keyword or an account.', fix: 'Bring it in with **Add Tweet**, then add a keyword for next time.' },
            { problem: 'Many posts are not about you', why: 'A keyword is too common.', fix: 'Remove it, and add a longer, more exact phrase.' },
            { problem: 'A verdict looks wrong', why: 'Sarcasm and mixed languages are hard to read.', fix: 'Read the post and use your own judgement. The verdict is a guide, not a decision.' },
            { problem: 'A card has no location', why: 'The post does not say which place it is about.', fix: 'Nothing is wrong. Open the post if you need to know.' },
            { problem: '“Image unavailable”', why: 'The platform no longer shares the picture.', fix: 'Open **Details**, then **View Original Post**.' },
            { problem: 'The original post does not open', why: 'The writer deleted it or made it private.', fix: 'The text saved here is still available.' },
          ],
        },
      ],
    },
  ],
};

export default mentions;
