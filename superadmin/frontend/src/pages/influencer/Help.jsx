import React, { useState } from 'react';
import { HelpCircle, Mail, Phone, MessageSquare, ChevronDown, ChevronUp, AlertCircle, CheckCircle } from 'lucide-react';

const ORANGE = '#F97316';
const ORANGE_HOVER = '#EA580C';

const Help = () => {
  const [faqs, setFaqs] = useState([
    {
      q: 'How do I complete my profile?',
      a: 'Go to your My Profile page, click on the "Edit Profile" button, and fill in your personal details (Full Name, Phone, Niche, Location, Bio) along with at least one social media channel. Once saved, your account moves to the "Pending admin approval" status.',
      open: false,
    },
    {
      q: 'How are campaign auctions assigned?',
      a: 'Brands list campaign briefs in the Auctions page. If your account is approved, you can place a bid outlining your price and metrics. If the brand reviews and approves your bid, you will receive an active Assignment to fulfill.',
      open: false,
    },
    {
      q: 'How do I update my social accounts?',
      a: 'You can update your platforms, profiles, follower counts, and screenshot proof links directly from the "Social Handles" section on the My Profile edit form. Adding or changing social handles will automatically resubmit your profile for administrative audit.',
      open: false,
    },
    {
      q: 'What is the verification status on my profile?',
      a: 'Your verification status tracks your portal permissions. "Incomplete" profiles require social handles to submit. "Pending" accounts are in audit. "Approved" accounts are fully active to bid and create posts. "Rejected" status implies changes are requested; check the rejection reason for details.',
      open: false,
    },
  ]);

  const [issueForm, setIssueForm] = useState({ subject: '', description: '' });
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState({ text: '', isError: false });

  const toggleFaq = (idx) => {
    setFaqs(prev => prev.map((f, i) => (i === idx ? { ...f, open: !f.open } : f)));
  };

  const handleIssueSubmit = (e) => {
    e.preventDefault();
    if (!issueForm.subject.trim() || !issueForm.description.trim()) {
      setSubmitMsg({ text: 'Please fill in both fields.', isError: true });
      return;
    }

    setSubmitting(true);
    setSubmitMsg({ text: '', isError: false });

    // Mock request sending
    setTimeout(() => {
      setSubmitMsg({ text: 'Thank you! Your issue has been submitted. Our support team will contact you shortly.', isError: false });
      setIssueForm({ subject: '', description: '' });
      setSubmitting(false);
    }, 1200);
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
              {faqs.map((faq, i) => (
                <div key={i} className="border border-gray-100 rounded-xl overflow-hidden bg-gray-50/20 text-left">
                  <button 
                    onClick={() => toggleFaq(i)}
                    className="w-full flex items-center justify-between p-4 focus:outline-none hover:bg-gray-50 transition-colors"
                  >
                    <span className="text-xs font-bold text-gray-800">{faq.q}</span>
                    {faq.open ? <ChevronUp className="h-4 w-4 text-gray-400" /> : <ChevronDown className="h-4 w-4 text-gray-400" />}
                  </button>
                  {faq.open && (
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
              {submitting ? 'Submitting Issue…' : 'Submit Issue'}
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
              Need direct assistance? Get in touch with our helpdesk.
            </p>
            
            <div className="space-y-3.5 pt-2">
              <div className="flex items-center gap-3 border-b border-gray-100 pb-3 text-left">
                <div className="h-9 w-9 rounded-xl bg-orange-50 text-[#F97316] flex items-center justify-center flex-shrink-0">
                  <Mail className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-bold text-gray-450 uppercase tracking-wide">Support Email</p>
                  <a href="mailto:support@blurasaga.com" className="text-xs font-bold text-gray-700 hover:text-[#F97316] transition block truncate">
                    support@blurasaga.com
                  </a>
                </div>
              </div>

              <div className="flex items-center gap-3 text-left">
                <div className="h-9 w-9 rounded-xl bg-orange-50 text-[#F97316] flex items-center justify-center flex-shrink-0">
                  <Phone className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-[10px] font-bold text-gray-450 uppercase tracking-wide">Phone Number</p>
                  <p className="text-xs font-bold text-gray-700">
                    +91 98765 43210
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Help;
