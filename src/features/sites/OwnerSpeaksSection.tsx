import React, { useState } from 'react';
import { UserRound, ZoomIn, Quote } from 'lucide-react';
import { Reveal } from './SiteMediaShowcase';

export const OWNER_NAME = 'Prof. Anil Karangle';
export const OWNER_DESIGNATION = 'Founder & Director';
export const OWNER_TAGLINE_HIGHLIGHT = 'Zunj Zep';
export const OWNER_TAGLINE_REST = ' – Struggle and Soar';
export const OWNER_PHOTO_SRC =
  '/assets/aistudio/WhatsApp_Image_2026-12-22_at_6.42.27_PM_8380bdf2.jpeg';

interface OwnerSpeaksSectionProps {
  onZoom?: (src: string, title: string, subtitle?: string) => void;
}

export function OwnerSpeaksSection({ onZoom }: OwnerSpeaksSectionProps) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <section
      id="owner-speaks"
      aria-labelledby="owner-speaks-heading"
      className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 w-full"
    >
      <Reveal>
        <div className="clay-surface relative overflow-hidden p-5 sm:p-8 lg:p-11">
          {/* Subtle decorative ambient backdrop behind the section */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 -left-24 h-72 w-72 rounded-full opacity-55"
            style={{
              background:
                'radial-gradient(circle, rgba(22, 58, 143, 0.14) 0%, rgba(109, 93, 246, 0.06) 48%, transparent 72%)',
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 -right-16 h-72 w-72 rounded-full opacity-60"
            style={{
              background:
                'radial-gradient(circle, rgba(224, 138, 30, 0.16) 0%, rgba(217, 119, 6, 0.05) 52%, transparent 74%)',
            }}
          />

          <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-11 items-start">
            {/* Left / Top: Premium Portrait-Style Claymorphism Photo Frame */}
            <div className="lg:col-span-4 flex flex-col items-center lg:sticky lg:top-20 min-w-0">
              <div className="relative w-full max-w-[340px] lg:max-w-full">
                {/* Subtle offset decorative backing plate */}
                <div
                  aria-hidden="true"
                  className="absolute -inset-2 sm:-inset-2.5 rounded-[26px] -rotate-2 opacity-90"
                  style={{
                    background:
                      'linear-gradient(145deg, rgba(22, 58, 143, 0.14) 0%, rgba(37, 99, 235, 0.1) 52%, rgba(224, 138, 30, 0.2) 100%)',
                    boxShadow: 'inset 0 1px 2px rgba(255, 255, 255, 0.78)',
                  }}
                />

                <div className="clay-media-frame relative">
                  {!imgFailed ? (
                    <button
                      type="button"
                      onClick={() =>
                        onZoom?.(
                          OWNER_PHOTO_SRC,
                          OWNER_NAME,
                          `${OWNER_DESIGNATION} · ${OWNER_TAGLINE_HIGHLIGHT}${OWNER_TAGLINE_REST}`
                        )
                      }
                      aria-label={`View full photograph of ${OWNER_NAME}`}
                      className="group relative block w-full overflow-hidden rounded-[16px] bg-[#E8EEF9] focus-visible:outline-2 focus-visible:outline-[#163A8F] focus-visible:outline-offset-2"
                    >
                      {/*
                       * Source image is 960x1280 (3:4). Using aspect-[7/8] with object-position 45% 94%
                       * trims excess canopy drapery at the top while keeping Prof. Anil Karangle's
                       * entire head, face, glasses, white shirt, microphone, and podium clearly visible.
                       * No filters or visual alterations are applied to the original photograph.
                       */}
                      <img
                        src={OWNER_PHOTO_SRC}
                        alt={`${OWNER_NAME} speaking at a podium`}
                        loading="lazy"
                        onError={() => setImgFailed(true)}
                        className="block w-full aspect-[7/8] object-cover object-[45%_94%]"
                      />
                      {onZoom && (
                        <span
                          aria-hidden="true"
                          className="absolute bottom-3 right-3 h-9 w-9 rounded-full bg-[#102A6B]/75 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity backdrop-blur-sm shadow-md"
                        >
                          <ZoomIn className="h-4 w-4" />
                        </span>
                      )}
                    </button>
                  ) : (
                    <div className="w-full aspect-[7/8] rounded-[16px] clay-inset flex flex-col items-center justify-center gap-2 text-[#465572]">
                      <UserRound className="h-14 w-14 opacity-70" />
                      <span className="text-xs font-medium">{OWNER_NAME}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Compact Portrait Identity Caption */}
              <div className="mt-5 text-center">
                <div className="text-base sm:text-lg font-extrabold text-[#102A6B]">
                  {OWNER_NAME}
                </div>
                <div className="text-xs sm:text-sm font-semibold text-[#465572]">
                  {OWNER_DESIGNATION}
                </div>
              </div>
            </div>

            {/* Right / Bottom: Owner Speaks Heading, Name, Tagline & Full Verbatim Founder Message */}
            <div className="lg:col-span-8 min-w-0 flex flex-col">
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="h-[3px] w-8 rounded-full shrink-0"
                  style={{
                    background: 'linear-gradient(90deg, #163A8F 0%, #E08A1E 100%)',
                  }}
                />
                <span className="text-xs sm:text-sm font-bold tracking-[0.14em] uppercase text-[#163A8F]">
                  Owner Speaks
                </span>
              </div>

              <h2
                id="owner-speaks-heading"
                className="mt-2.5 font-extrabold text-[#102A6B] leading-[1.16] tracking-tight break-words"
                style={{ fontSize: 'clamp(1.6rem, 3vw, 2.35rem)' }}
              >
                A Message from the Founder
              </h2>

              <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm sm:text-base">
                <span className="font-bold text-[#101B3D]">{OWNER_NAME}</span>
                <span aria-hidden="true" className="text-slate-400">
                  ·
                </span>
                <span className="font-medium text-[#465572]">{OWNER_DESIGNATION}</span>
              </div>

              {/* Prominent Tagline: "Zunj Zep – Struggle and Soar" */}
              <div className="mt-4 inline-flex flex-wrap items-baseline self-start max-w-full rounded-2xl px-4 py-2.5 bg-gradient-to-r from-[#FFF7ED] via-[#FFFBEB] to-[#F8FAFF] border border-[#F59E0B]/35 shadow-sm">
                <span className="text-lg sm:text-xl font-extrabold text-[#B45309] tracking-tight">
                  “{OWNER_TAGLINE_HIGHLIGHT}”
                </span>
                <span className="text-sm sm:text-base font-semibold text-[#102A6B]">
                  {OWNER_TAGLINE_REST}
                </span>
              </div>

              <div
                aria-hidden="true"
                className="mt-5 mb-6 h-px w-full"
                style={{
                  background:
                    'linear-gradient(90deg, rgba(16, 42, 107, 0.16) 0%, rgba(16, 42, 107, 0.04) 100%)',
                }}
              />

              {/* Complete Verbatim Founder Message — Zero Clipping, Comfortable Reading Rhythm */}
              <article className="space-y-4 text-[15px] sm:text-base leading-[1.75] text-[#24324E] max-w-[70ch]">
                <p className="font-semibold text-[#102A6B]">
                  Dear Students, Parents, and Well-Wishers,
                </p>

                <p>
                  Education is not merely about acquiring knowledge from textbooks; it is about
                  discovering your potential, building confidence, developing strong values, and
                  gaining the courage to face life&apos;s challenges.
                </p>

                <p>
                  I firmly believe that every student has unique abilities and unlimited potential.
                  With the right guidance, consistent hard work, discipline, and a positive
                  mindset, every student can achieve their dreams.
                </p>

                <p>
                  Our vision is to provide quality education, strengthen conceptual understanding,
                  encourage regular practice, and offer personal guidance to every student. We aim
                  not only to prepare students for examinations but also to empower them with the
                  knowledge, skills, and confidence needed to succeed in life.
                </p>

                <p>
                  I encourage every student to dream big, embrace challenges, learn from failures,
                  and never give up. Remember, success does not come overnight. It is built through
                  determination, dedication, patience, and continuous effort.
                </p>

                <blockquote className="clay-inset relative my-6 p-5 sm:p-6 border-l-4 border-[#E08A1E]">
                  <Quote
                    aria-hidden="true"
                    className="h-5 w-5 text-[#E08A1E] mb-2 opacity-90"
                  />
                  <p className="font-bold text-[#102A6B] text-[15px] sm:text-[17px] leading-[1.65]">
                    &ldquo;Face every challenge with courage, work hard with determination, and take
                    a leap towards success. Never stop striving, never stop growing!&rdquo;
                  </p>
                </blockquote>

                <p>
                  Together, let us build a future filled with knowledge, confidence, and
                  achievement.
                </p>

                <p>Thank you for your trust and support.</p>

                <div className="pt-4 mt-2 border-t border-slate-200/80">
                  <p className="text-sm text-[#465572]">Warm regards,</p>
                  <p className="mt-1 text-base sm:text-lg font-extrabold text-[#102A6B]">
                    {OWNER_NAME}
                  </p>
                  <p className="text-xs sm:text-sm font-semibold text-[#465572]">
                    {OWNER_DESIGNATION}
                  </p>
                </div>
              </article>
            </div>
          </div>
        </div>
      </Reveal>
    </section>
  );
}
