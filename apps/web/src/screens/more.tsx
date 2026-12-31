import { can, EXPORT_FILES, type BusinessDetails, type ExportFile, type CurrentBusiness, type DeviceRow, type HowItLooks, type Me } from '@jumlisha/shared';
import { Download, Lock, LogOut, MonitorSmartphone, Store, SunMoon, UserRound, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { Chips } from '../ui/chips';
import { Sheet } from '../ui/dialog';
import { TextField } from '../ui/field';
import { Badge, Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, RowArrow, SectionTitle } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { currentLook, keepLook } from '../ui/theme';
import { say } from '../ui/toast';
import { useOnline } from '../offline/server';
import { api, asFailure } from './api';
import { shopDate, shopDayTime, useLate } from './day-parts';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, useAction } from './parts';
import { shellOf } from './product-parts';
import { useSession } from './session';

/** A6: /more, screen 9.5. Everyone has it for "How it looks"; the owner looks after the business here. */
export function MoreScreen() {
  return <SignedIn>{(me, current) => <More me={me} current={current} />}</SignedIn>;
}

function More({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const { lock, signOut } = useSession();
  const [leaving, setLeaving] = useState(false);
  const isOwner = can(current.roles, 'run_business');
  const mayInvite = can(current.roles, 'invite_cashier_or_stock_keeper');
  const mayTill = can(current.roles, 'set_up_till');
  return (
    <AppScreen title={t.more.title} bar {...shellOf(me, current)}>
      <div className="flex w-full flex-col gap-16 lg:max-w-[560px]">
        <CardList>
          {mayInvite && <CardRow icon={<Users size={24} aria-hidden />} title={t.people.title} detail={t.more.peopleDetail} end={<RowArrow />} onClick={() => void navigate('/people')} />}
          {isOwner && <CardRow icon={<Store size={24} aria-hidden />} title={t.more.business} detail={t.more.businessDetail} end={<RowArrow />} onClick={() => void navigate('/more/business')} />}
          {mayTill && <CardRow icon={<MonitorSmartphone size={24} aria-hidden />} title={t.more.devices} detail={t.more.devicesDetail} end={<RowArrow />} onClick={() => void navigate('/more/devices')} />}
          {isOwner && <CardRow icon={<Download size={24} aria-hidden />} title={t.more.download} detail={t.more.downloadDetail} end={<RowArrow />} onClick={() => void navigate('/more/download')} />}
          <CardRow icon={<SunMoon size={24} aria-hidden />} title={t.more.look} detail={t.more.lookDetail} end={<RowArrow />} onClick={() => void navigate('/more/look')} />
          <CardRow icon={<UserRound size={24} aria-hidden />} title={t.more.signIn} detail={t.more.signInDetail} end={<RowArrow />} onClick={() => void navigate('/settings')} />
        </CardList>
        <SectionTitle>{t.more.lockOrOut}</SectionTitle>
        <div className="flex flex-col gap-12 md:flex-row">
          <Button
            variant="secondary"
            onClick={() => {
              lock('/more');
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
            <LogOut size={20} aria-hidden />
            {t.common.signOut}
          </Button>
        </div>
      </div>
    </AppScreen>
  );
}

function OwnerOnly({ children }: { children: (me: Me, current: CurrentBusiness) => React.ReactNode }) {
  return <SignedIn>{(me, current) => (can(current.roles, 'run_business') ? children(me, current) : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

// ---- Business details (9.6) ----

export function BusinessScreen() {
  return <OwnerOnly>{(me, current) => <Business me={me} current={current} />}</OwnerOnly>;
}

const EMPTY: Record<keyof BusinessDetails, string> = { name: '', phone: '', address: '', taxNumber: '', slipFooter: '' };

function Business({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const { refresh } = useSession();
  const [typed, setTyped] = useState<Record<keyof BusinessDetails, string> | null>(null);
  const [tried, setTried] = useState(false);
  const read = useAction();
  const save = useAction();
  const late = useLate(typed === null && !read.failure);

  useEffect(() => {
    void read.run(async () => {
      const kept = await api.business();
      setTyped({ name: kept.name, phone: kept.phone ?? '', address: kept.address ?? '', taxNumber: kept.taxNumber ?? '', slipFooter: kept.slipFooter ?? '' });
    });
  }, []);

  const value = typed ?? EMPTY;
  const set = (key: keyof BusinessDetails) => (event: React.ChangeEvent<HTMLInputElement>) => setTyped({ ...value, [key]: event.target.value });
  const noName = !value.name.trim();
  const submit = () => {
    setTried(true);
    if (noName || save.busy || !typed) return;
    const optional = (text: string) => text.trim() || null;
    void save.run(async () => {
      await api.changeBusiness({ name: value.name.trim(), phone: optional(value.phone), address: optional(value.address), taxNumber: optional(value.taxNumber), slipFooter: optional(value.slipFooter) });
      say(t.businessDetails.saved);
      // The name shows on every screen and slip.
      await refresh();
    });
  };

  return (
    <AppScreen
      title={t.businessDetails.title}
      back="/more"
      {...shellOf(me, current)}
      actions={
        <Button variant="primary" type="submit" form="business" disabled={save.busy || !typed}>
          {t.common.save}
        </Button>
      }
    >
      <form
        id="business"
        noValidate
        className="flex w-full flex-col gap-16 lg:max-w-[480px]"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {read.failure && <ErrorNotice failure={read.failure} />}
        {save.failure && <ErrorNotice failure={save.failure} />}
        {typed === null && !read.failure && late && <p className="type-body text-muted-foreground">{t.common.loadingSlow}</p>}
        <TextField label={t.businessDetails.name} value={value.name} maxLength={120} disabled={!typed} onChange={set('name')} error={tried && noName ? t.businessDetails.nameNeeded : undefined} />
        <TextField label={t.businessDetails.phone} value={value.phone} inputMode="tel" disabled={!typed} onChange={set('phone')} />
        <TextField label={t.businessDetails.address} value={value.address} maxLength={200} disabled={!typed} onChange={set('address')} />
        <TextField label={t.businessDetails.tin} hint={t.businessDetails.tinHint} value={value.taxNumber} inputMode="numeric" disabled={!typed} onChange={set('taxNumber')} />
        <TextField label={t.businessDetails.footer} hint={t.businessDetails.footerHint} value={value.slipFooter} maxLength={200} disabled={!typed} onChange={set('slipFooter')} />
      </form>
    </AppScreen>
  );
}

// ---- Tills and devices (9.7) ----

/** Owner and managers: both make tills here. Only the owner removes a device. */
export function DevicesScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'set_up_till') ? <Devices me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

function Devices({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t, language } = useText();
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [removing, setRemoving] = useState<DeviceRow | null>(null);
  const [making, setMaking] = useState<DeviceRow | null>(null);
  const [tillName, setTillName] = useState('');
  const isOwner = can(current.roles, 'run_business');
  const make = useAction();
  // Its till's shifts not closed yet: the owner confirms, then counts and closes them here.
  const [openShifts, setOpenShifts] = useState<string[] | null>(null);
  const [stranded, setStranded] = useState<{ name: string; shiftIds: string[] } | null>(null);
  const navigate = useNavigate();
  const read = useAction();
  const remove = useAction();
  const late = useLate(devices === null && !read.failure);
  const load = () => void read.run(async () => setDevices(await api.devices()));
  useEffect(load, []);
  const nameOf = (device: DeviceRow) => device.name || (device.tillNumber !== null ? fill(t.devices.tillName, { n: device.tillNumber }) : t.devices.noTill);

  return (
    <AppScreen title={t.devices.title} back="/more" {...shellOf(me, current)}>
      <div className="flex w-full flex-col gap-16 lg:max-w-[560px]">
        {read.failure && (
          <>
            <ErrorNotice failure={read.failure} />
            <Button variant="secondary" className="self-start" onClick={load}>
              {t.common.retry}
            </Button>
          </>
        )}
        {devices === null && !read.failure && late && <p className="type-body text-muted-foreground">{t.common.loadingSlow}</p>}
        {stranded && (
          <div className="flex flex-col gap-12">
            <Notice tone="attention" title={fill(t.devices.strandedTitle, { name: stranded.name })} detail={t.devices.strandedDetail} />
            {stranded.shiftIds.map((shiftId, i) => (
              <Button key={shiftId} variant="primary" className="self-start" onClick={() => void navigate(`/today/till/${shiftId}`, { state: { name: stranded.name } })}>
                {stranded.shiftIds.length === 1 ? t.devices.strandedButton : fill(t.devices.strandedButtonN, { n: i + 1 })}
              </Button>
            ))}
          </div>
        )}
        {devices && devices.length === 0 && <p className="type-body text-muted-foreground">{t.devices.none}</p>}
        {devices && devices.length > 0 && (
          <CardList label={t.devices.title}>
            {devices.map((device) => (
              <CardRow
                key={device.id}
                icon={<MonitorSmartphone size={24} aria-hidden />}
                title={[nameOf(device), device.name && device.tillNumber !== null ? fill(t.devices.tillName, { n: device.tillNumber }) : ''].filter(Boolean).join(', ')}
                detail={
                  <>
                    <span className="block">{device.system ?? t.devices.systemUnknown}</span>
                    {device.tillSince && <span className="block">{fill(t.devices.tillSince, { time: shopDayTime(device.tillSince, language) })}</span>}
                    <span className="block">{`${fill(t.devices.seen, { time: shopDayTime(device.lastSeen, language) })}. ${device.lastSaleAt ? fill(t.devices.lastSale, { time: shopDayTime(device.lastSaleAt, language) }) : t.devices.noSale}.`}</span>
                  </>
                }
                end={
                  <div className="flex flex-wrap items-center justify-end gap-8">
                    {device.tillNumber === null && (
                      <Button
                        variant="secondary"
                        className="px-12"
                        onClick={() => {
                          setTillName('');
                          make.setFailure(null);
                          setMaking(device);
                        }}
                      >
                        {t.devices.makeTill}
                      </Button>
                    )}
                    {device.isThisDevice ? (
                      <Badge tone="paid">{t.devices.thisDevice}</Badge>
                    ) : (
                      isOwner && (
                        <Button variant="quiet" className="px-8 text-problem-text" onClick={() => setRemoving(device)}>
                          {t.devices.remove}
                        </Button>
                      )
                    )}
                  </div>
                }
              />
            ))}
          </CardList>
        )}
      </div>
      <Sheet
        open={making !== null}
        onOpenChange={(next) => {
          if (!next) setMaking(null);
        }}
        title={making ? fill(t.devices.makeTitle, { name: nameOf(making) }) : ''}
        intro={t.devices.makeIntro}
        actions={
          <>
            <Button
              variant="primary"
              wide
              disabled={make.busy}
              onClick={() =>
                making &&
                void make.run(async () => {
                  const till = await api.makeTill(making.id, tillName.trim() || undefined);
                  setMaking(null);
                  say(fill(t.devices.made, { n: till.number }));
                  load();
                })
              }
            >
              {t.devices.makeTill}
            </Button>
            <Button variant="secondary" wide onClick={() => setMaking(null)}>
              {t.devices.keep}
            </Button>
          </>
        }
      >
        {make.failure && <ErrorNotice failure={make.failure} />}
        <TextField label={t.till.name} hint={t.till.nameHint} value={tillName} maxLength={60} onChange={(event) => setTillName(event.target.value)} />
      </Sheet>
      <Sheet
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) {
            setRemoving(null);
            setOpenShifts(null);
            remove.setFailure(null);
          }
        }}
        title={removing ? fill(t.devices.askTitle, { name: nameOf(removing) }) : ''}
        intro={t.devices.askIntro}
        actions={
          <>
            <Button
              variant="danger"
              wide
              disabled={remove.busy}
              onClick={() =>
                removing &&
                void remove.run(async () => {
                  try {
                    await api.removeDevice(removing.id, openShifts !== null);
                  } catch (error) {
                    const failure = asFailure(error);
                    if (failure.status === 409 && failure.reason === 'open_shift') {
                      setOpenShifts(failure.shiftIds ?? []);
                      return;
                    }
                    throw error;
                  }
                  say(fill(t.devices.removed, { name: nameOf(removing) }));
                  setDevices((now) => (now ?? []).filter((one) => one.id !== removing.id));
                  if (openShifts?.length) setStranded({ name: nameOf(removing), shiftIds: openShifts });
                  setRemoving(null);
                  setOpenShifts(null);
                })
              }
            >
              {openShifts !== null ? t.devices.removeAnyway : t.devices.remove}
            </Button>
            <Button
              variant="secondary"
              wide
              onClick={() => {
                setRemoving(null);
                setOpenShifts(null);
              }}
            >
              {t.devices.keep}
            </Button>
          </>
        }
      >
        <ErrorNotice failure={remove.failure} />
        {openShifts !== null && <Notice tone="problem" title={t.devices.openShiftTitle} detail={t.devices.openShiftDetail} />}
        <Notice tone="attention" title={t.devices.lostTitle} detail={t.devices.lostDetail} />
        {removing?.lastSaleAt && <p className="type-small text-muted-foreground">{fill(t.devices.lastSale, { time: shopDayTime(removing.lastSaleAt, language) })}</p>}
      </Sheet>
    </AppScreen>
  );
}

// ---- Download (9.8) ----

export function DownloadScreen() {
  return <OwnerOnly>{(me, current) => <DownloadView me={me} current={current} />}</OwnerOnly>;
}

/** Products, stock and people are always whole; the other files can be limited to a period. */
const WHOLE_FILES: readonly ExportFile[] = ['products', 'stock', 'people'];

function DownloadView({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const online = useOnline() === 'online';
  const [period, setPeriod] = useState<'month' | 'year' | 'all'>('month');
  const today = shopDate(new Date());
  const range = period === 'all' ? undefined : { from: period === 'month' ? `${today.slice(0, 7)}-01` : `${today.slice(0, 4)}-01-01`, to: today };
  return (
    <AppScreen title={t.download.title} back="/more" {...shellOf(me, current)}>
      <div className="flex w-full flex-col gap-16 lg:max-w-[560px]">
        {!online && <Notice tone="attention" title={t.download.needsInternet} />}
        <Chips
          label={t.download.period}
          value={period}
          onChange={setPeriod}
          options={[
            { value: 'month', label: t.download.thisMonth },
            { value: 'year', label: t.download.thisYear },
            { value: 'all', label: t.download.everything },
          ]}
        />
        <CardList label={t.download.oneFile}>
          {EXPORT_FILES.map((file) => (
            <CardRow
              key={file}
              title={t.download.files[file].title}
              detail={t.download.files[file].detail}
              download={api.fileAddress(file, WHOLE_FILES.includes(file) ? undefined : range)}
              end={
                <>
                  <span className="type-strong shrink-0 text-foreground">{t.download.excel}</span>
                  <RowArrow />
                </>
              }
            />
          ))}
        </CardList>
        <CardList>
          <CardRow icon={<Download size={24} aria-hidden />} title={t.download.everything} detail={t.download.everythingDetail} />
        </CardList>
        <Button asChild variant="primary" className="self-start">
          {/* A plain link: the server sends the zip, records the download and never lets it be cached. */}
          <a href={api.everythingAddress} download>
            <Download size={20} aria-hidden />
            {t.download.button}
          </a>
        </Button>
        <p className="type-small text-muted-foreground">{t.download.note}</p>
      </div>
    </AppScreen>
  );
}

// ---- How it looks (10.1) ----

export function LookScreen() {
  return <SignedIn>{(me, current) => <Look me={me} current={current} />}</SignedIn>;
}

function Look({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t, language, setLanguage } = useText();
  const [look, setLook] = useState<HowItLooks>(() => currentLook(language));
  const change = (next: HowItLooks) => {
    setLook(next);
    keepLook(me.person.id, next);
    if (next.language !== language) setLanguage(next.language);
  };
  return (
    <AppScreen title={t.look.title} back="/more" {...shellOf(me, current)}>
      <div className="flex w-full flex-col gap-16 lg:max-w-[560px]">
        <SectionTitle>{t.look.language}</SectionTitle>
        <Chips
          label={t.look.language}
          value={look.language}
          onChange={(value) => change({ ...look, language: value })}
          options={[
            { value: 'en', label: t.look.english },
            { value: 'sw', label: t.look.kiswahili },
          ]}
        />
        <SectionTitle>{t.look.size}</SectionTitle>
        <Chips
          label={t.look.size}
          value={look.textSize}
          onChange={(value) => change({ ...look, textSize: value })}
          options={[
            { value: 'normal', label: t.look.normal },
            { value: 'large', label: t.look.large },
          ]}
        />
        <SectionTitle>{t.look.theme}</SectionTitle>
        <Chips
          label={t.look.theme}
          value={look.theme}
          onChange={(value) => change({ ...look, theme: value })}
          options={[
            { value: 'device', label: t.look.device },
            { value: 'light', label: t.look.light },
            { value: 'dark', label: t.look.dark },
          ]}
        />
        <p className="type-small text-muted-foreground">{t.look.note}</p>
      </div>
    </AppScreen>
  );
}
