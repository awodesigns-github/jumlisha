import type { CurrentBusiness, Me } from '@jumlisha/shared';
import { useNavigate } from 'react-router';
import { Button } from '../ui/button';
import { AppScreen, initialsOf } from '../ui/screen';
import { useText } from '../ui/text';

/** "Not allowed" from rules.md: what a role never uses is hidden; reached by address, say who can help. */
export function NotAllowed({ me }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const navigate = useNavigate();
  return (
    <AppScreen
      title={t.notAllowed.title}
      back="/"
      initials={initialsOf(me.person.fullName)}
      canSeePeople={false}
      actions={
        <Button variant="primary" onClick={() => void navigate('/')}>
          {t.notAllowed.goHome}
        </Button>
      }
    >
      <p className="type-body text-muted-foreground">{t.notAllowed.detail}</p>
    </AppScreen>
  );
}
