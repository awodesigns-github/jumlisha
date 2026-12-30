import bandSlim from './assets/band-slim.svg';
import bandTall from './assets/band-tall.svg';
import bandPanel from './assets/band-tall-panel.svg';
import logo from './assets/logo.svg';
import logoDeep from './assets/logo-deep.svg';
import logoMark from './assets/logo-mark-tile.svg';
import logoMobile from './assets/logo-mobile.svg';
import logoMobileDeep from './assets/logo-mobile-deep.svg';
import logoPanel from './assets/logo-panel.svg';
import { cn } from './cn';

/** Figma "Pattern band" (5:206). Decoration only, never behind text. Cut at the screen edge. */
export function PatternBand({ size = 'slim', className }: { size?: 'slim' | 'tall' | 'panel'; className?: string }) {
  const src = size === 'slim' ? bandSlim : size === 'tall' ? bandTall : bandPanel;
  return (
    <div aria-hidden className={cn('w-full shrink-0 overflow-hidden', size === 'slim' ? 'h-[28px]' : 'h-[56px]', className)}>
      <img src={src} alt="" className="block h-full w-auto max-w-none" />
    </div>
  );
}

/** Figma "Logo mobile" (55:7088), with the "On deep colour" one in dark. */
export function LogoMobile() {
  return (
    <span role="img" aria-label="Jumlisha" className="inline-block">
      <img src={logoMobile} alt="" width={134.57} height={30} className="block dark:hidden" />
      <img src={logoMobileDeep} alt="" width={134.57} height={30} className="hidden dark:block" />
    </span>
  );
}

/** Figma "Logo" (38:152). */
export function Logo() {
  return (
    <span role="img" aria-label="Jumlisha" className="inline-block">
      <img src={logo} alt="" width={148.607} height={102.88} className="block dark:hidden" />
      <img src={logoDeep} alt="" width={148.607} height={102.88} className="hidden dark:block" />
    </span>
  );
}

/** The large logo on the deep panel of a laptop sign-in screen. */
export function PanelLogo() {
  return <img src={logoPanel} alt="Jumlisha" width={252.633} height={174.896} className="block" />;
}

/** Figma "Logo mark", Type=Tile (5:212). */
export function LogoMark({ size = 44 }: { size?: number }) {
  return <img src={logoMark} alt="Jumlisha" width={size} height={size} className="block" />;
}
