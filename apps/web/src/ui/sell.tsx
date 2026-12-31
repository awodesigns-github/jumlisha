import { Delete, Minus, Plus, WifiOff } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

/** Figma "Connection" (6:256). Set by the system only: a label, never a button. */
export function Connection({ offline, label }: { offline: boolean; label: string }) {
  return (
    <span
      role="status"
      className={cn(
        'type-label-small inline-flex h-32 shrink-0 items-center gap-8 rounded-[14px_14px_14px_4px] px-8 whitespace-nowrap',
        offline ? 'bg-attention-soft text-attention-text' : 'text-muted-foreground',
      )}
    >
      {offline ? <WifiOff size={16} aria-hidden /> : <span aria-hidden className="size-8 rounded-full bg-paid-text" />}
      {label}
    </span>
  );
}

/**
 * Figma "Product tile" (7:101). One tap adds one. The name can take two lines. "In sale" shows how
 * many are in the sale; "Low" shows the stock in the attention colour.
 */
export function ProductTile({ name, price, stock, low, count, onClick }: { name: string; price: string; stock?: string; low?: boolean; count?: number; onClick: () => void }) {
  const inSale = count !== undefined && count > 0;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'shape relative flex h-tile w-full min-w-0 flex-col items-start justify-between overflow-hidden p-12 text-left',
        inSale ? 'bg-accent text-on-selected' : 'bg-card text-foreground active:bg-muted',
      )}
    >
      <span className={cn('type-strong line-clamp-2 w-full break-words', inSale && 'pr-24')}>{name}</span>
      <span className="flex w-full items-center justify-between gap-8 whitespace-nowrap">
        <span className="type-strong">{price}</span>
        {stock && (
          <span className={cn('type-small min-w-0 truncate', inSale ? 'text-on-selected-muted' : low ? 'text-attention-text' : 'text-muted-foreground')}>{stock}</span>
        )}
      </span>
      {inSale && (
        <span className="type-label-small absolute top-0 right-0 flex size-[38px] items-center justify-center rounded-tr-round rounded-bl-[38px] bg-primary pb-4 pl-[6px] text-primary-foreground">
          {count}
        </span>
      )}
    </button>
  );
}

/** Figma "Sale line" (7:138). Tap to open the quantity and remove controls; one line open at a time. */
export function SaleLine({ name, detail, attention, amount, open, onToggle, children }: {
  name: string;
  detail: string;
  /** "check shelf": the detail in the attention colour. */
  attention?: boolean;
  amount: string;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <li className={cn('flex flex-col gap-12 border-b border-border px-16 py-12', open && 'bg-muted')}>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-start gap-12 text-left">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="type-strong break-words text-foreground">{name}</span>
          <span className={cn('type-small break-words', attention ? 'text-attention-text' : 'text-muted-foreground')}>{detail}</span>
        </span>
        <span className="type-amount-row shrink-0 text-right whitespace-nowrap text-foreground">{amount}</span>
      </button>
      {open && children}
    </li>
  );
}

/** The − 2 + control inside an open sale line (3.12). */
export function Stepper({ value, onLess, onMore, lessLabel, moreLabel, canLess }: { value: string; onLess: () => void; onMore: () => void; lessLabel: string; moreLabel: string; canLess: boolean }) {
  const key = 'flex size-control shrink-0 items-center justify-center text-foreground disabled:text-disabled-foreground';
  return (
    <span className="shape inline-flex h-control items-center border-2 border-input">
      <button type="button" aria-label={lessLabel} onClick={onLess} disabled={!canLess} className={key}>
        <Minus size={24} aria-hidden />
      </button>
      <span className="type-amount-medium min-w-48 text-center text-foreground">{value}</span>
      <button type="button" aria-label={moreLabel} onClick={onMore} className={key}>
        <Plus size={24} aria-hidden />
      </button>
    </span>
  );
}

/** Figma "Pay button" (6:96). The biggest target on Sell. Always shows the amount; off while the sale is empty. */
export function PayButton({ label, amount, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; amount: string }) {
  return (
    <button
      type="button"
      className={cn(
        'shape type-button-large flex h-control-large w-full items-center justify-between gap-12 bg-primary px-24 whitespace-nowrap text-primary-foreground active:bg-primary-press',
        'disabled:pointer-events-none disabled:bg-muted disabled:text-disabled-foreground',
        className,
      )}
      {...props}
    >
      <span>{label}</span>
      <span className="min-w-0 truncate">{amount}</span>
    </button>
  );
}

/** One way to pay or one option to choose, as on 4.1 and 3.2. Chosen shows in the accent colour. */
export function ChoiceTile({ chosen, icon, title, detail, attention, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  chosen: boolean;
  icon?: ReactNode;
  title: string;
  detail?: string;
  attention?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      className={cn(
        'shape flex min-h-control-large min-w-0 items-center gap-12 px-16 py-8 text-left',
        icon ? 'justify-start' : 'flex-col justify-center gap-0 text-center',
        chosen ? 'bg-accent text-on-selected' : 'bg-card text-foreground active:bg-muted',
        'disabled:text-disabled-foreground',
        className,
      )}
      {...props}
    >
      {icon && <span className="shrink-0">{icon}</span>}
      <span className="type-strong break-words">{title}</span>
      {detail && <span className={cn('type-small', chosen ? 'text-on-selected-muted' : attention ? 'text-attention-text' : 'text-muted-foreground')}>{detail}</span>}
    </button>
  );
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '0', 'back'] as const;
export type KeypadKey = (typeof KEYS)[number];

/** The number keys of 4.1, 4.4, 4.8 and 6.1. The keyboard types into the field as well. */
export function Keypad({ onKey, backLabel, className }: { onKey: (key: KeypadKey) => void; backLabel: string; className?: string }) {
  return (
    <div className={cn('grid grid-cols-3', className)}>
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          // Keeps the focus in the field, so typing and tapping mix.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onKey(key)}
          aria-label={key === 'back' ? backLabel : undefined}
          className="shape type-button-large flex h-control-large items-center justify-center text-foreground active:bg-muted"
        >
          {key === 'back' ? <Delete size={24} aria-hidden /> : key}
        </button>
      ))}
    </div>
  );
}

/** What a key does to the digits typed so far. */
export function pressKey(digits: string, key: KeypadKey): string {
  if (key === 'back') return digits.slice(0, -1);
  const next = (digits + key).replace(/^0+(?=\d)/, '');
  return next.length > 12 ? digits : next;
}
