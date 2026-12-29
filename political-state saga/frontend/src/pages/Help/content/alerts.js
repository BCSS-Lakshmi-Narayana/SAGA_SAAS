import { AlertTriangle } from 'lucide-react';

/**
 * Help content: Alerts.
 *
 * Shared by every tenant, so nothing here names a party, a person or a state.
 * Block types are listed in ../HelpArticle.jsx. In text: **bold**, `code`, [[positive|Badge]].
 * Markers: x and y are the target, in percent of the picture; side and at place the number.
 */

const alerts = {
  id: 'alerts',
  page: '/alerts',
  title: 'Alerts',
  icon: AlertTriangle,
  summary: 'Posts from the accounts you watch, each marked with how serious it is and whether it helps or hurts you. Use it to see trouble early and decide what to do about it.',
  tasks: [
    { text: 'See the most serious alerts first', to: 'filters' },
    { text: 'Understand the badges on an alert', to: 'risk-stance' },
    { text: 'Mark an alert as handled', to: 'actions' },
    { text: 'Send an alert to my team on WhatsApp', to: 'share' },
    { text: 'Check a link someone sent me', to: 'investigate' },
    { text: 'Watch a new account', to: 'add-resource' },
    { text: 'See who keeps reposting an account', to: 'engagers' },
    { text: 'Fix something that looks wrong', to: 'problems' },
  ],
  sections: [
    // ══════════════════════════════════════════ START HERE
    {
      id: 'what-it-is',
      group: 'Start here',
      title: 'What Alerts is for',
      blurb: 'How it differs from Mentions, and when to use it.',
      blocks: [
        {
          type: 'p',
          text: 'You choose the accounts and channels to watch: opponents, news channels, active critics. The system reads every new post from them and makes one alert for each post.',
        },
        {
          type: 'terms',
          items: [
            { name: 'Alerts', text: 'What the accounts **you chose to watch** are posting.' },
            { name: 'Mentions', text: 'What **anyone** is posting about you, found by keywords and tags.' },
          ],
        },
        {
          type: 'callout',
          tone: 'tip',
          title: 'When to open it',
          text: 'Look here at least twice a day, and always when something is going wrong. A post that is spreading fast shows up here with a **VIRAL** mark.',
        },
      ],
    },
    {
      id: 'screen',
      group: 'Start here',
      title: 'A tour of the screen',
      blurb: 'Every part of the page, numbered.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/overview.png',
          dims: [2000, 1125],
          alt: 'The Alerts page',
          caption: 'The Alerts page. Names, handles and profile photos are hidden in every screenshot of this guide.',
          markers: [
            { n: 1, x: 83.2, y: 12.2, side: 'top', at: 80, label: 'Frequent Engagers', text: 'The people who repost the watched accounts the most.' },
            { n: 2, x: 93.3, y: 12.2, side: 'top', at: 93.3, label: 'Add Resource', text: 'Add a new account to watch.' },
            { n: 3, x: 6.9, y: 23.8, side: 'left', at: 23.8, label: 'Search', text: 'Find any word, name or handle. Paste a link here to check one post.' },
            { n: 4, x: 98.3, y: 23.8, side: 'right', at: 23.8, label: 'Filters', text: 'Platform, category, keyword and dates.' },
            { n: 5, x: 7.6, y: 31.3, side: 'left', at: 31.3, label: 'Risk buttons', text: 'All, Negative, Moderate, Positive and Viral. See “Filters”.' },
            { n: 6, x: 7.6, y: 39.3, side: 'left', at: 39.3, label: 'Topics', text: 'What the posts are about, with the number of alerts for each.' },
            { n: 7, x: 6.3, y: 46, side: 'left', at: 47, label: 'Count', text: 'How many alerts match your filters.' },
            { n: 8, x: 98.8, y: 46, side: 'right', at: 46, label: 'Order', text: 'The newest posts always come first.' },
            { n: 9, x: 6.9, y: 68, side: 'left', at: 68, label: 'An alert', text: 'One post. See “Reading an alert”.' },
          ],
        },
        {
          type: 'p',
          text: 'More alerts load by themselves as you scroll down. The page also looks for new ones every two minutes. When it finds some, a **New Alerts** button appears at the bottom right; click it to load them.',
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'A button is missing?',
          text: 'Frequent Engagers, Add Resource and each risk button are shown only to users who have been given them. Ask your administrator if you need one.',
        },
      ],
    },

    // ══════════════════════════════════════════ READING AN ALERT
    {
      id: 'card',
      group: 'Understanding an alert',
      title: 'Reading an alert',
      blurb: 'What each part of an alert tells you, and what each button does.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/card.png',
          dims: [601, 846],
          alt: 'One alert',
          caption: 'One alert from X.',
          markers: [
            { n: 1, x: 11, y: 2.3, side: 'top', at: 9, label: 'Stance', text: 'Whether the post helps or hurts you.' },
            { n: 2, x: 28.4, y: 2.3, side: 'top', at: 26, label: 'Risk', text: 'How much attention the post needs.' },
            { n: 3, x: 41.9, y: 2.3, side: 'top', at: 42, label: 'Viral', text: 'Shown only when the post is spreading fast.' },
            { n: 4, x: 53, y: 5.6, side: 'top', at: 56, label: 'Format & Share', text: 'Prepares a message for WhatsApp.' },
            { n: 5, x: 68.6, y: 5.8, side: 'top', at: 69.5, label: 'Download', text: 'Saves the pictures or the video.' },
            { n: 6, x: 75.2, y: 5.6, side: 'top', at: 80, label: 'Analyze Engagers', text: 'Finds who reposts this account. See “Frequent Engagers”.' },
            { n: 7, x: 83.6, y: 5.6, side: 'top', at: 91, label: 'Delete', text: 'Removes the alert for everyone. Only administrators see it.' },
            { n: 8, x: 24.2, y: 7.5, side: 'left', at: 7.5, label: 'Action', text: 'Acknowledge, escalate or mark as a false positive.' },
            { n: 9, x: 94.3, y: 7.5, side: 'right', at: 7.5, label: 'View Details', text: 'Shows how the system read the post.' },
            { n: 10, x: 4.6, y: 13.7, side: 'left', at: 14.5, label: 'Who posted it', text: 'The name and handle of the account.' },
            { n: 11, x: 4.8, y: 31.3, side: 'left', at: 31.3, label: 'Read more and Translate', text: 'Open the full text, or read it in another language.' },
            { n: 12, x: 96, y: 58, side: 'right', at: 58, label: 'Pictures and video', text: 'Videos play inside the card.' },
            { n: 13, x: 4.8, y: 86.7, side: 'left', at: 85.5, label: 'Date and views', text: 'When it was posted, and how many people have seen it.' },
            { n: 14, x: 7.5, y: 93, side: 'left', at: 93, label: 'Reactions', text: 'Replies, reposts and likes.' },
          ],
        },
        {
          type: 'terms',
          items: [
            { name: 'Colour on the left edge', text: 'The **risk**: green for low, amber for medium, red for high.' },
            { name: 'Click an empty part', text: 'Opens the original post on its own platform.' },
            { name: 'The + button', text: 'Appears when you are not watching this account yet. Click it to add the account.' },
            { name: 'Deleted', text: 'The writer has removed the post. The copy saved here stays.' },
          ],
        },
        {
          type: 'callout',
          tone: 'warn',
          title: 'The REVIEW badge',
          text: 'A yellow [[amber|REVIEW]] badge means the system is not sure of its verdict. Read the post yourself before you act on it.',
        },
      ],
    },
    {
      id: 'risk-stance',
      group: 'Understanding an alert',
      title: 'Risk and stance',
      blurb: 'How serious a post is, and whether it is good or bad for you.',
      blocks: [
        {
          type: 'p',
          text: 'These are two different questions. A harsh attack on your opponent can be high risk, because many people will react to it, and still be supportive of you.',
        },
        {
          type: 'compare',
          items: [
            {
              name: 'Risk', text: 'How much attention does it need?',
              values: [
                { tone: 'negative', label: 'High', text: 'Serious claims, hate or threats, or spreading very fast.', action: 'Read it now.' },
                { tone: 'amber', label: 'Medium', text: 'Criticism or a complaint that could grow.', action: 'Read it today.' },
                { tone: 'positive', label: 'Low', text: 'Ordinary posts.', action: 'Read it when you have time.' },
              ],
            },
            {
              name: 'Stance', text: 'What does it mean for you?',
              values: [
                { tone: 'positive', label: 'Supportive', text: 'Good for your leader or party.' },
                { tone: 'negative', label: 'Opposing', text: 'Against your leader or party.' },
                { tone: 'neutral', label: 'Neutral', text: 'About you, but takes no side.' },
                { tone: 'neutral', label: 'Unrelated', text: 'Not about you or your politics.' },
              ],
            },
          ],
        },
        {
          type: 'recipes',
          title: 'Reading the two together',
          items: [
            { goal: 'Act on it first', pick: [{ filter: 'Risk', tone: 'negative', value: 'High' }, { filter: 'Stance', tone: 'negative', value: 'Opposing' }] },
            { goal: 'Watch it, do not rush', pick: [{ filter: 'Risk', tone: 'amber', value: 'Medium' }, { filter: 'Stance', tone: 'negative', value: 'Opposing' }] },
            { goal: 'Could be useful to you', pick: [{ filter: 'Risk', tone: 'negative', value: 'High' }, { filter: 'Stance', tone: 'positive', value: 'Supportive' }] },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'The word “indirect”',
          text: '**Supportive (indirect)** means the post does not praise you. It helps you because it criticises your opponent.',
        },
      ],
    },
    {
      id: 'viral',
      group: 'Understanding an alert',
      title: 'Viral alerts',
      blurb: 'Posts that are spreading unusually fast.',
      blocks: [
        {
          type: 'p',
          text: 'An alert is marked **VIRAL** when its likes, reposts, comments or views pass a limit soon after it was posted. Each platform has its own limits, and an administrator sets them under **Settings**.',
        },
        {
          type: 'list',
          items: [
            'Click the **Viral** button to see only these alerts.',
            'A viral post that is **against you** also gets a higher risk level.',
            'A viral post that **supports you** keeps its normal risk level. It is good news, so consider sharing it.',
          ],
        },
        {
          type: 'callout',
          tone: 'tip',
          title: 'The first hours matter',
          text: 'If a viral post is against you, tell your team at once. An answer given early reaches far more people than one given the next day.',
        },
      ],
    },
    {
      id: 'details',
      group: 'Understanding an alert',
      title: 'Why an alert got its risk level',
      blurb: 'Click the eye button, **View Details**, on an alert.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/details.png',
          dims: [840, 1013],
          alt: 'The alert details window',
          caption: 'The alert details window. Scroll down inside it for the post itself.',
          markers: [
            { n: 1, x: 3, y: 16.8, side: 'left', at: 16.8, label: 'Risk level', text: 'Low, medium or high.' },
            { n: 2, x: 97, y: 16.8, side: 'right', at: 16.8, label: 'Risk score', text: 'The same answer as a number, from 0 to 100%.' },
            { n: 3, x: 3, y: 27.5, side: 'left', at: 27.5, label: 'Sentiment', text: 'The tone of the words.' },
            { n: 4, x: 3, y: 34.7, side: 'left', at: 34.7, label: 'Stance', text: 'What the post means for you.' },
            { n: 5, x: 3, y: 45.2, side: 'left', at: 45.2, label: 'Moderation category', text: 'Shows hate speech, violence and similar. Normal means nothing was found.' },
            { n: 6, x: 3, y: 55.7, side: 'left', at: 55.7, label: 'Topic', text: 'What the post is about, with a one-line summary under it.' },
            { n: 7, x: 97, y: 74.4, side: 'right', at: 74.4, label: 'Reasoning', text: 'The reason for the verdict. It can be a short technical note.' },
            { n: 8, x: 3, y: 84.4, side: 'left', at: 84.4, label: 'Laws and platform policies', text: 'Laws or platform rules the post may break. It is a hint, not legal advice.' },
          ],
        },
      ],
    },

    // ══════════════════════════════════════════ ACTING ON AN ALERT
    {
      id: 'actions',
      group: 'Acting on an alert',
      title: 'Acknowledge, escalate or dismiss',
      blurb: 'Tell your team what you decided. Click **Action** on the alert.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/action.png',
          dims: [601, 263],
          alt: 'The Action menu',
          caption: 'The Action menu of a new alert.',
          markers: [
            { n: 1, x: 24, y: 24.3, side: 'left', at: 24.3, label: 'Action', text: 'Opens the menu.' },
            { n: 2, x: 24, y: 42.9, side: 'left', at: 42.9, label: 'Acknowledge', text: 'You have seen it and nothing more is needed.' },
            { n: 3, x: 24, y: 58.1, side: 'left', at: 61.5, label: 'Escalate', text: 'It is serious and someone senior must look at it.' },
            { n: 4, x: 24, y: 73.3, side: 'left', at: 80, label: 'False Positive', text: 'It should not have been an alert.' },
          ],
        },
        {
          type: 'p',
          text: 'The alert stays in the list after you decide. You can open **Action** again and move it to another state.',
        },
        {
          type: 'shot',
          src: '/help/alerts/escalated.png',
          dims: [601, 288],
          alt: 'An escalated alert',
          caption: 'After you escalate, a Generate button appears on the alert.',
          markers: [
            { n: 1, x: 24.6, y: 21.3, side: 'left', at: 21.3, label: 'Action', text: 'Move the alert to Acknowledged or False Positive.' },
            { n: 2, x: 52.4, y: 17, side: 'top', at: 52.4, label: 'Generate', text: 'Opens a formal notice for this post in a new tab, ready to print or save as PDF.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'Generate says “Access Denied”?',
          text: 'The notice page is open only to some administrators. Ask yours to prepare it.',
        },
        {
          type: 'callout',
          tone: 'danger',
          title: 'Delete is permanent',
          text: 'A deleted alert cannot be brought back. If an alert is only not useful, choose **False Positive** instead.',
        },
      ],
    },
    {
      id: 'share',
      group: 'Acting on an alert',
      title: 'Sharing on WhatsApp',
      blurb: 'Send an alert to your team as a ready-made message.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/share.png',
          dims: [875, 588],
          alt: 'The Format & Share window',
          caption: 'The Format & Share window.',
          markers: [
            { n: 1, x: 3, y: 48, side: 'left', at: 48, label: 'The message', text: 'Who posted, the text, the link and the views.' },
            { n: 2, x: 75, y: 95.5, side: 'bottom', at: 72, label: 'Cancel', text: 'Closes the window. Nothing is sent.' },
            { n: 3, x: 97, y: 90.9, side: 'right', at: 90.9, label: 'Share', text: 'Copies the message and opens WhatsApp.' },
          ],
        },
        {
          type: 'steps',
          items: [
            { text: 'Click **Format & Share** on the alert.' },
            { text: 'Read the message and click **Share**.' },
            { text: 'In WhatsApp, open the right chat and **paste** the message.', note: 'The message is only copied. Nothing is sent until you press Send in WhatsApp.' },
          ],
        },
        {
          type: 'callout',
          tone: 'warn',
          title: 'Check the group first',
          text: 'Make sure WhatsApp has opened the chat you want before you paste.',
        },
      ],
    },

    // ══════════════════════════════════════════ FINDING ALERTS
    {
      id: 'filters',
      group: 'Finding the right alerts',
      title: 'Filters',
      blurb: 'Bring the alerts that matter to the top.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/filters.png',
          dims: [1835, 306],
          alt: 'The filters',
          caption: 'Only the high-risk alerts are shown.',
          markers: [
            { n: 1, x: 28, y: 2.5, side: 'top', at: 28, label: 'Search', text: 'Any word, name or handle.' },
            { n: 2, x: 61.4, y: 2.5, side: 'top', at: 60, label: 'Platform', text: 'X, YouTube, Facebook or Instagram.' },
            { n: 3, x: 71.1, y: 2.5, side: 'top', at: 70.7, label: 'Category', text: 'The type you gave the account when you added it.' },
            { n: 4, x: 80.9, y: 2.5, side: 'top', at: 81.4, label: 'Keyword', text: 'Alerts that contain one of your keywords.' },
            { n: 5, x: 92.6, y: 2.5, side: 'top', at: 92.6, label: 'Date range', text: 'Click the first day, then the last day.' },
            { n: 6, x: 0.9, y: 39.2, side: 'left', at: 36, label: 'Risk buttons', text: 'Click one. Click it again to reload the list.' },
            { n: 7, x: 0.9, y: 68.4, side: 'left', at: 70, label: 'Topics', text: 'Click a topic to see only that. Click it again to go back.' },
          ],
        },
        {
          type: 'compare',
          items: [
            {
              name: 'The risk buttons', text: 'They show how serious a post is, not its stance.',
              values: [
                { tone: 'negative', label: 'Negative', text: 'Alerts with **high** risk.' },
                { tone: 'amber', label: 'Moderate', text: 'Alerts with **medium** risk.' },
                { tone: 'positive', label: 'Positive', text: 'Alerts with **low** risk.' },
                { tone: 'neutral', label: 'Viral', text: 'Posts spreading fast, at any risk level.' },
              ],
            },
          ],
        },
        {
          type: 'recipes',
          title: 'Useful combinations',
          items: [
            { goal: 'What needs me now', pick: [{ filter: 'Risk', tone: 'negative', value: 'Negative' }] },
            { goal: 'What is spreading today', pick: [{ filter: 'Risk', tone: 'neutral', value: 'Viral' }, { filter: 'Date range', tone: 'neutral', value: 'Today' }] },
            { goal: 'Public problems raised by others', pick: [{ filter: 'Topic', tone: 'neutral', value: 'Public Complaint' }] },
            { goal: 'What one account is saying', pick: [{ filter: 'Search', tone: 'neutral', value: 'Its handle' }] },
          ],
        },
        {
          type: 'callout',
          tone: 'warn',
          title: 'Clearing the filters',
          text: 'When nothing matches, a **Clear All Filters** link appears. It does not clear the dates. To show all dates again, reload the page.',
        },
      ],
    },
    {
      id: 'stories',
      group: 'Finding the right alerts',
      title: 'Instagram stories',
      blurb: 'Stories disappear after a day. The system can keep a copy.',
      blocks: [
        {
          type: 'p',
          text: 'Choose **Instagram** as the platform. Three more buttons appear under the topics.',
        },
        {
          type: 'terms',
          items: [
            { name: 'All Posts & Reels', text: 'Normal posts and short videos.' },
            { name: 'Stories (Last 24 hrs)', text: 'Stories from the last day. You can show all of them, only the live ones, or only the ones already deleted.' },
            { name: 'Captured Stories', text: 'Saved copies, including stories that are no longer on Instagram. Pick dates to go back in time.' },
          ],
        },
      ],
    },
    {
      id: 'investigate',
      group: 'Finding the right alerts',
      title: 'Checking a link',
      blurb: 'Someone sent you a post from an account you do not watch? Check it here.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/investigate.png',
          dims: [1835, 78],
          alt: 'A link pasted into the search box',
          caption: 'The Investigate button appears when you paste a link.',
          markers: [
            { n: 1, x: 12, y: 82, side: 'bottom', at: 12, label: 'The link', text: 'Paste the full address of the post.' },
            { n: 2, x: 52.1, y: 74, side: 'bottom', at: 52.1, label: 'Investigate', text: 'Reads the post and gives it a risk level and a topic.' },
          ],
        },
        {
          type: 'steps',
          items: [
            { text: 'Copy the link of the post. X, YouTube and Instagram links work best.' },
            { text: 'Paste it in the search box and click **Investigate**.' },
            { text: 'Wait until it finishes. The post is saved as a new alert and shown in the list.' },
          ],
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'It did not work?',
          text: 'The post may be private or deleted. Open the link in your browser to check.',
        },
      ],
    },

    // ══════════════════════════════════════════ WATCHING ACCOUNTS
    {
      id: 'add-resource',
      group: 'Choosing whom to watch',
      title: 'Add Resource',
      blurb: 'Every alert comes from an account on your watch list. Add one here.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/add.png',
          dims: [840, 1013],
          alt: 'The top of the Add Profile window',
          caption: 'The top of the window. Only the first few fields matter for most accounts.',
          markers: [
            { n: 1, x: 5.6, y: 19.3, side: 'left', at: 19.3, label: 'Real Name', text: 'The person or organisation.' },
            { n: 2, x: 5.6, y: 30.4, side: 'left', at: 30.4, label: 'Category', text: 'Political, Communal, Defamation and so on. You can filter alerts by it later.' },
            { n: 3, x: 5.6, y: 57.3, side: 'left', at: 57.3, label: 'Other details', text: 'Leave these empty unless you have been asked to fill them in.' },
            { n: 4, x: 96.8, y: 95.7, side: 'right', at: 95.7, label: 'Add Source', text: 'Saves everything. Click it only after adding a social profile below.' },
          ],
        },
        {
          type: 'shot',
          src: '/help/alerts/profile.png',
          dims: [840, 1013],
          alt: 'The social media part of the window',
          caption: 'Scroll down to Social Media Profiles. This is the part that starts the watching.',
          markers: [
            { n: 1, x: 94.2, y: 67.4, side: 'right', at: 67.4, label: 'Add Profile', text: 'Opens the fields for that platform. Add as many as you need.' },
            { n: 2, x: 7.7, y: 31.4, side: 'left', at: 31.4, label: 'Handle', text: 'The account name, exactly as on the platform.' },
            { n: 3, x: 92.3, y: 31.4, side: 'right', at: 31.4, label: 'Display Name', text: 'A name you will recognise.' },
            { n: 4, x: 7.7, y: 39.8, side: 'left', at: 39.8, label: 'User ID', text: 'Fills in by itself.' },
            { n: 5, x: 92.3, y: 39.8, side: 'right', at: 39.8, label: 'Category', text: 'The type of account.' },
            { n: 6, x: 7.7, y: 48.1, side: 'left', at: 48.1, label: 'Priority', text: 'High-priority accounts are checked first.' },
            { n: 7, x: 7.7, y: 53.1, side: 'left', at: 56.4, label: 'Active', text: 'Keep it on. Turn it off to stop watching for a while.' },
          ],
        },
        {
          type: 'steps',
          items: [
            { text: 'Click **Add Resource** at the top of the page.' },
            { text: 'Type the **Real Name** and choose a **Category**.' },
            { text: 'Scroll down and click **Add Profile** beside the platform.' },
            { text: 'Fill in the **Handle** and the **Display Name**. Both are needed.' },
            { text: 'Click **Add Source**.', note: 'New alerts start to appear after the next collection.' },
          ],
        },
        {
          type: 'callout',
          tone: 'tip',
          title: 'A quicker way',
          text: 'See a **+** button on an alert? Click it. The window opens with the account already filled in.',
        },
        {
          type: 'dodont',
          title: 'Choosing good accounts',
          items: [
            { good: 'The opponent’s official account', poor: 'Their fan pages', why: 'Official accounts post the claims that others repeat.' },
            { good: 'Two or three local news channels', poor: 'Every news channel', why: 'Too many accounts bury the alerts that matter.' },
            { good: 'Critics who post often about your area', poor: 'Someone who posted once', why: 'Watch accounts that keep coming back.' },
          ],
        },
      ],
    },
    {
      id: 'engagers',
      group: 'Choosing whom to watch',
      title: 'Frequent Engagers',
      blurb: 'The people who repost the watched X accounts the most. They are the network behind a message.',
      blocks: [
        {
          type: 'shot',
          src: '/help/alerts/engagers.png',
          dims: [1300, 923],
          alt: 'The Top Engagers list',
          caption: 'Top Engagers: everyone, across all watched accounts.',
          markers: [
            { n: 1, x: 1.6, y: 10.6, side: 'left', at: 10.6, label: 'Top Engagers', text: 'People, most active first.' },
            { n: 2, x: 19.7, y: 8.4, side: 'top', at: 19.7, label: 'Accounts', text: 'The watched accounts. Click one to see its own supporters.' },
            { n: 3, x: 88, y: 2.6, side: 'top', at: 86, label: 'Search', text: 'Find one person.' },
            { n: 4, x: 60.3, y: 98, side: 'bottom', at: 60.3, label: 'Total Engagements', text: 'How many posts they reposted.' },
            { n: 5, x: 77.8, y: 98, side: 'bottom', at: 77.8, label: 'Accounts Engaged', text: 'How many watched accounts they repost. A higher number means they link groups together.' },
            { n: 6, x: 96.2, y: 23.5, side: 'right', at: 23.5, label: 'Type', text: 'From super-active down to one-time.' },
          ],
        },
        {
          type: 'shot',
          src: '/help/alerts/network.png',
          dims: [1300, 880],
          alt: 'The network of one account',
          caption: 'One account opened from the Accounts tab.',
          markers: [
            { n: 1, x: 1.8, y: 4.9, side: 'left', at: 4.9, label: 'Back', text: 'Returns to the list.' },
            { n: 2, x: 8.3, y: 53.5, side: 'left', at: 53.5, label: 'Network Map', text: 'The eight most active people around the account. The red number is how many posts they reposted. Click a face to start watching that person.' },
            { n: 3, x: 52.6, y: 10.2, side: 'top', at: 52.6, label: 'All Engagers', text: 'The full list, most active first.' },
            { n: 4, x: 99, y: 12.7, side: 'right', at: 12.7, label: 'Search', text: 'Find one person in this list.' },
            { n: 5, x: 81.6, y: 95, side: 'bottom', at: 81.6, label: 'Retweeted', text: '7 / 13 means they reposted 7 of its 13 posts.' },
            { n: 6, x: 96.2, y: 22.8, side: 'right', at: 25, label: 'Add', text: 'Puts the person on your watch list.' },
            { n: 7, x: 58, y: 99, side: 'bottom', at: 58, label: 'Colours', text: 'How often they repost: red is the most often.' },
          ],
        },
        {
          type: 'p',
          text: 'The numbers cover the last 30 days and are updated by the system. To check one account now, click the **Analyze Engagers** button on any of its alerts.',
        },
        {
          type: 'callout',
          tone: 'info',
          title: 'An account shows “failed”?',
          text: 'X did not give the data that time. Open the **Accounts** tab, click **Show failed**, then **Retry**.',
        },
      ],
    },

    // ══════════════════════════════════════════ EVERY DAY
    {
      id: 'daily',
      group: 'Every day',
      title: 'A five-minute check',
      blurb: 'Do this in the morning and again in the evening.',
      blocks: [
        {
          type: 'steps',
          items: [
            { text: 'Open **Alerts** and click **Negative**. Read every high-risk alert.' },
            { text: 'Click **Viral** and see what is spreading.' },
            { text: 'For anything serious, choose **Action**, then **Escalate**, and send it with **Format & Share**.' },
            { text: 'Mark the rest as **Acknowledge** or **False Positive**.' },
            { text: 'Click **Moderate** and look for a topic that keeps coming back.' },
            { text: 'Once a week, open **Frequent Engagers** and look for new names.' },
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
            { problem: 'No alerts found', why: 'A filter is still on, or no account is being watched.', fix: 'Click **Clear All Filters**. If it stays empty, reload the page, then check that accounts have been added.' },
            { problem: 'A post I saw is not here', why: 'Its account is not on your watch list.', fix: 'Paste its link and click **Investigate**. Then add the account with **Add Resource**.' },
            { problem: 'A very new post is missing', why: 'It has not been collected or read yet.', fix: 'Wait a few minutes. Alerts appear only after the system has read the post.' },
            { problem: 'A harmless post is marked high', why: 'It is spreading fast, or its words sound harsh.', fix: 'Read it, then choose **Action** and **False Positive**.' },
            { problem: '“Positive” shows posts that are against us', why: 'That button means low risk, not good news.', fix: 'Look at the stance badge on each alert to see which side it takes.' },
            { problem: 'Too many alerts to read', why: 'Too many accounts are being watched.', fix: 'Work through **Negative** and **Viral** first. Ask your administrator to remove accounts that add nothing.' },
            { problem: 'A category filter shows nothing', why: 'No watched account has that category.', fix: 'Set it back to **All Categories**.' },
          ],
        },
      ],
    },
  ],
};

export default alerts;
