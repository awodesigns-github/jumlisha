import { can, formatShillings, type CurrentBusiness, type Me, type Product, type Role, type Variant } from '@jumlisha/shared';
import type { ReactNode } from 'react';
import { AppScreen, PanelBody, initialsOf } from '../ui/screen';
import type { Text } from '../ui/text/en';

/** What every signed-in screen passes to AppScreen. */
export function shellOf(me: Me, current: CurrentBusiness) {
  return {
    initials: initialsOf(me.person.fullName),
    canSeePeople: can(current.roles, 'invite_cashier_or_stock_keeper'),
    canSell: can(current.roles, 'sell'),
    canSeeStock: can(current.roles, 'see_stock'),
    canCheckShelves: can(current.roles, 'check_shelves'),
    canSeeDay: maySeeDay(current.roles),
    canCloseDay: can(current.roles, 'run_own_shift'),
  };
}

/** A5: Today and Sales are for the owner and managers, as the server checks (reports.controller.ts). */
export function maySeeDay(roles: readonly Role[]): boolean {
  return roles.includes('owner') || roles.includes('manager');
}
export type Shell = ReturnType<typeof shellOf>;

/** One step of a longer journey: a whole screen on a phone, the side panel on a laptop. */
export interface View {
  title: string;
  intro?: ReactNode;
  body: ReactNode;
  actions?: ReactNode;
  onBack: () => void;
}
export type Frame = (view: View) => ReactNode;

export function phoneFrame(shell: Shell): Frame {
  return function PhoneView({ title, intro, body, actions, onBack }: View) {
    return (
      <AppScreen title={title} back={onBack} actions={actions} {...shell}>
        {intro && <p className="type-body text-muted-foreground">{intro}</p>}
        {body}
      </AppScreen>
    );
  };
}

export const panelFrame: Frame = function PanelView({ title, intro, body, actions }: View) {
  return (
    <PanelBody title={title} intro={intro} actions={actions}>
      {body}
    </PanelBody>
  );
};

/** E3: stock keeper, manager and owner. */
export function mayArrangeCategories(roles: readonly Role[]): boolean {
  return can(roles, 'change_categories');
}

/** "Size: 500 ml" becomes "500 ml". */
export function optionText(variant: Variant): string {
  return Object.values(variant.optionValues).join(', ');
}

/** One price, or the lowest to the highest when the options differ. */
export function priceText(product: Product): string {
  const prices = product.variants.map((variant) => variant.price);
  if (prices.length === 0) return '';
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  return low === high ? formatShillings(low) : `${formatShillings(low)}–${formatShillings(high)}`;
}

/** "per kg" or "per litre" for a weighed product, nothing for pieces. */
export function perText(t: Text, product: Pick<Product, 'baseUnit'>): string {
  if (product.baseUnit === 'gram') return t.products.perKg;
  if (product.baseUnit === 'millilitre') return t.products.perLitre;
  return '';
}

/** A barcode in groups that are easy to read aloud: "6 201234 567893" and "4244 9553". */
export function spacedCode(code: string): string {
  if (code.length === 13) return `${code.slice(0, 1)} ${code.slice(1, 7)} ${code.slice(7)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

export function allBarcodes(product: Product): string[] {
  return product.variants.flatMap((variant) => variant.barcodes.map((barcode) => barcode.code));
}

export function newId(): string {
  return crypto.randomUUID();
}
