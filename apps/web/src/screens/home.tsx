import { can, type CurrentBusiness, type Me } from '@jumlisha/shared';
import { Clock, Inbox, Lock, Package, ScanBarcode, Store, User } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { Notice } from '../ui/notice';
import { AppScreen, AuthScreen, CardList, CardRow } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { api } from './api';
import { chooseProductCopy } from '../offline/products-copy';
import { ErrorNotice, rolesText, useAction } from './parts';
import { mayArrangeCategories, shellOf } from './product-parts';
import { DeviceSalesSheet } from './sell-parts';
import { useSaleStore } from '../offline/sale-store';
import { useSession } from './session';

/** How often a waiting screen asks again. "This page changes by itself." */
const ASK_AGAIN_MS = 10_000;

function useAskAgain(active: boolean) {
  const { refresh } = useSession();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), ASK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);
}

/**
 * The gate in front of every signed-in screen: signed out goes to sign-in, locked goes to /locked,
 * no business yet shows waiting, no role or choose a business.
 */
export function SignedIn({ children }: { children: (me: Me, current: CurrentBusiness) => ReactNode }) {
  const { me, locked, ended } = useSession();
  const { pathname, search } = useLocation();
  useEffect(() => {
    // Remembers that this person helps here, so the screen can say their time ended when the role goes.
    if (!me?.current) return;
    if (helperOnly(me.current.roles)) localStorage.setItem(HELPER, me.person.id);
    else if (localStorage.getItem(HELPER) === me.person.id) localStorage.removeItem(HELPER);
  }, [me]);
  if (me === undefined) return <div className="min-h-dvh bg-background" />;
  if (me === null && ended) return <HelperEnded />;
  if (me === null) return <Navigate to={`/sign-in?next=${encodeURIComponent(pathname + search)}`} replace />;
  if (locked) return <Navigate to="/locked" replace />;
  if (!me.current) return <NoBusiness me={me} />;
  return <>{children(me, me.current)}</>;
}

/** An onboarding helper's end date passed (11.13): their session ended here, also without internet. */
function HelperEnded() {
  const { t } = useText();
  const { clearEnded } = useSession();
  const navigate = useNavigate();
  return (
    <AuthScreen
      title={t.locked.endedTitle}
      intro={t.locked.endedIntro}
      actions={
        <Button
          variant="quiet"
          wide
          onClick={() => {
            clearEnded();
            void navigate('/sign-in', { replace: true });
          }}
        >
          {t.common.signIn}
        </Button>
      }
    />
  );
}

function NoBusiness({ me }: { me: Me }) {
  if (me.businesses.length > 0) return <ChooseBusiness me={me} />;
  if (me.waiting.length > 0) return <Waiting me={me} />;
  return <NoRole me={me} />;
}

/** Screen 1.19. Only for people who work in more than one business. */
function ChooseBusiness({ me, onChosen }: { me: Me; onChosen?: () => void }) {
  const { t } = useText();
  const { setMe, signOut } = useSession();
  const { busy, failure, run } = useAction();
  const only = me.businesses.length === 1 && !onChosen ? me.businesses[0] : undefined;

  useEffect(() => {
    if (only) void run(async () => {
      chooseProductCopy(null);
      setMe(await api.chooseBusiness({ businessId: only.id }));
    });
    // Runs once for a single business.
  }, [only?.id]);

  if (only && !failure) return <div className="min-h-dvh bg-background" />;
  return (
    <AuthScreen
      title={t.business.chooseTitle}
      intro={t.business.chooseIntro}
      actions={
        <Button variant="quiet" wide onClick={() => void signOut()}>
          {t.common.signOut}
        </Button>
      }
    >
      <ErrorNotice failure={failure} />
      <CardList label={t.business.chooseTitle}>
        {me.businesses.map((business) => (
          <CardRow
            key={business.id}
            title={business.name}
            detail={rolesText(t, business.roles)}
            onClick={
              busy
                ? undefined
                : () =>
                    void run(async () => {
                      chooseProductCopy(null);
                      setMe(await api.chooseBusiness({ businessId: business.id }));
                      onChosen?.();
                    })
            }
          />
        ))}
      </CardList>
    </AuthScreen>
  );
}

/** Screen 1.17. Names the business, never the owner. */
function Waiting({ me }: { me: Me }) {
  const { t } = useText();
  const { signOut } = useSession();
  useAskAgain(true);
  return (
    <AuthScreen
      title={t.business.waitingTitle}
      actions={
        <Button variant="secondary" wide onClick={() => void signOut()}>
          {t.common.signOut}
        </Button>
      }
    >
      {me.waiting.map((business) => (
        <Notice
          key={business.id}
          title={t.invite.waitingNoticeTitle}
          detail={fill(t.business.waitingDetail, { business: business.name, roles: rolesText(t, business.roles).toLowerCase() })}
          icon={<Clock size={24} aria-hidden />}
        />
      ))}
    </AuthScreen>
  );
}

const HELPER = 'jumlisha.helperOf';

/** An onboarding helper and nothing else: the shelf check is their main screen. */
export function helperOnly(roles: readonly string[]): boolean {
  return roles.length > 0 && roles.every((role) => role === 'onboarding_helper');
}

/**
 * Screen 1.8. A person without a role can sign in but can do nothing. A helper whose end date passed
 * lands here too: the server stops counting them in the business, and this says so plainly.
 */
function NoRole({ me }: { me: Me }) {
  const { t } = useText();
  const { signOut } = useSession();
  useAskAgain(true);
  const ended = localStorage.getItem(HELPER) === me.person.id;
  return (
    <AuthScreen
      title={ended ? t.shelf.endedTitle : t.home.noRoleTitle}
      intro={ended ? t.shelf.endedIntro : t.home.noRoleIntro}
      actions={
        <Button variant="secondary" wide onClick={() => void signOut()}>
          {t.common.signOut}
        </Button>
      }
    >
      <Notice title={fill(t.home.signedInAs, { name: me.person.fullName })} detail={me.person.phone ? maskPhone(me.person.phone) : me.person.email} icon={<User size={24} aria-hidden />} />
    </AuthScreen>
  );
}

/** 0754 *** 210, as on screen 1.8. */
export function maskPhone(phone: string): string {
  const local = phone.startsWith('+255') ? `0${phone.slice(4)}` : phone;
  return local.length >= 10 ? `${local.slice(0, 4)} *** ${local.slice(-3)}` : local;
}

/** The simple signed-in start for phase 1. It says what comes next. */
export function HomeScreen() {
  return <SignedIn>{(me, current) => <Home me={me} current={current} />}</SignedIn>;
}

function Home({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const { signOut, lock } = useSession();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const mayInvite = can(current.roles, 'invite_cashier_or_stock_keeper');
  const mayAdd = can(current.roles, 'add_products');
  const mayArrange = mayArrangeCategories(current.roles);
  const maySell = can(current.roles, 'sell');
  const isOwner = can(current.roles, 'run_business');
  const maySeeStock = can(current.roles, 'see_stock');
  const mayCheck = can(current.roles, 'check_shelves');
  const mayImport = can(current.roles, 'import_list');
  const sale = useSaleStore(me);
  const [device, setDevice] = useState(false);
  const first = me.person.fullName.split(' ')[0] ?? '';

  if (current.roles.length === 0) return <NoRole me={me} />;
  if (choosing) return <ChooseBusiness me={me} onChosen={() => setChoosing(false)} />;
  if (helperOnly(current.roles) && me.businesses.length <= 1) return <Navigate to="/shelf-check" replace />;

  return (
    <AppScreen title={current.name} {...shellOf(me, current)}>
      <p className="type-section text-foreground">{fill(t.home.greeting, { name: first })}</p>
      <p className="type-body text-muted-foreground">{fill(t.home.signedInAs, { name: `${me.person.fullName}, ${rolesText(t, current.roles).toLowerCase()}` })}</p>
      <CardList>
        {maySell && <CardRow icon={<Store size={24} aria-hidden />} title={t.common.sell} detail={t.home.sellDetail} onClick={() => void navigate('/sell')} />}
        {isOwner && (
          <CardRow
            icon={<Inbox size={24} aria-hidden />}
            title={t.deviceSales.title}
            detail={[
              sale.waiting > 0 ? fill(t.deviceSales.waiting, { count: sale.waiting }) : t.deviceSales.allSent,
              sale.aside > 0 ? fill(sale.aside === 1 ? t.sell.asideOne : t.sell.aside, { count: sale.aside }) : '',
            ].filter(Boolean).join('. ')}
            onClick={() => setDevice(true)}
          />
        )}
        {maySeeStock && <CardRow icon={<Package size={24} aria-hidden />} title={t.stock.title} detail={t.home.stockDetail} onClick={() => void navigate('/stock')} />}
        {mayCheck && <CardRow icon={<ScanBarcode size={24} aria-hidden />} title={t.shelf.title} detail={t.home.shelfDetail} onClick={() => void navigate('/shelf-check')} />}
        {mayImport && <CardRow title={t.importList.title} detail={t.home.importDetail} onClick={() => void navigate('/import')} />}
        {isOwner && !current.isLive && <CardRow title={t.switchList.title} detail={t.home.switchDetail} onClick={() => void navigate('/switch')} />}
        <CardRow title={t.products.title} detail={mayAdd ? t.home.productsDetail : t.home.productsLook} onClick={() => void navigate('/products')} />
        {mayArrange && <CardRow title={t.categories.title} detail={t.categories.intro} onClick={() => void navigate('/categories')} />}
        {mayInvite && <CardRow title={t.people.title} detail={t.people.add} onClick={() => void navigate('/people')} />}
        {mayInvite && <CardRow title={t.roles.title} detail={t.roles.intro} onClick={() => void navigate('/roles')} />}
        <CardRow title={t.settings.title} detail={t.settings.homeDetail} onClick={() => void navigate('/settings')} />
        {me.businesses.length > 1 && (
          <CardRow
            title={t.home.switchBusiness}
            detail={me.businesses.map((business) => business.name).join(', ')}
            onClick={() => setChoosing(true)}
          />
        )}
      </CardList>
      <div className="flex flex-col gap-12 md:flex-row">
        <Button
          variant="secondary"
          onClick={() => {
            lock('/');
            void navigate('/locked');
          }}
        >
          <Lock size={20} aria-hidden />
          {t.home.lock}
        </Button>
        <Button
          variant="quiet"
          disabled={leaving}
          onClick={() => {
            setLeaving(true);
            void signOut().then((left) => (left ? navigate('/sign-in') : setLeaving(false)));
          }}
        >
          {t.common.signOut}
        </Button>
      </div>
      <DeviceSalesSheet open={device} waiting={sale.waiting} onClose={() => setDevice(false)} />
    </AppScreen>
  );
}
