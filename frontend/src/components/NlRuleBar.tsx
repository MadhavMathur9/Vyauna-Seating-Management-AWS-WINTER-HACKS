import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  Loader2,
  Send,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { useVenueStore } from '../state/useVenueStore';
import { GlassPanel, PillButton, StatusBadge } from './ui/primitives';

const EXAMPLE_PROMPTS = [
  'Keep Sharma Uncle away from Verma Uncle',
  'Seat Dadi with Aarav',
  'Keep Rajesh Sharma away from Vikram Verma',
  'Freeze Table T-01',
];

export function NlRuleBar() {
  const [prompt, setPrompt] = useState('');
  const nlResponse = useVenueStore((s) => s.nlResponse);
  const nlLoading = useVenueStore((s) => s.nlLoading);
  const apiMode = useVenueStore((s) => s.apiMode);
  const stagedNlRules = useVenueStore((s) => s.stagedNlRules);
  const submitNlRule = useVenueStore((s) => s.submitNlRule);
  const resolveNlDisambiguation = useVenueStore((s) => s.resolveNlDisambiguation);
  const removeStagedNlRule = useVenueStore((s) => s.removeStagedNlRule);
  const confirmStagedNlRules = useVenueStore((s) => s.confirmStagedNlRules);
  const clearNlResponse = useVenueStore((s) => s.clearNlResponse);

  const hasPromptText = prompt.trim().length > 0;
  const parseDisabled = nlLoading || !hasPromptText;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (parseDisabled) return;
    void submitNlRule(prompt);
  };

  const handleExampleClick = (example: string) => {
    setPrompt(example);
    void submitNlRule(example);
  };

  const hasDisambiguation =
    nlResponse?.status === 'disambiguation_needed' && Boolean(nlResponse.candidates);
  const hasError =
    nlResponse?.status === 'unrecognized' || nlResponse?.status === 'error';
  const hasStaged = stagedNlRules.length > 0;
  const hasOverlay = hasDisambiguation || hasError || hasStaged;

  return (
    <div className="pointer-events-auto relative min-w-0 w-full max-w-full">
      {/* Upward Floating Overlay for Disambiguation, Staged Preview Chips, and Errors */}
      {hasOverlay && (
        <div className="absolute bottom-full left-0 right-0 z-30 mb-2">
          <GlassPanel className="flex flex-col gap-3 p-3">
            {/* Homonym Disambiguation Picker Card */}
            {hasDisambiguation && nlResponse?.candidates && (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-sky-900">
                    <UserCheck className="size-4 shrink-0 text-sky-700" />
                    <span>Disambiguation Needed</span>
                    {nlResponse.fallbackUsed && (
                      <StatusBadge tone="neutral">
                        {apiMode === 'aws' ? 'Fallback' : 'Local Parser'}
                      </StatusBadge>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={clearNlResponse}
                    aria-label="Dismiss disambiguation"
                    className="rounded-lg p-1 text-[#334155] transition-[background-color,color] duration-150 hover:bg-white/75 hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                  >
                    <X className="size-4" />
                  </button>
                </div>
                <p className="text-[13px] text-[#334155]">{nlResponse.message}</p>

                <div className="flex flex-col gap-2.5">
                  {nlResponse.candidates.map((group) => (
                    <div key={group.term} className="flex flex-col gap-1.5">
                      <div className="text-[13px] font-medium text-[#1E293B]">
                        Matches for &ldquo;{group.term}&rdquo;
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {group.matches.map((cand) => (
                          <button
                            key={cand.guestId}
                            type="button"
                            onClick={() => void resolveNlDisambiguation(group.term, cand.guestId)}
                            className={cn(
                              'rounded-xl border border-white/80 bg-white/68 px-3 py-1.5 text-left text-[13px]',
                              'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
                              'hover:border-amber-500/60 hover:bg-white/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                            )}
                          >
                            <span className="font-semibold text-[#0F172A]">{cand.name}</span>
                            <span className="ml-1.5 text-[#334155]">
                              ({cand.side} &middot; {cand.familyId.replace(/^fam-/, '')})
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Unrecognized / Error Banner */}
            {hasError && nlResponse && (
              <div className="flex items-start justify-between gap-2 text-[13px] text-rose-900">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 size-4 shrink-0 text-rose-600" />
                  <span>{nlResponse.message}</span>
                </div>
                <button
                  type="button"
                  onClick={clearNlResponse}
                  aria-label="Dismiss error"
                  className="rounded-lg p-1 text-rose-700 transition-[background-color,color] duration-150 hover:bg-rose-100 hover:text-rose-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                >
                  <X className="size-4" />
                </button>
              </div>
            )}

            {/* Editable Staged Rules Preview Chips + Confirm Actions */}
            {hasStaged && (
              <div
                className={cn(
                  'flex flex-col gap-2.5',
                  (hasDisambiguation || hasError) && 'border-t border-slate-300/60 pt-2.5',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-emerald-800">
                    <Check className="size-4 shrink-0 text-emerald-700" />
                    <span>
                      Staged {stagedNlRules.length === 1 ? 'Rule' : `Rules (${stagedNlRules.length})`}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {stagedNlRules.map((rule) => (
                    <span
                      key={rule.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-amber-600/40 bg-white/78 py-1 pl-3 pr-1.5 text-[13px] text-[#0F172A]"
                    >
                      <span className="font-medium">{rule.label}</span>
                      <button
                        type="button"
                        onClick={() => removeStagedNlRule(rule.id)}
                        aria-label="Remove rule"
                        title={`Remove ${rule.label}`}
                        className="inline-flex size-4 items-center justify-center rounded-full text-[#334155] transition-[background-color,color] duration-150 hover:bg-rose-100 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <PillButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      confirmStagedNlRules(false);
                      setPrompt('');
                    }}
                    className="border-emerald-600/50 bg-emerald-500/15 text-emerald-900 hover:border-emerald-600/75 hover:bg-emerald-500/25"
                  >
                    <Check className="size-3.5" />
                    Confirm
                  </PillButton>
                  <PillButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      confirmStagedNlRules(true);
                      setPrompt('');
                    }}
                    className="border-amber-600/55 bg-amber-500/20 font-semibold text-[#92400E] hover:border-amber-600/80 hover:bg-amber-500/28"
                  >
                    Confirm &amp; Re-Solve
                  </PillButton>
                </div>
              </div>
            )}
          </GlassPanel>
        </div>
      )}

      {/* Compact Inline Input Row */}
      <form
        onSubmit={handleSubmit}
        className="frozen-glass-subtle flex min-w-0 w-full max-w-full items-center gap-2 rounded-xl px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-amber-500"
      >
        <StatusBadge tone="gold" className="shrink-0">
          <Sparkles className="size-3" />
          <span className="hidden sm:inline">Strands Agent</span>
          <span className="sm:hidden">NL</span>
        </StatusBadge>

        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder='e.g. "Keep Sharma Uncle away from Verma Uncle" or "Freeze Table T-01"'
          aria-label="Strands Agent natural language rule prompt"
          className="min-w-0 flex-1 bg-transparent px-1 py-0.5 text-[13px] text-[#0F172A] placeholder:text-[#475569] focus:outline-none"
        />

        <PillButton
          type="submit"
          variant="secondary"
          size="sm"
          disabled={parseDisabled}
          className={cn(
            'shrink-0',
            hasPromptText && !nlLoading
              ? 'border-amber-600/55 bg-amber-500/20 font-semibold text-[#92400E] hover:border-amber-600/80 hover:bg-amber-500/28'
              : 'border-slate-300/75 bg-white/45 text-[#475569] opacity-55 cursor-not-allowed disabled:pointer-events-auto disabled:opacity-55 disabled:cursor-not-allowed',
          )}
        >
          {nlLoading ? (
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          ) : (
            <Send className="size-3.5" />
          )}
          <span>Parse</span>
        </PillButton>
      </form>

      {/* Subtle Quick Example Chips */}
      <div className="mt-1.5 flex min-w-0 w-full flex-wrap items-center gap-1.5">
        <span className="shrink-0 text-[13px] font-medium text-[#334155]">Try:</span>
        {EXAMPLE_PROMPTS.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => handleExampleClick(ex)}
            className={cn(
              'max-w-full rounded-full border border-white/78 bg-white/36 backdrop-blur-md px-2.5 py-0.5 text-left text-[13px] text-[#0B1A33]',
              'transition-[border-color,color,background-color] duration-150 ease-out motion-reduce:transition-none',
              'hover:border-amber-500/60 hover:bg-white/62 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
            )}
          >
            {ex}
          </button>
        ))}
      </div>
    </div>
  );
}
