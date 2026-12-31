import { can, type CurrentBusiness, type Me } from '@jumlisha/shared';
import { Banknote, ChartNoAxesColumn, Clock, Inbox, Lock, Package, RotateCcw, ScanBarcode, Settings, Store, User } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { Notice } from '../ui/notice';
import { AppScreen, AuthScreen, CardList, CardRow } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { lookOf, showLook } from '../ui/theme';
import { api, newDeviceId } from './api';
import { chooseProductCopy } from '../offline/products-copy';
import { ErrorNotice, rolesText, useAction } from './parts';
import { mayArrangeCategories, maySeeDay, shellOf } from './product-parts';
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
  const { language, setLanguage } = useText();
  const personId = me?.person.id;
  useEffect(() => {
    // "How it looks" is kept for each person on this device (10.1): theirs shows once they are in.
    if (!personId) return;
    const look = lookOf(personId);
    if (!look) return;
    showLook(look);
    if (look.language !== language) setLanguage(look.language);
    // Only when the person changes; their later choices are applied where they are made.
  }, [personId]);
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
  const [removedFrom, setRemovedFrom] = useState<string | null>(null);
  const single = me.businesses.length === 1 && !onChosen ? me.businesses[0] : undefined;
  const only = single && !single.deviceRemoved ? single : undefined;

  useEffect(() => {
    if (only) void run(async () => {
      chooseProductCopy(null);
      setMe(await api.chooseBusiness({ businessId: only.id }));
    });
    // Runs once for a single business.
  }, [only?.id]);

  if (single?.deviceRemoved) return <DeviceRemoved business={single.name} />;
  if (removedFrom) return <DeviceRemoved business={removedFrom} />;
  // Refused because the business removed this device, not for a missing role.
  if (failure?.reason === 'device_removed') return <DeviceRemoved business={single?.name ?? me.businesses[0]?.name ?? ''} />;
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
            detail={business.deviceRemoved ? t.business.removedRow : rolesText(t, business.roles)}
            onClick={
              busy
                ? undefined
                : business.deviceRemoved
                  ? () => setRemovedFrom(business.name)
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

/**
 * The business removed this device. It stays removed under its id, so it is set up again as a new
 * device: a new id, sign in again with the email code, and the owner or a manager can make it a till.
 */
function DeviceRemoved({ business }: { business: string }) {
  const { t } = useText();
  const { signOut } = useSession();
  const navigate = useNavigate();
  return (
    <AuthScreen
      title={t.business.removedTitle}
      intro={fill(t.business.removedIntro, { business })}
      actions={
        <>
          <Button
            variant="primary"
            wide
            onClick={() =>
              void signOut().then((left) => {
                if (!left) return;
                newDeviceId();
                void navigate('/sign-in', { replace: true });
              })
            }
          >
            {t.business.setUpAgain}
          </Button>
          <Button variant="quiet" wide onClick={() => void signOut()}>
            {t.common.signOut}
          </Button>
        </>
      }
    />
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
  const mayReturn = can(current.roles, 'start_return');
  const mayClose = can(current.roles, 'run_own_shift');
  const maySeeTheDay = maySeeDay(current.roles);
  const sale = useSaleStore(me);
  const [device, setDevice] = useState(false);
  const first = me.person.fullName.split(' ')[0] ?? '';

  if (current.roles.length === 0) return <NoRole me={me} />;
  if (choosing) return <ChooseBusiness me={me} onChosen={() => setChoosing(false)} />;
  if (helperOnly(current.roles) && me.businesses.length <= 1) return <Navigate to="/shelf-check" replace />;

  return (
    <AppScreen title={current.name} bar {...shellOf(me, current)}>
      <p className="type-section text-foreground">{fill(t.home.greeting, { name: first })}</p>
      <p className="type-body text-muted-foreground">{fill(t.home.signedInAs, { name: `${me.person.fullName}, ${rolesText(t, current.roles).toLowerCase()}` })}</p>
      <CardList>
        {maySell && <CardRow icon={<Store size={24} aria-hidden />} title={t.common.sell} detail={t.home.sellDetail} onClick={() => void navigate('/sell')} />}
        {maySeeTheDay && <CardRow icon={<ChartNoAxesColumn size={24} aria-hidden />} title={t.nav.today} detail={t.home.todayDetail} onClick={() => void navigate('/today')} />}
        {maySeeTheDay && <CardRow icon={<Banknote size={24} aria-hidden />} title={t.nav.sales} detail={t.home.salesDetail} onClick={() => void navigate('/sales')} />}
        {mayReturn && sale.shift && <CardRow icon={<RotateCcw size={24} aria-hidden />} title={t.sell.returnRow} detail={t.home.returnDetail} onClick={() => void navigate('/returns/new')} />}
        {mayClose && sale.shift && <CardRow icon={<Lock size={24} aria-hidden />} title={t.nav.closeDay} detail={t.home.closeDetail} onClick={() => void navigate('/shift/close')} />}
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
        <CardRow icon={<Settings size={24} aria-hidden />} title={t.nav.more} detail={t.home.moreDetail} onClick={() => void navigate('/more')} />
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
