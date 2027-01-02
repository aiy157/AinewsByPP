import React, { useEffect, useId, useRef, useState } from 'react';
import { Calendar, Check, ChevronDown } from 'lucide-react';

export interface EditorialSelectOption {
  value: string;
  label: string;
  compactLabel?: string;
  badge?: string;
}

interface EditorialSelectProps {
  value: string;
  options: EditorialSelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  overrideDisplayLabel?: string;
  footerNote?: string;
  disabled?: boolean;
  muted?: boolean;
  className?: string;
}

/**
 * Accessible single-line custom dropdown replacing native <select>:
 * - Guaranteed single ChevronDown icon (zero duplicate OS/browser arrows)
 * - Guaranteed single-line text truncation (zero text wrap/overflow onto controls below at any font scale)
 * - Full keyboard navigation (Escape, ArrowDown, ArrowUp, Enter) and outside-click close
 */
export const EditorialSelect: React.FC<EditorialSelectProps> = ({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = 'เลือกช่วงเวลา',
  overrideDisplayLabel,
  footerNote,
  disabled = false,
  muted = false,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const selectedOption = options.find((o) => o.value === value);
  const displayLabel =
    overrideDisplayLabel ??
    (selectedOption
      ? selectedOption.badge
        ? `${selectedOption.label} (${selectedOption.badge})`
        : selectedOption.label
      : placeholder);
  const mobileDisplayLabel =
    overrideDisplayLabel ?? selectedOption?.compactLabel ?? displayLabel;

  useEffect(() => {
    if (!open) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (disabled || options.length === 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = options.findIndex((o) => o.value === value);
      const nextIdx =
        e.key === 'ArrowDown'
          ? (idx + 1) % options.length
          : (idx - 1 + options.length) % options.length;
      onChange(options[nextIdx].value);
    }
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        title={displayLabel}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
        className={`w-full h-11 sm:h-9 px-2 sm:px-2.5 flex items-center justify-between gap-1 sm:gap-2 rounded-md border text-[11.5px] sm:text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-editorial ${
          disabled
            ? 'border-rule bg-subtle/60 text-ink-muted cursor-not-allowed'
            : open
            ? 'border-editorial bg-surface text-ink-primary'
            : muted
            ? 'border-rule bg-surface text-ink-secondary hover:border-rule-strong'
            : 'border-rule bg-surface text-ink-primary hover:border-rule-strong'
        }`}
      >
        <span className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
          <Calendar className="w-3.5 h-3.5 text-ink-muted shrink-0" />
          <span className="truncate whitespace-nowrap text-left sm:hidden">
            {mobileDisplayLabel}
          </span>
          <span className="truncate whitespace-nowrap text-left hidden sm:inline">
            {displayLabel}
          </span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-ink-muted shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 sm:right-auto min-w-[min(320px,calc(100vw-24px))] sm:min-w-[300px] mt-1.5 z-50 max-h-72 overflow-y-auto rounded-lg border border-rule-strong bg-surface shadow-xl py-1 editorial-scroll"
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <li key={opt.value} role="option" aria-selected={isSelected}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full px-3 py-2.5 sm:py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                    isSelected
                      ? 'bg-editorial-soft text-editorial font-semibold'
                      : 'text-ink-primary hover:bg-subtle/70'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    {opt.badge && (
                      <span className="text-[11px] tabular-nums text-ink-muted">
                        {opt.badge}
                      </span>
                    )}
                    {isSelected && <Check className="w-3.5 h-3.5 text-editorial" />}
                  </span>
                </button>
              </li>
            );
          })}
          {footerNote && (
            <li className="px-3 py-2 text-[11px] text-ink-muted border-t border-rule/70">
              {footerNote}
            </li>
          )}
        </ul>
      )}
    </div>
  );
};
