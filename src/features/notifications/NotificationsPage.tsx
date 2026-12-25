import React, { useState } from 'react';
import { Bell, Send, MessageSquare } from 'lucide-react';
import type { AppRole, NotificationItem } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { buildWhatsAppLink, formatDate } from '../../utils/format';

interface NotificationsPageProps {
  role: AppRole;
  notifications: NotificationItem[];
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}

const TEMPLATES = {
  en: {
    absence: 'Dear Parent, your ward was marked absent today. Please contact the coaching office for attendance updates.',
    fee: 'Reminder: Your next coaching fee installment is due shortly. Thank you for your cooperation.',
    exam: 'A new online examination has been published. Please log in to your student portal to attempt it before the deadline.',
  },
  mr: {
    absence: 'प्रिय पालक, आपले पाल्य आज वर्गात अनुपस्थित होते. कृपया अधिक माहितीसाठी कार्यालयाशी संपर्क साधा.',
    fee: 'स्मरणपत्र: आपला पुढील क्लास फी हप्ता लवकरच देय आहे. सहकार्याबद्दल धन्यवाद.',
    exam: 'नवीन ऑनलाइन परीक्षा जाहीर झाली आहे. कृपया मुदतीपूर्वी आपल्या विद्यार्थी पोर्टलवर लॉग इन करून परीक्षा द्या.',
  },
};

export function NotificationsPage({ role, notifications, onRefresh, onNotify }: NotificationsPageProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [lang, setLang] = useState<'en' | 'mr'>('en');
  const [waPhone, setWaPhone] = useState('');

  const handleBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/notifications', {
      method: 'POST',
      body: JSON.stringify({ title, body, recipient_role: 'all' }),
    });
    setTitle(''); setBody('');
    onNotify('Announcement sent via in-app notification feed.');
    onRefresh();
  };

  const markRead = async (id: string) => {
    await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
    onRefresh();
  };

  const isOwnerOrAdmin = role === 'superadmin' || role === 'owner';
  const visibleNotifications = isOwnerOrAdmin
    ? notifications
    : notifications.filter((n) => {
        const text = `${n.title || ''} ${n.body || ''}`.toLowerCase();
        return !/\b(fee|fees|receipt|installment|payment|refund|payroll|salary)\b/.test(text);
      });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Notifications & Communication</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Free-first in-app feed, bilingual English / Marathi templates, and official WhatsApp click-to-chat (manual send).
        </p>
      </div>

      {isOwnerOrAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form onSubmit={handleBroadcast} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <h2 className="font-display text-base font-semibold">Post In-App Announcement</h2>
            <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Announcement title" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <textarea required rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Message content..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <button type="submit" className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500">
              <Send className="h-3.5 w-3.5" /> Broadcast Notice
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold">Bilingual Templates & WhatsApp</h2>
              <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button type="button" onClick={() => setLang('en')} className={`px-2.5 py-1 text-xs font-semibold rounded-md ${lang === 'en' ? 'bg-white dark:bg-slate-900 shadow-xs' : ''}`}>English</button>
                <button type="button" onClick={() => setLang('mr')} className={`px-2.5 py-1 text-xs font-semibold rounded-md ${lang === 'mr' ? 'bg-white dark:bg-slate-900 shadow-xs' : ''}`}>मराठी</button>
              </div>
            </div>
            <input value={waPhone} onChange={(e) => setWaPhone(e.target.value)} placeholder="Recipient phone (10 digits)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono" />
            <div className="space-y-2 text-xs">
              {Object.entries(TEMPLATES[lang]).map(([k, txt]) => (
                <div key={k} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 flex flex-col gap-2">
                  <p className="text-slate-700 dark:text-slate-200">{txt}</p>
                  <div className="flex justify-between items-center">
                    <button type="button" onClick={() => { setTitle(k.toUpperCase()); setBody(txt); }} className="font-semibold text-blue-600 hover:underline">Use in notice</button>
                    {waPhone.length >= 10 && (
                      <a href={buildWhatsAppLink(waPhone, txt)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline">
                        <MessageSquare className="h-3.5 w-3.5" /> Open WhatsApp
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
        {visibleNotifications.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">No notifications yet.</div>
        ) : (
          visibleNotifications.map((n) => (
            <div key={n.id} className="p-4 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <Bell className={`h-4 w-4 mt-1 shrink-0 ${n.is_read ? 'text-slate-400' : 'text-blue-600'}`} />
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">{n.title}</div>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">{n.body}</p>
                  <div className="mt-1 text-[11px] text-slate-400">{formatDate(n.created_at)}</div>
                </div>
              </div>
              {!n.is_read && (
                <button type="button" onClick={() => markRead(n.id)} className="text-xs font-semibold text-blue-600 hover:underline shrink-0">
                  Mark read
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
