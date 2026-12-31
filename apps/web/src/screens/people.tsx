import { can, canAttach, type CurrentBusiness, type Me, type Member, type Role } from '@jumlisha/shared';
import { CircleCheck, Lock, TriangleAlert, User, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button, TextButton } from '../ui/button';
import { cn } from '../ui/cn';
import { Sheet } from '../ui/dialog';
import { PasswordField, TextField } from '../ui/field';
import { Badge, Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, SectionTitle, initialsOf } from '../ui/screen';
import { SwitchRow } from '../ui/switch';
import { clock, fill, useText } from '../ui/text';
import { say, sayWithUndo } from '../ui/toast';
import { api, asFailure, type ApiFailure } from './api';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, SHOWN_ROLES, rightsLost, rolesText, useAction } from './parts';
import { SignedIn } from './home';
import { shellOf } from './product-parts';
import { dateText } from './stock-parts';

/** A4: screens 8.1 to 8.7 on a phone and 8.10 on a laptop. */
export function PeopleScreen() {
  return (
    <SignedIn>
      {(me, current) => (can(current.roles, 'invite_cashier_or_stock_keeper') ? <People me={me} current={current} /> : <NotAllowed me={me} current={current} />)}
    </SignedIn>
  );
}

/** The people list, kept fresh for the other screens of A4. */
export function useMembers() {
  const [members, setMembers] = useState<Member[] | undefined>(undefined);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const load = useCallback(async () => {
    try {
      setMembers((await api.people()).filter((member) => member.status !== 'removed'));
      setFailure(null);
    } catch (error) {
      setFailure(asFailure(error));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { members, failure, load };
}

function nameOf(member: Member): string {
  return member.fullName ?? member.contact;
}

type Open =
  | { kind: 'add' }
  | { kind: 'detach'; role: Role }
  | { kind: 'remove' }
  | { kind: 'confirm' }
  | null;

function People({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { members, failure, load } = useMembers();
  const [open, setOpen] = useState<Open>(null);
  const selectedId = params.get('person');
  const selected = members?.find((member) => member.id === selectedId) ?? null;
  const choose = (id: string | null) => setParams(id ? { person: id } : {}, { replace: false });
  const shared = { me, current, reload: load, setOpen };

  const count = members ? (members.length === 1 ? t.people.countOne : fill(t.people.count, { count: members.length })) : undefined;
  const actions = (
    <>
      <Button variant="primary" onClick={() => setOpen({ kind: 'add' })}>
        {t.people.add}
      </Button>
      {can(current.roles, 'invite_anyone') && (
        <Button variant="secondary" onClick={() => setParams({ helper: '1' })}>
          {t.helper.invite}
        </Button>
      )}
      {can(current.roles, 'invite_cashier_or_stock_keeper') && (
        <Button variant="secondary" onClick={() => void navigate('/roles')}>
          {t.people.seeRoles}
        </Button>
      )}
    </>
  );

  const list = (
    <>
      {failure && !members && (
        <>
          <ErrorNotice failure={failure} />
          <Button variant="secondary" onClick={() => void load()}>
            {t.common.tryAgain}
          </Button>
        </>
      )}
      {members && members.length <= 1 && <p className="type-body text-muted-foreground">{t.people.empty}</p>}
      {members && (
        <>
          <ul aria-label={t.people.title} className="flex flex-col gap-8 lg:hidden">
            {members.map((member) => (
              <li key={member.id}>
                <button type="button" onClick={() => choose(member.id)} className="shape flex w-full items-center gap-12 bg-card py-12 pr-16 pl-12 text-left active:bg-muted">
                  <span className="shape type-card flex size-48 shrink-0 items-center justify-center bg-muted text-foreground">{initialsOf(member.fullName, '@')}</span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="type-strong break-words text-foreground">{nameOf(member)}</span>
                    <span className="type-small text-muted-foreground">
                      {member.endsAt ? `${rolesText(t, member.roles)}. ${fill(t.helper.endsOn, { date: dateText(member.endsAt, language) })}` : rolesText(t, member.roles)}
                    </span>
                  </span>
                  <StatusBadge member={member} />
                </button>
              </li>
            ))}
          </ul>
          <table className="shape hidden w-full overflow-hidden bg-card text-left lg:table">
            <thead>
              <tr className="type-small text-muted-foreground">
                <th className="px-20 py-12 font-normal">{t.people.columnPerson}</th>
                <th className="px-20 py-12 font-normal">{t.people.columnRoles}</th>
                <th className="px-20 py-12 font-normal">{t.people.columnStatus}</th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => {
                const on = member.id === selectedId;
                return (
                  <tr
                    key={member.id}
                    onClick={() => choose(member.id)}
                    aria-selected={on}
                    className={cn('h-row cursor-pointer border-t border-border', on ? 'bg-accent text-on-selected' : 'text-foreground')}
                  >
                    <td className="type-strong px-20">
                      <button type="button" onClick={() => choose(member.id)} className="text-left">
                        {nameOf(member)}
                      </button>
                    </td>
                    <td className="type-body px-20">{rolesText(t, member.roles)}</td>
                    <td className="type-small px-20">
                      <StatusBadge member={member} quiet={!on} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="type-small hidden text-muted-foreground lg:block">{t.people.footNote}</p>
        </>
      )}
    </>
  );

  return (
    <>
      {selected ? (
        <div className="lg:hidden">
          <AppScreen title={nameOf(selected)} back="/people" {...shellOf(me, current)}>
            <Person member={selected} {...shared} />
          </AppScreen>
        </div>
      ) : null}
      <div className={cn(selected && 'hidden lg:block')}>
        <AppScreen
          title={t.people.title}
          back="/"
          aside={count}
          actions={actions}
          {...shellOf(me, current)}
          panel={
            <div className="flex flex-1 flex-col gap-16 p-24">
              {selected ? (
                <>
                  <h2 className="type-section text-foreground">{nameOf(selected)}</h2>
                  <Person member={selected} {...shared} />
                </>
              ) : (
                <p className="type-body text-muted-foreground">{t.people.chooseSomeone}</p>
              )}
            </div>
          }
        >
          {list}
        </AppScreen>
      </div>
      <AddPerson open={open?.kind === 'add'} onClose={() => setOpen(null)} current={current} reload={load} />
      {can(current.roles, 'invite_anyone') && <InviteHelper open={params.get('helper') === '1'} onClose={() => setParams({}, { replace: true })} reload={load} />}
      {selected && open?.kind === 'detach' && <Detach member={selected} role={open.role} onClose={() => setOpen(null)} reload={load} />}
      {selected && open?.kind === 'remove' && <Remove member={selected} current={current} onClose={() => setOpen(null)} reload={load} onRemoved={() => choose(null)} />}
      {selected && open?.kind === 'confirm' && <Confirm member={selected} onClose={() => setOpen(null)} reload={load} />}
    </>
  );
}

function StatusBadge({ member }: { member: Member; quiet?: boolean }) {
  const { t } = useText();
  if (member.status === 'invited') return <Badge>{t.people.invited}</Badge>;
  if (member.status === 'waiting') return <Badge tone="attention">{t.people.waiting}</Badge>;
  return member.isYou ? <Badge>{t.common.you}</Badge> : null;
}

interface PersonProps {
  member: Member;
  me: Me;
  current: CurrentBusiness;
  reload: () => Promise<void>;
  setOpen: (open: Open) => void;
}

/** Screen 8.4, and the side panel of 8.10. Attaching works at once, with Undo for 6 seconds. */
function Person({ member, current, reload, setOpen }: PersonProps) {
  const { t } = useText();
  const { busy, failure, run } = useAction();
  const name = nameOf(member);
  const mine = current.roles;
  const invited = member.status === 'invited';
  const isOwner = mine.includes('owner');
  const notAttached = SHOWN_ROLES.filter((role) => !member.roles.includes(role) && canAttach(mine, role));

  const attach = (role: Role) =>
    void run(async () => {
      const before = member.roles;
      await api.changeRoles(member.id, [...before, role]);
      await reload();
      sayWithUndo(fill(t.people.attachedToast, { role: t.roleNames[role], name }), t.common.undo, () => {
        void api
          .changeRoles(member.id, before)
          .then(reload)
          .then(() => say(t.people.undone))
          .catch((error: unknown) => say(t.errors[asFailure(error).code].title));
      });
    });

  return (
    <div className="flex flex-col gap-16">
      <p className="type-body text-muted-foreground">{member.contact}</p>
      <ErrorNotice failure={failure} />
      {member.status === 'waiting' && (
        <>
          <Notice tone="attention" title={t.people.waiting} detail={rolesText(t, member.roles)} icon={<TriangleAlert size={24} aria-hidden />} />
          {isOwner && (
            <Button variant="primary" wide onClick={() => setOpen({ kind: 'confirm' })}>
              {t.people.confirmOpen}
            </Button>
          )}
        </>
      )}
      <SectionTitle>{t.people.attachedRoles}</SectionTitle>
      {member.roles.length === 0 ? (
        <Notice title={t.people.noRoleTitle} detail={fill(t.people.noRoleDetail, { name })} icon={<User size={24} aria-hidden />} />
      ) : (
        <CardList label={t.people.attachedRoles}>
          {member.roles.map((role) => (
            <CardRow
              key={role}
              title={t.roleNames[role]}
              detail={t.roleSummaries[role]}
              end={
                canAttach(mine, role) && !invited ? (
                  <TextButton onClick={() => setOpen({ kind: 'detach', role })} aria-label={`${t.people.detach} ${t.roleNames[role]}`}>
                    {t.people.detach}
                  </TextButton>
                ) : undefined
              }
            />
          ))}
        </CardList>
      )}
      {!invited && notAttached.length > 0 && (
        <>
          <SectionTitle>{t.people.notAttached}</SectionTitle>
          <CardList label={t.people.notAttached}>
            {notAttached.map((role) => (
              <CardRow
                key={role}
                title={t.roleNames[role]}
                detail={t.roleSummaries[role]}
                end={
                  <TextButton disabled={busy} onClick={() => attach(role)} aria-label={`${t.people.attach} ${t.roleNames[role]}`}>
                    {t.people.attach}
                  </TextButton>
                }
              />
            ))}
          </CardList>
        </>
      )}
      {!member.isYou && !invited && member.roles.every((role) => canAttach(mine, role)) && (
        <Button variant="danger" wide className="mt-16" onClick={() => setOpen({ kind: 'remove' })}>
          {fill(t.people.remove, { name: member.fullName?.split(' ')[0] ?? name })}
        </Button>
      )}
    </div>
  );
}

/** Screen 8.6. Asks first and names what is lost. */
function Detach({ member, role, onClose, reload }: { member: Member; role: Role; onClose: () => void; reload: () => Promise<void> }) {
  const { t } = useText();
  const { busy, failure, run } = useAction();
  const name = member.fullName?.split(' ')[0] ?? member.contact;
  const last = member.roles.length === 1;
  const lost = rightsLost(member.roles, role);
  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={fill(t.people.detachTitle, { role: t.roleNames[role].toLowerCase() })}
      intro={fill(t.people.detachIntro, { name })}
      actions={
        <>
          <Button
            variant="danger"
            wide
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api.changeRoles(
                  member.id,
                  member.roles.filter((other) => other !== role),
                );
                await reload();
                say(last ? fill(t.people.removedToast, { name }) : fill(t.people.detachedToast, { role: t.roleNames[role] }));
                onClose();
              })
            }
          >
            {fill(t.people.detachConfirm, { role: t.roleNames[role].toLowerCase() })}
          </Button>
          <Button variant="secondary" wide onClick={onClose}>
            {t.people.keep}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      {lost.length > 0 && (
        <CardList>
          {lost.map((right) => (
            <CardRow key={right} title={t.rights[right]} />
          ))}
        </CardList>
      )}
      <p className="type-small text-muted-foreground">{last ? fill(t.people.detachLastNote, { name }) : t.people.detachNote}</p>
    </Sheet>
  );
}

/** "Remove Baraka" on 8.4. The person and their record stay; their sign-in to this business ends. */
function Remove({ member, current, onClose, reload, onRemoved }: { member: Member; current: CurrentBusiness; onClose: () => void; reload: () => Promise<void>; onRemoved: () => void }) {
  const { t } = useText();
  const { busy, failure, run } = useAction();
  const name = member.fullName?.split(' ')[0] ?? member.contact;
  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={fill(t.people.removeTitle, { name })}
      intro={fill(t.people.removeIntro, { name, business: current.name })}
      actions={
        <>
          <Button
            variant="danger"
            wide
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api.changeRoles(member.id, []);
                await reload();
                say(fill(t.people.removedToast, { name }));
                onClose();
                onRemoved();
              })
            }
          >
            {fill(t.people.remove, { name })}
          </Button>
          <Button variant="secondary" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
    </Sheet>
  );
}

/** Screen 8.3. An owner confirms a waiting manager or owner with their own password, never a PIN. */
function Confirm({ member, onClose, reload }: { member: Member; onClose: () => void; reload: () => Promise<void> }) {
  const { t } = useText();
  const [password, setPassword] = useState('');
  const { busy, failure, run } = useAction();
  const name = member.fullName?.split(' ')[0] ?? member.contact;
  const powerful: Role[] = member.roles.filter((role) => role === 'manager' || role === 'owner');
  const roleName = rolesText(t, powerful).toLowerCase();
  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={fill(t.people.confirmTitle, { role: roleName })}
      intro={fill(t.people.confirmIntro, { name })}
      actions={
        <>
          <Button
            variant="primary"
            wide
            disabled={busy || !password}
            onClick={() =>
              void run(async () => {
                await api.confirmMember(member.id, { password });
                await reload();
                say(fill(t.people.confirmedToast, { name, role: roleName }));
                onClose();
              })
            }
          >
            {t.people.confirmButton}
          </Button>
          <Button
            variant="secondary"
            wide
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api.changeRoles(
                  member.id,
                  member.roles.filter((role) => !powerful.includes(role)),
                );
                await reload();
                say(fill(t.people.refusedToast, { name }));
                onClose();
              })
            }
          >
            {t.people.refuse}
          </Button>
        </>
      }
    >
      <Notice tone="attention" title={t.people.confirmWarnTitle} detail={fill(t.people.confirmWarnDetail, { name })} />
      <ErrorNotice failure={failure} />
      <PasswordField
        label={t.fields.password}
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        invalid={failure?.code === 'wrong_sign_in'}
      />
    </Sheet>
  );
}

/** Screen 8.2. The person chooses their own password; nobody else ever knows it. */
function AddPerson({ open, onClose, current, reload }: { open: boolean; onClose: () => void; current: CurrentBusiness; reload: () => Promise<void> }) {
  const { t } = useText();
  const [contact, setContact] = useState('');
  const [roles, setRoles] = useState<Role[]>([]);
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.trim());
  const shown = SHOWN_ROLES.filter((role) => canAttach(current.roles, role));

  const close = () => {
    setContact('');
    setRoles([]);
    setTried(false);
    onClose();
  };
  const send = () => {
    setTried(true);
    if (!email || busy) return;
    void run(async () => {
      const sent = await api.invite({ contact: contact.trim(), roles });
      await reload();
      say(fill(t.people.sentToast, { time: clock(sent.expiresAt) }));
      close();
    });
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t.people.inviteTitle}
      actions={
        <>
          <Button variant="primary" wide disabled={busy} onClick={send}>
            {t.people.send}
          </Button>
          <Button variant="quiet" wide onClick={close}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField
        label={t.people.contact}
        autoComplete="off"
        autoCapitalize="none"
        inputMode="email"
        value={contact}
        onChange={(event) => setContact(event.target.value)}
        hint={t.people.contactHint}
        error={tried && !email ? t.people.contactWrong : undefined}
      />
      <div className="flex flex-col gap-4">
        <p className="type-label-small text-foreground">{t.people.rolesOptional}</p>
        <ul className="shape flex flex-col overflow-hidden bg-card [&>li+li]:border-t [&>li+li]:border-border">
          {shown.map((role) => (
            <li key={role}>
              <SwitchRow
                label={t.roleNames[role]}
                detail={t.roleSummaries[role]}
                checked={roles.includes(role)}
                onChange={(on) => setRoles(on ? [...roles, role] : roles.filter((other) => other !== role))}
              />
            </li>
          ))}
        </ul>
      </div>
      <p className="type-small text-muted-foreground">{t.people.inviteNote}</p>
    </Sheet>
  );
}

/** Screen 11.13: an onboarding helper, with the day their access ends. Owner only; the server checks it too. */
function InviteHelper({ open, onClose, reload }: { open: boolean; onClose: () => void; reload: () => Promise<void> }) {
  const { t } = useText();
  const [contact, setContact] = useState('');
  const [ends, setEnds] = useState(() => dayInput(Date.now() + 9 * 86_400_000));
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.trim());
  // The end of the chosen day, in this device's time.
  const endsAt = /^\d{4}-\d{2}-\d{2}$/.test(ends) ? new Date(`${ends}T23:59:59`) : null;
  const endsWrong = !endsAt || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= Date.now();

  const close = () => {
    setContact('');
    setTried(false);
    onClose();
  };
  const send = () => {
    setTried(true);
    if (!email || endsWrong || busy) return;
    void run(async () => {
      const sent = await api.invite({ contact: contact.trim(), roles: ['onboarding_helper'], endsAt: endsAt!.toISOString() });
      await reload();
      say(fill(t.people.sentToast, { time: clock(sent.expiresAt) }));
      close();
    });
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t.helper.title}
      actions={
        <>
          <Button variant="primary" wide disabled={busy} onClick={send}>
            {t.people.send}
          </Button>
          <Button variant="quiet" wide onClick={close}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField
        label={t.people.contact}
        autoComplete="off"
        autoCapitalize="none"
        inputMode="email"
        value={contact}
        onChange={(event) => setContact(event.target.value)}
        hint={t.people.contactHint}
        error={tried && !email ? t.people.contactWrong : undefined}
      />
      <CardList>
        <CardRow icon={<Users size={24} aria-hidden />} title={t.helper.role} detail={t.roleNames.onboarding_helper} />
        <CardRow icon={<CircleCheck size={24} aria-hidden />} title={t.helper.can} detail={t.helper.canDetail} />
        <CardRow icon={<Lock size={24} aria-hidden />} title={t.helper.cannot} detail={t.helper.cannotDetail} />
      </CardList>
      <TextField
        label={t.helper.ends}
        type="date"
        min={dayInput(Date.now() + 86_400_000)}
        value={ends}
        onChange={(event) => setEnds(event.target.value)}
        hint={t.helper.endsHint}
        error={tried && endsWrong ? t.helper.endsWrong : undefined}
      />
      <p className="type-small text-muted-foreground">{t.people.inviteNote}</p>
    </Sheet>
  );
}

/** A day as the date field wants it: 2027-01-09, in this device's time. */
function dayInput(ms: number): string {
  const at = new Date(ms);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}
