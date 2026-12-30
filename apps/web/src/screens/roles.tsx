import { can, type CurrentBusiness, type Me, type Role, type RoleSetting } from '@jumlisha/shared';
import { Check, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button } from '../ui/button';
import { TextField } from '../ui/field';
import { AppScreen, CardList, CardRow, SectionTitle, initialsOf } from '../ui/screen';
import { useText } from '../ui/text';
import { say } from '../ui/toast';
import { api, asFailure, type ApiFailure } from './api';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, SHOWN_ROLES, rightsOf, useAction } from './parts';
import { useMembers } from './people';

/** Every right shown on 8.9; an owner has them all. */
const ALL_RIGHTS = rightsOf(['owner']);

/** A4: screens 8.8 and 8.9. Roles are ready-made; only the cashier's discount limit changes, by the owner. */
export function RolesScreen() {
  return (
    <SignedIn>
      {(me, current) => (can(current.roles, 'invite_cashier_or_stock_keeper') ? <Roles me={me} current={current} /> : <NotAllowed me={me} current={current} />)}
    </SignedIn>
  );
}

function Roles({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [settings, setSettings] = useState<RoleSetting[] | undefined>(undefined);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const { members } = useMembers();
  const chosen = SHOWN_ROLES.find((role) => role === params.get('role'));

  const load = () => {
    setFailure(null);
    api.roles().then(setSettings, (error: unknown) => setFailure(asFailure(error)));
  };
  useEffect(load, []);

  const holders = (role: Role) => (members ?? []).filter((member) => member.status !== 'invited' && member.roles.includes(role));
  const initials = initialsOf(me.person.fullName);

  if (chosen) {
    const setting = settings?.find((one) => one.role === chosen);
    return (
      <AppScreen title={t.roleNames[chosen]} back="/roles" initials={initials} canSeePeople>
        <CardList label={t.roleNames[chosen]}>
          {ALL_RIGHTS.map((right) => {
            const may = rightsOf([chosen]).includes(right);
            return (
              <CardRow
                key={right}
                title={t.rights[right]}
                end={
                  <span className={may ? 'text-paid-text' : 'text-muted-foreground'}>
                    {may ? <Check size={20} aria-label={t.roles.may} /> : <X size={20} aria-label={t.roles.mayNot} />}
                  </span>
                }
              />
            );
          })}
        </CardList>
        {chosen === 'cashier' && setting && <DiscountLimit setting={setting} isOwner={current.roles.includes('owner')} onSaved={load} />}
        <SectionTitle>{t.roles.attachedTo}</SectionTitle>
        {holders(chosen).length === 0 ? (
          <p className="type-body text-muted-foreground">{t.roles.nobody}</p>
        ) : (
          <CardList label={t.roles.attachedTo}>
            {holders(chosen).map((member) => (
              <CardRow key={member.id} title={member.fullName ?? member.contact} onClick={() => void navigate(`/people?person=${encodeURIComponent(member.id)}`)} />
            ))}
          </CardList>
        )}
        <p className="type-small text-muted-foreground">{t.roles.readyMade}</p>
      </AppScreen>
    );
  }

  return (
    <AppScreen title={t.roles.title} back="/people" initials={initials} canSeePeople>
      <p className="type-body text-muted-foreground">{t.roles.intro}</p>
      {failure && (
        <>
          <ErrorNotice failure={failure} />
          <Button variant="secondary" onClick={load}>
            {t.common.tryAgain}
          </Button>
        </>
      )}
      <CardList label={t.roles.title}>
        {SHOWN_ROLES.map((role) => (
          <CardRow
            key={role}
            title={t.roleNames[role]}
            detail={t.roleSummaries[role]}
            end={members ? <span className="type-amount-row text-foreground">{holders(role).length}</span> : undefined}
            onClick={() => void navigate(`/roles?role=${role}`)}
          />
        ))}
      </CardList>
      <p className="type-small text-muted-foreground">{t.roles.lastOwner}</p>
    </AppScreen>
  );
}

/** "Give discounts up to 5%" on 8.9, as a number the owner can change. */
function DiscountLimit({ setting, isOwner, onSaved }: { setting: RoleSetting; isOwner: boolean; onSaved: () => void }) {
  const { t } = useText();
  const [value, setValue] = useState(setting.discountLimitPercent === null ? '' : String(setting.discountLimitPercent));
  const { busy, failure, run } = useAction();
  const number = value.trim() === '' ? null : Number(value);
  const wrong = number !== null && (!Number.isInteger(number) || number < 0 || number > 100);

  return (
    <form
      noValidate
      className="flex flex-col gap-12"
      onSubmit={(event) => {
        event.preventDefault();
        if (wrong || busy || !isOwner) return;
        void run(async () => {
          await api.changeRole({ role: 'cashier', discountLimitPercent: number });
          say(t.roles.savedToast);
          onSaved();
        });
      }}
    >
      <SectionTitle>{t.roles.discountTitle}</SectionTitle>
      <ErrorNotice failure={failure} />
      <TextField
        label={t.roles.discountLabel}
        inputMode="numeric"
        value={value}
        placeholder={t.roles.noLimit}
        disabled={!isOwner}
        onChange={(event) => setValue(event.target.value.replace(/[^\d]/g, ''))}
        hint={isOwner ? t.roles.discountHint : t.roles.ownerOnly}
        error={wrong ? t.roles.discountWrong : undefined}
      />
      {isOwner && (
        <Button type="submit" variant="secondary" disabled={busy} className="self-start">
          {t.roles.save}
        </Button>
      )}
    </form>
  );
}
