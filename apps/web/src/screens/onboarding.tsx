/**
 * A3, for the owner: /shelf-check/prices (11.15) accepts or refuses each price found on the shelves,
 * and /switch (11.14) shows the five steps with "Start selling", which stays off until all are done.
 * Both need internet. The server checks the owner and refuses the switch until it is ready.
 */
import { can, formatShillings, type CurrentBusiness, type Me, type PriceSuggestion, type SwitchList } from '@jumlisha/shared';
import { CircleCheck, Package, ScanBarcode, Store, Tag, TriangleAlert, Users } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { Sheet } from '../ui/dialog';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, RowAction, RowArrow } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { say } from '../ui/toast';
import { refreshProductCopy } from '../offline/products-copy';
import { api, asFailure, type ApiFailure } from './api';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, useAction } from './parts';
import { shellOf } from './product-parts';
import { useSession } from './session';
import { CountStart } from './stock';

export function PricesScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'run_business') ? <Prices me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

export function SwitchScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'run_business') ? <Switch me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

/** Five times more or less than before: likely a typing slip, as "Maize flour is ten times more". */
function farOff(one: PriceSuggestion): boolean {
  return one.oldPrice !== null && one.oldPrice > 0 && (one.newPrice >= one.oldPrice * 5 || one.newPrice * 5 <= one.oldPrice);
}

function Prices({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const shell = shellOf(me, current);
  const [list, setList] = useState<PriceSuggestion[] | null>(null);
  const [open, setOpen] = useState<PriceSuggestion | null>(null);
  const load = useAction();
  const all = useAction();

  const reload = () => void load.run(async () => setList(await api.priceSuggestions()));
  useEffect(reload, []);

  const plain = (list ?? []).filter((one) => !farOff(one));
  const odd = (list ?? []).filter(farOff);
  const acceptAll = () =>
    void all.run(async () => {
      let done = 0;
      for (const one of plain) {
        try {
          await api.decidePrice(one.id, { decision: 'accept' });
          done += 1;
        } catch (error) {
          // Decided by someone else meanwhile: the list is read again below.
          if (asFailure(error).reason !== 'decided') throw error;
        }
      }
      refreshProductCopy();
      say(fill(t.prices.allAccepted, { count: done }));
      setList(await api.priceSuggestions());
    });

  const title = list === null ? t.prices.titleNone : list.length === 1 ? t.prices.titleOne : list.length ? fill(t.prices.title, { count: list.length }) : t.prices.titleNone;
  const actions =
    list && list.length > 0 ? (
      <>
        {plain.length > 0 && (
          <Button variant="primary" disabled={all.busy} onClick={acceptAll}>
            {fill(t.prices.acceptAll, { count: plain.length })}
          </Button>
        )}
        {odd[0] && (
          <Button variant="secondary" onClick={() => setOpen(odd[0]!)}>
            {odd[0].productName}
          </Button>
        )}
      </>
    ) : undefined;

  return (
    <AppScreen title={title} back="/shelf-check" actions={actions} {...shell}>
      {list && list.length > 0 && <p className="type-body text-muted-foreground">{t.prices.intro}</p>}
      {load.failure?.code === 'offline' ? <Notice tone="attention" title={t.errors.offline.title} detail={t.prices.needsInternet} /> : <ErrorNotice failure={load.failure} />}
      <ErrorNotice failure={all.failure} />
      {list && list.length === 0 && <p className="type-body text-muted-foreground">{t.prices.empty}</p>}
      {list && list.length > 0 && (
        <CardList label={title}>
          {list.map((one) => (
            <CardRow
              key={one.id}
              icon={farOff(one) ? <TriangleAlert size={24} aria-hidden /> : <CircleCheck size={24} aria-hidden />}
              title={one.productName}
              detail={`${one.oldPrice !== null ? fill(t.prices.was, { price: formatShillings(one.oldPrice) }) : t.prices.wasNone}. ${fill(t.prices.by, { name: one.suggestedBy })}`}
              end={<span className="type-amount-row shrink-0 text-foreground">{formatShillings(one.newPrice)}</span>}
              onClick={() => setOpen(one)}
            />
          ))}
        </CardList>
      )}
      {odd.map((one) => (
        <p key={one.id} className="type-small text-muted-foreground">
          {fill(t.prices.farOff, { name: one.productName })}
        </p>
      ))}
      {open && (
        <Decide
          one={open}
          onClose={() => setOpen(null)}
          onDecided={() => {
            setOpen(null);
            refreshProductCopy();
            reload();
          }}
        />
      )}
    </AppScreen>
  );
}

function Decide({ one, onClose, onDecided }: { one: PriceSuggestion; onClose: () => void; onDecided: () => void }) {
  const { t } = useText();
  const { busy, failure, run } = useAction();
  const decide = (decision: 'accept' | 'refuse') =>
    void run(async () => {
      try {
        await api.decidePrice(one.id, { decision });
      } catch (error) {
        if (asFailure(error).reason === 'decided') {
          onDecided();
          return;
        }
        throw error;
      }
      say(decision === 'accept' ? fill(t.prices.acceptedToast, { name: one.productName, price: formatShillings(one.newPrice) }) : fill(t.prices.refusedToast, { name: one.productName }));
      onDecided();
    });
  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={one.productName}
      intro={`${one.oldPrice !== null ? fill(t.prices.was, { price: formatShillings(one.oldPrice) }) : t.prices.wasNone}. ${fill(t.prices.by, { name: one.suggestedBy })}`}
      actions={
        <>
          <Button variant="primary" wide disabled={busy} onClick={() => decide('accept')}>
            {`${t.prices.accept} ${formatShillings(one.newPrice)}`}
          </Button>
          <Button variant="secondary" wide disabled={busy} onClick={() => decide('refuse')}>
            {t.prices.refuse}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      {farOff(one) && <Notice tone="attention" title={fill(t.prices.farOff, { name: one.productName })} />}
    </Sheet>
  );
}

type StepKey = 'shelves' | 'prices' | 'staff' | 'practice' | 'stock';

function Switch({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const { refresh } = useSession();
  const shell = shellOf(me, current);
  const [list, setList] = useState<SwitchList | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [counting, setCounting] = useState(false);
  const [asking, setAsking] = useState(false);
  const start = useAction();

  useEffect(() => {
    api
      .switchList()
      .then(setList)
      .catch((error: unknown) => setFailure(asFailure(error)));
  }, []);

  const steps: { key: StepKey; title: string; detail: string; done: boolean; icon: ReactNode; go: () => void }[] = list
    ? [
        {
          key: 'shelves',
          title: t.switchList.shelves,
          detail: fill(t.switchList.shelvesDetail, { checked: formatShillings(list.shelvesChecked.checked), total: formatShillings(list.shelvesChecked.total) }),
          done: list.shelvesChecked.done,
          icon: <ScanBarcode size={24} aria-hidden />,
          go: () => void navigate('/shelf-check'),
        },
        {
          key: 'prices',
          title: t.switchList.prices,
          detail: list.pricesAccepted.waiting ? fill(t.switchList.pricesWaiting, { count: list.pricesAccepted.waiting }) : t.switchList.pricesDone,
          done: list.pricesAccepted.done,
          icon: <Tag size={24} aria-hidden />,
          go: () => void navigate('/shelf-check/prices'),
        },
        {
          key: 'staff',
          title: t.switchList.staff,
          detail: fill(t.switchList.staffDetail, { signedIn: list.staffSignedIn.signedIn, total: list.staffSignedIn.total }),
          done: list.staffSignedIn.done,
          icon: <Users size={24} aria-hidden />,
          go: () => void navigate('/people'),
        },
        {
          key: 'practice',
          title: t.switchList.practice,
          detail: t.switchList.practiceDetail,
          done: list.practiceSaleMade.done,
          icon: <Store size={24} aria-hidden />,
          go: () => void navigate('/sell?practice=1'),
        },
        { key: 'stock', title: t.switchList.stock, detail: t.switchList.stockDetail, done: list.stockCounted.done, icon: <Package size={24} aria-hidden />, go: () => setCounting(true) },
      ]
    : [];
  const doneCount = steps.filter((one) => one.done).length;
  const ready = list !== null && doneCount === 5;
  const firstOpen = steps.find((one) => !one.done);
  const live = list?.isLive || current.isLive;

  const go = () =>
    void start.run(async () => {
      await api.startSelling();
      setAsking(false);
      say(t.switchList.liveToast);
      setList(await api.switchList());
      await refresh();
    });

  const actions = live ? undefined : (
    <>
      {firstOpen && (
        <Button variant="primary" onClick={firstOpen.go}>
          {firstOpen.key === 'stock' ? t.switchList.countNow : firstOpen.title}
        </Button>
      )}
      <Button variant={ready ? 'primary' : 'secondary'} disabled={!ready} onClick={() => setAsking(true)}>
        {t.switchList.startSelling}
      </Button>
    </>
  );

  return (
    <AppScreen title={t.switchList.title} back="/shelf-check" aside={list ? fill(t.switchList.progress, { done: doneCount }) : undefined} actions={actions} {...shell}>
      {failure && (failure.code === 'offline' ? <Notice tone="attention" title={t.errors.offline.title} detail={t.switchList.needsInternet} /> : <ErrorNotice failure={failure} />)}
      {live && <Notice tone="paid" icon={<CircleCheck size={24} aria-hidden />} title={t.switchList.liveTitle} detail={t.switchList.liveDetail} />}
      {list && <p className="type-body text-muted-foreground lg:hidden">{fill(t.switchList.progress, { done: doneCount })}</p>}
      {steps.length > 0 && (
        <CardList label={t.switchList.title}>
          {steps.map((one) => (
            <CardRow
              key={one.key}
              icon={one.done ? <CircleCheck size={24} aria-hidden /> : one.icon}
              title={one.title}
              detail={one.detail}
              end={one.done ? <RowAction>{t.switchList.doneWord}</RowAction> : <><RowAction>{t.switchList.startWord}</RowAction><RowArrow /></>}
              onClick={one.done ? undefined : one.go}
            />
          ))}
        </CardList>
      )}
      {list && <p className="type-small text-muted-foreground">{t.switchList.note}</p>}
      <CountStart open={counting} onClose={() => setCounting(false)} categoryId={null} />
      <Sheet
        open={asking}
        onOpenChange={(next) => !next && setAsking(false)}
        title={t.switchList.startTitle}
        intro={t.switchList.startIntro}
        actions={
          <>
            <Button variant="primary" wide disabled={start.busy} onClick={go}>
              {t.switchList.startConfirm}
            </Button>
            <Button variant="quiet" wide onClick={() => setAsking(false)}>
              {t.common.cancel}
            </Button>
          </>
        }
      >
        <ErrorNotice failure={start.failure} />
      </Sheet>
    </AppScreen>
  );
}
