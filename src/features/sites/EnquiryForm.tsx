import React, { useEffect, useId, useState } from 'react';
import { CheckCircle2, Loader2, Send, AlertCircle } from 'lucide-react';
import type { InstituteSlug, InstituteThemeConfig } from './siteConfig';

interface PublicCourseOption {
  id: string;
  code: string;
  name: string;
}

interface EnquiryFormProps {
  slug: InstituteSlug;
  config: InstituteThemeConfig;
  instituteName?: string;
  courses: PublicCourseOption[];
  sourcePage: 'admissions' | 'contact' | 'home';
  defaultCourse?: string;
}

export function EnquiryForm({
  slug,
  config,
  instituteName,
  courses,
  sourcePage,
  defaultCourse = '',
}: EnquiryFormProps) {
  const uid = useId();
  const displayName = instituteName || config.displayName;
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [studentClass, setStudentClass] = useState('Class 11 Science');
  const [courseInterest, setCourseInterest] = useState(defaultCourse || courses[0]?.name || '');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refId, setRefId] = useState<string | null>(null);

  useEffect(() => {
    if (defaultCourse) {
      setCourseInterest(defaultCourse);
    } else if (!courseInterest && courses[0]?.name) {
      setCourseInterest(courses[0].name);
    }
  }, [defaultCourse, courses, courseInterest]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (fullName.trim().length < 2) {
      setError('Please enter the student full name.');
      return;
    }
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Please enter a valid email address or leave it blank.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/public/enquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          institute_slug: slug,
          full_name: fullName.trim(),
          phone: phone.trim(),
          email: email.trim() || undefined,
          student_class: studentClass,
          course_interest: courseInterest || courses[0]?.name || 'General Science',
          message: message.trim() || undefined,
          source_page: sourcePage,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Could not submit your enquiry. Please try again.');
      }
      setRefId(data.reference_id || 'RECEIVED');
      setFullName('');
      setPhone('');
      setEmail('');
      setMessage('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send enquiry right now.');
    } finally {
      setSubmitting(false);
    }
  };

  if (refId) {
    return (
      <div className="clay-surface-tint p-6 sm:p-8 text-center" role="status" aria-live="polite">
        <div
          className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl text-white"
          style={{
            background: 'linear-gradient(145deg, #10B981, #047857)',
            boxShadow: '6px 8px 16px rgba(5, 150, 105, 0.28), inset 0 2px 3px rgba(255, 255, 255, 0.35)',
          }}
        >
          <CheckCircle2 className="h-7 w-7" />
        </div>
        <h3 className="mt-4 text-xl font-bold text-[#101B3D]">Enquiry Submitted Successfully</h3>
        <p className="mt-2 text-sm text-[#465572] max-w-md mx-auto leading-relaxed">
          Your admission enquiry has been recorded with <strong className="text-[#101B3D]">{displayName}</strong>. Our academic counselor will contact you shortly.
        </p>
        <div className="mt-4 inline-block clay-inset px-4 py-2 text-xs font-mono font-semibold text-[#101B3D]">
          Reference ID: {refId}
        </div>
        <div className="mt-6">
          <button
            type="button"
            onClick={() => setRefId(null)}
            className="clay-btn clay-btn-primary w-full sm:w-auto"
          >
            Submit Another Enquiry
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 sm:space-y-5" noValidate>
      <div className="text-xs text-[#465572]">
        Enquiring for <strong className="text-[#101B3D]">{displayName}</strong>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 text-xs sm:text-sm text-rose-800 shadow-inner"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="min-w-0">
          <label htmlFor={`${uid}-name`} className="block text-xs font-semibold text-[#101B3D] mb-1.5">
            Student Full Name *
          </label>
          <input
            id={`${uid}-name`}
            type="text"
            required
            autoComplete="name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Enter student name"
            className="clay-input"
          />
        </div>
        <div className="min-w-0">
          <label htmlFor={`${uid}-phone`} className="block text-xs font-semibold text-[#101B3D] mb-1.5">
            Mobile Number *
          </label>
          <input
            id={`${uid}-phone`}
            type="tel"
            required
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="10-digit mobile number"
            className="clay-input"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="min-w-0">
          <label htmlFor={`${uid}-email`} className="block text-xs font-semibold text-[#101B3D] mb-1.5">
            Email Address (Optional)
          </label>
          <input
            id={`${uid}-email`}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="student@example.com"
            className="clay-input"
          />
        </div>
        <div className="min-w-0">
          <label htmlFor={`${uid}-class`} className="block text-xs font-semibold text-[#101B3D] mb-1.5">
            Current Class
          </label>
          <select
            id={`${uid}-class`}
            value={studentClass}
            onChange={(e) => setStudentClass(e.target.value)}
            className="clay-input"
          >
            <option>Class 10 Appearing / Passed</option>
            <option>Class 11 Science</option>
            <option>Class 12 Science</option>
            <option>Repeater / Dropper Batch</option>
          </select>
        </div>
      </div>

      <div className="min-w-0">
        <label htmlFor={`${uid}-course`} className="block text-xs font-semibold text-[#101B3D] mb-1.5">
          Course Interested In
        </label>
        <select
          id={`${uid}-course`}
          value={courseInterest}
          onChange={(e) => setCourseInterest(e.target.value)}
          className="clay-input"
        >
          {courses.length === 0 ? (
            <option value="MHT-CET (PCMB) + HSC">MHT-CET (PCMB) + HSC</option>
          ) : (
            courses.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}
              </option>
            ))
          )}
          <option value="General Admission Counselling">General Admission Counselling</option>
        </select>
      </div>

      <div className="min-w-0">
        <label htmlFor={`${uid}-message`} className="block text-xs font-semibold text-[#101B3D] mb-1.5">
          Questions or Preferred Batch Timing
        </label>
        <textarea
          id={`${uid}-message`}
          rows={3}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Tell us your preferred morning/evening batch or any admission question..."
          className="clay-input resize-y min-h-[96px]"
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="clay-btn clay-btn-gold w-full sm:w-auto px-7 disabled:opacity-60"
      >
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        <span>{submitting ? 'Submitting Enquiry...' : 'Submit Admission Enquiry'}</span>
      </button>
    </form>
  );
}
