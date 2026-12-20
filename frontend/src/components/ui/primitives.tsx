import React from "react";
import { cn } from "../../lib/utils";

export interface GlassPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional subtle elevation/padding preset while preserving frosted glassmorphic surface. */
  padded?: boolean;
}

/**
 * Winter Daylight frosted white glassmorphic container with ice-blue depth shadow.
 */
export function GlassPanel({
  className,
  padded = false,
  children,
  ...props
}: GlassPanelProps): React.JSX.Element {
  return (
    <div
      className={cn(
        "frozen-glass rounded-2xl text-[#0B1A33]",
        padded && "p-4",
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export interface GoldSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  showStateText?: boolean;
}

/**
 * Accessible toggle switch (`role="switch"`) with warm-amber active track and ON/OFF state.
 */
export function GoldSwitch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  id,
  className,
  showStateText = true,
}: GoldSwitchProps): React.JSX.Element {
  const generatedId = React.useId();
  const controlId = id ?? generatedId;

  const handleToggle = () => {
    if (!disabled) {
      onCheckedChange(!checked);
    }
  };

  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3",
        disabled && "opacity-50",
        className
      )}
    >
      {(label || description) && (
        <div className="min-w-0 flex-1">
          {label && (
            <label
              htmlFor={controlId}
              className="block text-[13px] font-medium leading-snug text-[#0B1A33] cursor-pointer select-none"
            >
              {label}
            </label>
          )}
          {description && (
            <p className="mt-0.5 text-[13px] leading-snug text-[#334155]">
              {description}
            </p>
          )}
        </div>
      )}
      <div className="flex items-center gap-2 shrink-0">
        {showStateText && (
          <span
            aria-hidden="true"
            className={cn(
              "font-mono text-[13px] font-semibold tracking-wider uppercase select-none transition-colors duration-150 motion-reduce:transition-none",
              checked ? "text-[#92400E]" : "text-[#334155]"
            )}
          >
            {checked ? "ON" : "OFF"}
          </span>
        )}
        <button
          id={controlId}
          type="button"
          role="switch"
          aria-checked={checked}
          disabled={disabled}
          onClick={handleToggle}
          className={cn(
            "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border p-0.5",
            "transition-[background-color,border-color,box-shadow] duration-200 ease-out motion-reduce:transition-none",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[#BCE2FF]",
            "disabled:cursor-not-allowed",
            checked
              ? "bg-[#D97706] border-[#B45309] shadow-[0_2px_10px_rgba(217,119,6,0.3)]"
              : "bg-sky-200/60 border-white/80 hover:border-sky-400/80"
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none block h-4.5 w-4.5 rounded-full shadow-sm",
              "transition-[transform,background-color] duration-200 ease-out motion-reduce:transition-none",
              checked
                ? "translate-x-5 bg-white"
                : "translate-x-0 bg-[#334155]"
            )}
          />
        </button>
      </div>
    </div>
  );
}

export interface GoldSliderProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  unit?: string;
  formatValue?: (value: number) => string;
  defaultValue?: number;
  hint?: string;
  isModified?: boolean;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/**
 * High-contrast frosted warm-amber range slider with tabular numeric readout,
 * preset default tick mark, double-click reset, modified indicator, and optional 1-line hint.
 */
export function GoldSlider({
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  label,
  unit = "%",
  formatValue,
  defaultValue,
  hint,
  isModified,
  disabled = false,
  id,
  className,
}: GoldSliderProps): React.JSX.Element {
  const generatedId = React.useId();
  const inputId = id ?? generatedId;
  const span = max - min;
  const pct =
    span > 0 ? Math.min(100, Math.max(0, ((value - min) / span) * 100)) : 0;
  const defaultPct =
    defaultValue !== undefined && span > 0
      ? Math.min(100, Math.max(0, ((defaultValue - min) / span) * 100))
      : null;
  const modified =
    isModified ?? (defaultValue !== undefined && value !== defaultValue);
  const formatDisplay = (num: number) =>
    formatValue ? formatValue(num) : `${num}${unit}`;
  const displayValue = formatDisplay(value);

  const handleResetToDefault = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!disabled && defaultValue !== undefined) {
      onChange(defaultValue);
    }
  };

  return (
    <div className={cn("space-y-1.5", disabled && "opacity-50", className)}>
      {(label || displayValue || hint) && (
        <div>
          {(label || displayValue) && (
            <div className="flex items-center justify-between gap-2">
              {label ? (
                <label
                  htmlFor={inputId}
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#0B1A33] select-none"
                >
                  <span>{label}</span>
                  {modified && (
                    <span
                      aria-hidden="true"
                      title="Modified from preset default"
                      className="size-1.5 shrink-0 rounded-full bg-[#D97706]"
                    />
                  )}
                </label>
              ) : (
                <span />
              )}
              <span className="font-mono text-[13px] font-semibold tabular-nums text-[#92400E]">
                {displayValue}
              </span>
            </div>
          )}
          {hint && (
            <p className="mt-0.5 text-[13px] leading-snug text-[#334155]">
              {hint}
            </p>
          )}
        </div>
      )}
      <div
        className="relative flex h-5 items-center"
        onDoubleClick={handleResetToDefault}
        title={
          defaultValue !== undefined
            ? `Double-click to reset to default (${formatDisplay(defaultValue)})`
            : undefined
        }
      >
        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-sky-200/60 border border-white/80">
          <div
            aria-hidden="true"
            className="h-full rounded-full bg-gradient-to-r from-[#B45309] via-[#D97706] to-[#F59E0B]"
            style={{ width: `${pct}%` }}
          />
        </div>
        {defaultPct !== null && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#0F172A]/75 shadow-[0_0_4px_rgba(255,255,255,0.9)]"
            style={{ left: `${defaultPct}%` }}
          />
        )}
        <input
          id={inputId}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          onDoubleClick={handleResetToDefault}
          className={cn(
            "absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:rounded-full",
            "[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:rounded-full",
            "[&::-webkit-slider-thumb]:bg-[#B45309] [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white",
            "[&::-webkit-slider-thumb]:shadow-[0_1px_6px_rgba(180,83,9,0.45)]",
            "[&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full",
            "[&::-moz-range-thumb]:bg-[#B45309] [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-white",
            "disabled:cursor-not-allowed"
          )}
        />
      </div>
    </div>
  );
}

export type PillButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type PillButtonSize = "sm" | "md";

export interface PillButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: PillButtonVariant;
  size?: PillButtonSize;
  active?: boolean;
}

const PILL_VARIANT_CLASSES: Record<PillButtonVariant, string> = {
  primary:
    "bg-[#B45309] text-white border-[#92400E] hover:bg-[#92400E] shadow-[0_4px_14px_rgba(180,83,9,0.28)] font-semibold",
  secondary:
    "bg-white/38 text-[#0B1A33] border-white/80 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.88),0_2px_10px_rgba(14,116,144,0.12)] hover:border-amber-500/60 hover:bg-white/62 font-medium",
  ghost:
    "bg-transparent text-[#0B1A33] border-transparent hover:text-[#92400E] hover:bg-white/40 font-medium",
  danger:
    "bg-rose-50/55 text-rose-800 border-rose-600/75 backdrop-blur-md hover:bg-rose-100/75 hover:border-rose-700 font-medium",
};

const PILL_SIZE_CLASSES: Record<PillButtonSize, string> = {
  sm: "h-7 px-3 text-[13px] gap-1.5",
  md: "h-9 px-4 text-[13px] gap-2",
};

/**
 * Pill-shaped frosted action button using explicit CSS property transitions (never `transition: all`).
 */
export function PillButton({
  variant = "secondary",
  size = "md",
  active = false,
  className,
  type = "button",
  children,
  ...props
}: PillButtonProps): React.JSX.Element {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center rounded-full border whitespace-nowrap select-none cursor-pointer",
        "transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out motion-reduce:transition-none",
        "active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[#BCE2FF]",
        PILL_VARIANT_CLASSES[variant],
        PILL_SIZE_CLASSES[size],
        active &&
          variant !== "primary" &&
          "border-amber-600/65 bg-amber-400/24 text-[#92400E] font-semibold",
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export type StatusBadgeTone = "neutral" | "gold" | "emerald" | "rose" | "sky";

export interface StatusBadgeProps
  extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: StatusBadgeTone;
}

const BADGE_TONE_CLASSES: Record<StatusBadgeTone, string> = {
  neutral: "bg-white/44 text-[#0B1A33] border-white/80",
  gold: "bg-amber-400/22 text-[#92400E] border-amber-600/45",
  emerald: "bg-emerald-500/18 text-emerald-900 border-emerald-600/45",
  rose: "bg-rose-500/16 text-rose-900 border-rose-600/45",
  sky: "bg-sky-400/24 text-[#0B1A33] border-white/80",
};

/**
 * Subtle frosted status pill for real solver/constraint/occupancy readouts.
 */
export function StatusBadge({
  tone = "neutral",
  className,
  children,
  ...props
}: StatusBadgeProps): React.JSX.Element {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[13px] font-medium tabular-nums",
        BADGE_TONE_CLASSES[tone],
        className
      )}
      {...props}
    >
      {children}
    </span>
  );
}
