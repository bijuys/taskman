import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Quote as QuoteIcon, Sparkles, X } from 'lucide-react';
import type { Quote } from '../types';

interface QuoteBannerProps {
  quote: Quote;
  aiConfigured: boolean;
  onDismiss: () => void;
  onExplainQuote: (quoteId: string) => Promise<void>;
}

export function QuoteBanner({
  quote,
  aiConfigured,
  onDismiss,
  onExplainQuote,
}: QuoteBannerProps) {
  const [meaningOpen, setMeaningOpen] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const headingId = useId();

  useEffect(() => {
    setMeaningOpen(false);
    setExplainError(null);
  }, [quote.id]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    if (meaningOpen) {
      panel.hidden = false;
      requestAnimationFrame(() => {
        panel.classList.add('is-expanded');
      });
      return;
    }

    panel.classList.remove('is-expanded');
    const transitions = panel
      .getAnimations()
      .filter((anim) => anim instanceof CSSTransition);
    if (transitions.length === 0) {
      panel.hidden = true;
      return;
    }

    let cancelled = false;
    void Promise.allSettled(transitions.map((t) => t.finished)).then(() => {
      if (!cancelled && !panel.classList.contains('is-expanded')) {
        panel.hidden = true;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [meaningOpen]);

  const hasMeaning = quote.meaning.trim().length > 0;

  const handleToggleMeaning = async () => {
    if (meaningOpen) {
      setMeaningOpen(false);
      return;
    }

    setExplainError(null);
    if (hasMeaning) {
      setMeaningOpen(true);
      return;
    }

    setMeaningOpen(true);
    setExplaining(true);
    try {
      await onExplainQuote(quote.id);
    } catch (err) {
      setExplainError(
        err instanceof Error
          ? err.message
          : 'Could not load AI explanation right now.',
      );
    } finally {
      setExplaining(false);
    }
  };

  return (
    <section className="quote-banner" aria-labelledby={headingId}>
      <div className="quote-banner-top">
        <div className="quote-banner-kicker">
          <QuoteIcon size={16} aria-hidden="true" />
          <h2 id={headingId} className="quote-banner-label">
            Daily Motivation
          </h2>
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-icon quote-close-btn"
          aria-label="Close motivational quote"
          title="Dismiss quote for this session"
          onClick={onDismiss}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <blockquote className="quote-blockquote">
        <p className="quote-text">&ldquo;{quote.text}&rdquo;</p>
        {quote.author ? (
          <footer className="quote-author">— {quote.author}</footer>
        ) : null}
      </blockquote>

      <div className="quote-banner-actions">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-expanded={meaningOpen}
          aria-controls={panelId}
          disabled={explaining}
          onClick={() => void handleToggleMeaning()}
        >
          <Sparkles size={14} aria-hidden="true" />
          <span>
            {explaining
              ? 'Generating AI Meaning…'
              : meaningOpen
                ? 'Hide Meaning'
                : hasMeaning
                  ? 'Meaning & Insight'
                  : aiConfigured
                    ? 'Explain with AI'
                    : 'View Meaning'}
          </span>
          <ChevronDown
            size={14}
            aria-hidden="true"
            style={{
              transform: meaningOpen ? 'rotate(180deg)' : 'rotate(0deg)',
              transition: 'transform 0.18s ease',
            }}
          />
        </button>
      </div>

      <div
        ref={panelRef}
        id={panelId}
        hidden
        className="quote-meaning-collapse"
      >
        <div className="quote-meaning-body">
          {explaining ? (
            <p className="field-hint" style={{ margin: 0 }}>
              Asking AI to reflect on this quote…
            </p>
          ) : explainError ? (
            <p className="field-hint" style={{ margin: 0, color: 'var(--warning-text)' }}>
              {explainError}
            </p>
          ) : hasMeaning ? (
            <>
              <div className="quote-meaning-meta">
                <span className="badge badge-neutral">
                  <Sparkles size={11} aria-hidden="true" />
                  <span>
                    {quote.meaningSource === 'ai' ? 'AI Explanation' : 'Quote Insight'}
                  </span>
                </span>
              </div>
              <p className="quote-meaning-text">{quote.meaning}</p>
            </>
          ) : (
            <p className="field-hint" style={{ margin: 0 }}>
              No meaning has been added for this quote yet. Ask a Super Admin to enter a description or configure an AI API key in the Admin Area.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
