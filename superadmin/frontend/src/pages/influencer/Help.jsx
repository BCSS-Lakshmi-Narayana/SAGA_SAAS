import React, { useState } from 'react';
import { HelpCircle, Mail, Phone, MessageSquare, ChevronDown, ChevronUp, AlertCircle, CheckCircle } from 'lucide-react';
import inf from './api';

const ORANGE = '#F97316';
const ORANGE_HOVER = '#EA580C';

// Deployment-specific contact channels. Anything not configured is simply not
// rendered — a helpdesk address nobody reads is worse than no address at all.
const SUPPORT_EMAIL = (import.meta.env.VITE_SUPPORT_EMAIL || '').trim();
const SUPPORT_PHONE = (import.meta.env.VITE_SUPPORT_PHONE || '').trim();

// Static copy, not state — only the expanded index below changes at runtime.
const FAQS = [
  {
    q: 'How do I complete my profile?',
    a: 'Go to My Profile, click "Edit Profile", and fill in your personal details (Full Name, Phone, Niche, Location, Bio) along with at least one social media handle. Saving a profile that has at least one handle moves your account to "Pending" — waiting for the platform team to review it.',
  },
  {
    q: 'Where do campaigns come from, and how is one assigned to me?',
    a: 'The platform team publishes campaigns on behalf of the client organisations they work with, and they appear on your Auctions page while bidding is open. Once your account is approved you can place a bid with your price and your declared reach, or — on a fixed-price offer — accept the stated amount. The platform team reviews the bids and awards the campaign; the one they award becomes an Assignment on your Assignments page.',
  },
  {
    q: 'How do I update my social accounts?',
    a: 'Update your platforms, profile links, follower counts and screenshot proof from the "Social Handles" section of the My Profile edit form. If your profile is Incomplete or Rejected, saving a handle resubmits it for review and your status returns to Pending. If you are already approved, editing your details does not affect your approved status.',
  },
  {
    q: 'What does my verification status mean?',
    a: 'It controls what you can do in the portal. "Incomplete" means your profile has no social handle yet, so it has never been submitted. "Pending" means the platform team is reviewing it. "Approved" means you can bid on campaigns and log posts. "Rejected" means changes were requested — the rejection reason is shown on your profile; fix it and save to resubmit.',
  },
  {
    q: 'How do I get paid, and what does "Payout pending" mean?',
    a: 'Your payout is the amount that was awarded on your bid (or the fixed amount you accepted). After you publish, log every deliverable on the assignment with its live post link and metrics, then mark the assignment complete — that puts it in front of the platform team for sign-off. Until they sign off and record the payment, the assignment shows "Payout pending"; it changes to "Paid" with the date once they do. The portal records the payout status, it does not move the money itself, so use Messages if a payment looks overdue.',
  },
];

const Help = () => {
  const [openFaq, setOpenFaq] = useState(null);

  const [issueForm, setIssueForm] = useState({ subject: '', description: '' });
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState({ text: '', isError: false });

  const toggleFaq = (idx) => {
    setOpenFaq(prev => (prev === idx ? null : idx));
  };

  // There is no separate ticketing backend — the portal's real line to the platform
  // team is the support chat, so an issue is posted as a chat message and answered
  // in the same thread.
  const handleIssueSubmit = async (e) => {
    e.preventDefault();
    const subject = issueForm.subject.trim();
    const description = issueForm.description.trim();
    if (!subject || !description) {
      setSubmitMsg({ text: 'Please fill in both fields.', isError: true });
      return;
    }

    setSubmitting(true);
    setSubmitMsg({ text: '', isError: false });

    try {
      await inf.post('/chat', { text: `Support request: ${subject}\n\n${description}`, attachments: [] });
      setSubmitMsg({
        text: 'Sent to the platform team as a support message. Their reply arrives in Messages — open the chat icon at the top of the page to follow the conversation.',
        isError: false,
      });
      setIssueForm({ subject: '', description: '' });
    } catch (err) {
      // Keep what they typed — a failed send must not cost them the write-up.
      setSubmitMsg({
        text: err.response?.data?.message || err.message || 'Could not send your message. Please try again.',
        isError: true,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto text-slate-800 animate-fade-in pb-12">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* FAQs section on the left */}
        <div className="md:col-span-2 space-y-6">
          <div className="bg-white rounded-2xl border border-gray-150 p-6 md:p-8 shadow-xs space-y-5">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5 border-b border-gray-100 pb-3">
              <HelpCircle className="h-4 w-4 text-[#F97316]" /> Frequently Asked Questions
            </h3>

            <div className="space-y-3.5">
              {FAQS.map((faq, i) => (
                <div key={i} className="border border-gray-100 rounded-xl overflow-hidden bg-gray-50/20 text-left">
                  <button
                    onClick={() => toggleFaq(i)}
                    className="w-full flex items-center justify-between p-4 focus:outline-none hover:bg-gray-50 transition-colors"
                  >
                    <span className="text-xs font-bold text-gray-800">{faq.q}</span>
                    {openFaq === i ? <ChevronUp className="h-4 w-4 text-gray-400" /> : <ChevronDown className="h-4 w-4 text-gray-400" />}
                  </button>
                  {openFaq === i && (
                    <div className="p-4 pt-0 border-t border-gray-50 text-xs text-gray-500 leading-relaxed bg-white">
                      {faq.a}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Issue Submission Card */}
          <form onSubmit={handleIssueSubmit} className="bg-white rounded-2xl border border-gray-150 p-6 md:p-8 shadow-xs space-y-5">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5 border-b border-gray-100 pb-3">
              <MessageSquare className="h-4 w-4 text-[#F97316]" /> Report an Issue
            </h3>

            <p className="text-xs text-gray-400 leading-normal">
              This sends a message to the platform team in your support chat. Their reply appears in Messages.
            </p>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-500 uppercase tracking-wide">Subject</label>
                <input
                  type="text"
                  placeholder="Summarize the problem"
                  value={issueForm.subject}
                  onChange={(e) => setIssueForm({ ...issueForm, subject: e.target.value })}
                  className="w-full h-11 px-3.5 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:border-[#F97316] transition"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-500 uppercase tracking-wide">Description</label>
                <textarea
                  rows={4}
                  placeholder="Explain the details of your issue..."
                  value={issueForm.description}
                  onChange={(e) => setIssueForm({ ...issueForm, description: e.target.value })}
                  className="w-full text-sm border border-gray-200 rounded-xl p-3 bg-gray-50/50 focus:outline-none focus:border-[#F97316] transition"
                />
              </div>
            </div>

            {submitMsg.text && (
              <p className={`text-xs font-semibold flex items-center gap-1.5 ${submitMsg.isError ? 'text-red-500' : 'text-green-600'}`}>
                {submitMsg.isError ? <AlertCircle className="h-4 w-4 flex-shrink-0" /> : <CheckCircle className="h-4 w-4 flex-shrink-0" />}
                {submitMsg.text}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="h-11 px-6 rounded-xl font-bold text-xs text-white disabled:opacity-60 transition active:scale-[0.98]"
              style={{ backgroundColor: ORANGE }}
              onMouseEnter={(e) => e.currentTarget.style.backgroundColor = ORANGE_HOVER}
              onMouseLeave={(e) => e.currentTarget.style.backgroundColor = ORANGE}
            >
              {submitting ? 'Sending…' : 'Send to Support'}
            </button>
          </form>
        </div>

        {/* Contact details card on the right */}
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-gray-150 p-6 shadow-xs space-y-4">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5">
              Contact Support
            </h3>
            <p className="text-xs text-gray-400 leading-normal">
              The support chat is the fastest way to reach the platform team — open the message icon at the top of the page to see your thread and their replies.
            </p>

            {(SUPPORT_EMAIL || SUPPORT_PHONE) && (
              <div className="space-y-3.5 pt-2">
                {SUPPORT_EMAIL && (
                  <div className={`flex items-center gap-3 text-left ${SUPPORT_PHONE ? 'border-b border-gray-100 pb-3' : ''}`}>
                    <div className="h-9 w-9 rounded-xl bg-orange-50 text-[#F97316] flex items-center justify-center flex-shrink-0">
                      <Mail className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold text-gray-450 uppercase tracking-wide">Support Email</p>
                      <a href={`mailto:${SUPPORT_EMAIL}`} className="text-xs font-bold text-gray-700 hover:text-[#F97316] transition block truncate">
                        {SUPPORT_EMAIL}
                      </a>
                    </div>
                  </div>
                )}

                {SUPPORT_PHONE && (
                  <div className="flex items-center gap-3 text-left">
                    <div className="h-9 w-9 rounded-xl bg-orange-50 text-[#F97316] flex items-center justify-center flex-shrink-0">
                      <Phone className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold text-gray-450 uppercase tracking-wide">Phone Number</p>
                      <a href={`tel:${SUPPORT_PHONE.replace(/\s+/g, '')}`} className="text-xs font-bold text-gray-700 hover:text-[#F97316] transition block truncate">
                        {SUPPORT_PHONE}
                      </a>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Help;
