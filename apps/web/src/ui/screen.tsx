import { ArrowLeft, Banknote, ChartNoAxesColumn, ChevronRight, Lock, Package, ScanBarcode, Settings, Store, Users } from 'lucide-react';
import type { FormEvent, ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { LogoMark, LogoMobile, Logo, PanelLogo, PatternBand } from './brand';
import { IconButton } from './button';
import { cn } from './cn';
import { useText } from './text';

interface AuthScreenProps {
  title: string;
  intro?: ReactNode;
  children?: ReactNode;
  /** Buttons at the foot on a phone, under the form on a tablet or laptop. */
  actions?: ReactNode;
  onSubmit?: () => void;
  /** "Step 1 of 2" and the like, above the title. */
  step?: string;
}

/**
 * The screens seen around sign-in: 1.1 to 1.19 on a phone, 1.26 on a tablet, 1.20 to 1.25 on a laptop.
 * Never lists staff names.
 */
export function AuthScreen({ title, intro, children, actions, onSubmit, step }: AuthScreenProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit?.();
  };
  const column = 'md:w-full md:max-w-[480px] lg:max-w-[440px]';
  const content = (
    <>
      <div className={cn('flex flex-1 flex-col gap-20 p-16 md:flex-none md:gap-24 md:p-0', column)}>
        <div className="hidden md:block lg:hidden">
          <Logo />
        </div>
        <div className="flex flex-col gap-4">
          {step && <p className="type-body pb-12 text-muted-foreground">{step}</p>}
          <h1 className="type-page text-foreground">{title}</h1>
          {intro && <p className="type-body text-muted-foreground">{intro}</p>}
        </div>
        {children}
      </div>
      {actions && <div className={cn('flex flex-col gap-12 px-16 pt-12 pb-24 md:px-0 md:pt-24', column)}>{actions}</div>}
    </>
  );
  const wrap = 'flex flex-1 flex-col md:items-center md:justify-center md:py-48';
  return (
    <div className="flex min-h-dvh flex-col bg-background lg:flex-row">
      <aside aria-hidden className="relative hidden w-[520px] shrink-0 items-center justify-center overflow-hidden bg-panel lg:flex">
        <PatternBand size="panel" className="absolute top-0 left-0" />
        <PanelLogo />
        <PatternBand size="panel" className="absolute bottom-0 left-0" />
      </aside>
      <main className="flex flex-1 flex-col">
        <PatternBand size="slim" className="md:hidden" />
        <PatternBand size="tall" className="hidden md:block lg:hidden" />
        <div className="px-16 pt-20 pb-8 md:hidden">
          <LogoMobile />
        </div>
        {onSubmit ? (
          <form noValidate onSubmit={submit} className={wrap}>
            {content}
          </form>
        ) : (
          <div className={wrap}>{content}</div>
        )}
      </main>
    </div>
  );
}

interface AppScreenProps {
  title: string;
  /** Where the arrow goes, or what it does. No arrow when left out. */
  back?: string | (() => void);
  aside?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** A side panel on a laptop, as on screen 8.10. */
  panel?: ReactNode;
  initials: string;
  canSeePeople: boolean;
  canSell?: boolean;
  canSeeStock?: boolean;
  canCheckShelves?: boolean;
  canSeeDay?: boolean;
  canCloseDay?: boolean;
  /** The phone bottom bar (9.1): on the main screens of the owner and managers. */
  bar?: boolean;
}

interface RailProps {
  initials: string;
  canSeePeople: boolean;
  canSell?: boolean;
  /** Stock, deliveries, counts, imports and the switch. */
  canSeeStock?: boolean;
  /** A helper, who sees the shelf check but not stock. */
  canCheckShelves?: boolean;
  /** Today and Sales: the owner and managers (A5). */
  canSeeDay?: boolean;
  /** Close day: whoever runs a till (D4). */
  canCloseDay?: boolean;
}

/** The side rail of a laptop and a tablet. People see only the areas they may use. */
export function Rail({ initials, canSeePeople, canSell, canSeeStock, canCheckShelves, canSeeDay, canCloseDay }: RailProps) {
  const { t } = useText();
  return (
    <nav aria-label={t.common.appName} className="hidden w-[96px] shrink-0 flex-col items-center gap-16 border-r border-border bg-card py-16 lg:flex">
      <NavLink to="/" aria-label={t.common.home}>
        <LogoMark />
      </NavLink>
      {canSell && <RailItem to="/sell" label={t.common.sell} icon={<Store size={24} aria-hidden />} also={['/pay', '/returns']} />}
      {canSeeDay && <RailItem to="/today" label={t.nav.today} icon={<ChartNoAxesColumn size={24} aria-hidden />} />}
      {canSeeDay && <RailItem to="/sales" label={t.nav.sales} icon={<Banknote size={24} aria-hidden />} />}
      {/* As on "Stock on a laptop": Stock holds products, deliveries, counts and bringing a shop in. */}
      {canSeeStock ? (
        <RailItem
          to="/stock"
          label={t.common.stock}
          icon={<Package size={24} aria-hidden />}
          also={['/products', '/categories', '/deliveries', '/counts', '/import', '/shelf-check', '/switch']}
        />
      ) : (
        <>
          {canCheckShelves && <RailItem to="/shelf-check" label={t.common.shelfCheck} icon={<ScanBarcode size={24} aria-hidden />} />}
          <RailItem to="/products" label={t.common.products} icon={<Package size={24} aria-hidden />} also={['/categories']} />
        </>
      )}
      {canCloseDay && <RailItem to="/shift/close" label={t.nav.closeDay} icon={<Lock size={24} aria-hidden />} />}
      {canSeePeople && <RailItem to="/people" label={t.common.people} icon={<Users size={24} aria-hidden />} also={['/roles']} />}
      <NavLink to="/more" className="mt-auto flex flex-col items-center gap-2">
        <span className="shape type-label-small flex size-40 items-center justify-center bg-muted text-foreground">{initials}</span>
        <span className="sr-only">{t.nav.more}</span>
      </NavLink>
    </nav>
  );
}

/** Signed-in screens: a band and a title on a phone, a side rail on a laptop. */
export function AppScreen({ title, back, aside, children, actions, panel, initials, canSeePeople, canSell, canSeeStock, canCheckShelves, canSeeDay, canCloseDay, bar }: AppScreenProps) {
  const { t } = useText();
  const navigate = useNavigate();
  const showBar = Boolean(bar && canSeeDay);
  return (
    <div className="flex min-h-dvh bg-background">
      <Rail
        initials={initials}
        canSeePeople={canSeePeople}
        canSell={canSell}
        canSeeStock={canSeeStock}
        canCheckShelves={canCheckShelves}
        canSeeDay={canSeeDay}
        canCloseDay={canCloseDay}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <PatternBand size="slim" className="lg:hidden" />
        <main className="flex flex-1 flex-col lg:flex-row">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-1 flex-col gap-16 p-16 lg:gap-24 lg:px-24 lg:py-24">
              <header className="flex items-center gap-8">
                {back && (
                  <IconButton label={t.common.back} onClick={() => (typeof back === 'string' ? void navigate(back) : back())} className="lg:hidden">
                    <ArrowLeft size={24} aria-hidden />
                  </IconButton>
                )}
                <h1 className="type-page min-w-0 flex-1 text-foreground">{title}</h1>
                {aside && <span className="type-body shrink-0 text-muted-foreground lg:hidden">{aside}</span>}
                {actions && <div className="hidden shrink-0 gap-12 lg:flex">{actions}</div>}
              </header>
              {children}
            </div>
            {actions && <div className="flex flex-col gap-12 px-16 pt-12 pb-24 lg:hidden">{actions}</div>}
          </div>
          {panel && <aside className="hidden w-[378px] shrink-0 flex-col bg-card lg:flex">{panel}</aside>}
        </main>
        {showBar && <BottomBar canSeeStock={Boolean(canSeeStock)} />}
      </div>
    </div>
  );
}

/** The phone bottom bar of 9.1 to 9.5: Today, Sales, Stock and More. Laptops and tablets have the rail. */
export function BottomBar({ canSeeStock }: { canSeeStock: boolean }) {
  const { t } = useText();
  return (
    <nav aria-label={t.common.appName} className="sticky bottom-0 z-30 flex border-t border-border bg-card px-8 pt-8 pb-12 lg:hidden">
      <BarItem to="/today" label={t.nav.today} icon={<ChartNoAxesColumn size={24} aria-hidden />} />
      <BarItem to="/sales" label={t.nav.sales} icon={<Banknote size={24} aria-hidden />} />
      {canSeeStock && (
        <BarItem to="/stock" label={t.common.stock} icon={<Package size={24} aria-hidden />} also={['/products', '/categories', '/deliveries', '/counts', '/import', '/shelf-check', '/switch']} />
      )}
      <BarItem to="/more" label={t.nav.more} icon={<Settings size={24} aria-hidden />} also={['/settings', '/people', '/roles']} />
    </nav>
  );
}

function BarItem({ to, label, icon, also = [] }: { to: string; label: string; icon: ReactNode; also?: readonly string[] }) {
  const { pathname } = useLocation();
  return (
    <NavLink to={to} className="flex min-w-0 flex-1 flex-col items-center gap-4">
      {({ isActive }) => {
        const on = isActive || also.some((start) => pathname.startsWith(start));
        return (
          <>
            <span className={cn('shape flex h-32 w-48 items-center justify-center', on ? 'bg-primary text-primary-foreground' : 'text-foreground')}>{icon}</span>
            <span className={cn('type-label-small break-words text-center', on ? 'text-foreground' : 'text-muted-foreground')}>{label}</span>
          </>
        );
      }}
    </NavLink>
  );
}

/** Figma "Navigation item" (6:271). */
function RailItem({ to, label, icon, also = [] }: { to: string; label: string; icon: ReactNode; also?: readonly string[] }) {
  const { pathname } = useLocation();
  return (
    <NavLink to={to} className="flex h-64 w-full flex-col items-center justify-center gap-2">
      {({ isActive }) => {
        const on = isActive || also.some((start) => pathname.startsWith(start));
        return (
          <>
            <span className={cn('shape flex h-32 w-48 items-center justify-center', on ? 'bg-primary text-primary-foreground' : 'text-muted-foreground')}>{icon}</span>
            <span className={cn('type-label-small', on ? 'text-foreground' : 'text-muted-foreground')}>{label}</span>
          </>
        );
      }}
    </NavLink>
  );
}

/** White rows with lines between them, as in the rights lists on 1.15 and 8.6. */
export function CardList({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <ul aria-label={label} className={cn('shape flex w-full flex-col overflow-hidden bg-card [&>li+li]:border-t [&>li+li]:border-border', className)}>
      {children}
    </ul>
  );
}

/** Figma "List row" (6:296). Products, deliveries, sales and settings all use this row. */
export function CardRow({ title, detail, end, icon, onClick, download, className }: {
  title: ReactNode;
  detail?: ReactNode;
  end?: ReactNode;
  icon?: ReactNode;
  onClick?: () => void;
  /** A plain download link instead of a button, as the files on 9.8. */
  download?: string;
  className?: string;
}) {
  const body = (
    <>
      {icon && <span className="shrink-0 text-foreground">{icon}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-strong break-words text-foreground">{title}</span>
        {detail && <span className="type-small break-words text-muted-foreground">{detail}</span>}
      </span>
      {end}
    </>
  );
  return (
    <li className={className}>
      {download ? (
        <a href={download} download className="flex min-h-row w-full items-center gap-12 px-16 py-12 text-left active:bg-muted">
          {body}
        </a>
      ) : onClick ? (
        <button type="button" onClick={onClick} className="flex min-h-row w-full items-center gap-12 px-16 py-12 text-left active:bg-muted">
          {body}
        </button>
      ) : (
        <div className="flex min-h-row w-full items-center gap-12 px-16 py-12">{body}</div>
      )}
    </li>
  );
}

/** A section heading inside a screen, as "Roles" and "Sign-in" on 8.4. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="type-card text-foreground">{children}</h2>;
}

/** The first letters of a name, for the square in a person row. */
export function initialsOf(name: string | null, fallback = '?'): string {
  if (!name) return fallback;
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase() || fallback;
}

/** What a side panel on a laptop holds, as on 7.31 and 7.38: a band, a title, the content, and buttons at the foot. */
export function PanelBody({ title, intro, children, actions }: { title: string; intro?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <PatternBand size="slim" />
      <div className="flex flex-1 flex-col gap-16 p-24">
        <div className="flex flex-col gap-4">
          <h2 className="type-section break-words text-foreground">{title}</h2>
          {intro && <p className="type-small text-muted-foreground">{intro}</p>}
        </div>
        {children}
      </div>
      {actions && <div className="flex flex-col gap-12 px-24 pb-24">{actions}</div>}
    </div>
  );
}

/** A chevron at the end of a row that opens something. */
export function RowArrow() {
  return <ChevronRight size={20} aria-hidden className="shrink-0 text-foreground" />;
}

/** The action word at the end of a row, as "Add", "Edit" and "Choose" on 7.2. */
export function RowAction({ children }: { children: ReactNode }) {
  return <span className="type-button shrink-0 text-foreground">{children}</span>;
}
