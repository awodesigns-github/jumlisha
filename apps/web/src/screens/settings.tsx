import type { CurrentBusiness, Me } from '@jumlisha/shared';
import { Lock } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../ui/button';
import { Sheet } from '../ui/dialog';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, SectionTitle } from '../ui/screen';
import { useText } from '../ui/text';
import { say } from '../ui/toast';
import { api } from './api';
import { SignedIn } from './home';
import { ErrorNotice, useAction } from './parts';
import { shellOf } from './product-parts';

/**
 * C3: /settings, screens 1.36 to 1.38 and 1.43. The person's own settings, for every role.
 * It holds signing out everywhere; "How it looks" (10.1) is on /more/look, reached from More.
 */
export function SettingsScreen() {
  return <SignedIn>{(me, current) => <Settings me={me} current={current} />}</SignedIn>;
}

function Settings({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const [asking, setAsking] = useState(false);
  const { busy, failure, setFailure, run } = useAction();

  const close = () => {
    setAsking(false);
    setFailure(null);
  };
  const endOthers = () =>
    void run(async () => {
      // The server ends every other session; this one stays.
      await api.endOtherSessions();
      setAsking(false);
      say(t.settings.endedToast);
    });

  return (
    <AppScreen title={t.settings.title} back="/more" {...shellOf(me, current)}>
      <div className="flex w-full flex-col gap-16 lg:max-w-[480px]">
        <SectionTitle>{t.settings.signIn}</SectionTitle>
        <CardList>
          <CardRow title={me.person.fullName} detail={me.person.email} />
        </CardList>
        <Button variant="secondary" className="w-full lg:w-auto lg:self-start" onClick={() => setAsking(true)}>
          {t.settings.everywhere}
        </Button>
        <p className="type-small text-muted-foreground">{t.settings.everywhereNote}</p>
      </div>
      <Sheet
        open={asking}
        onOpenChange={(open) => (open ? setAsking(true) : close())}
        title={t.settings.askTitle}
        intro={t.settings.askIntro}
        actions={
          <>
            <Button variant="danger" wide disabled={busy} onClick={endOthers}>
              {t.settings.everywhere}
            </Button>
            <Button variant="secondary" wide onClick={close}>
              {t.settings.keep}
            </Button>
          </>
        }
      >
        <ErrorNotice failure={failure} />
        <Notice tone="attention" title={t.settings.lostTitle} detail={t.settings.lostDetail} icon={<Lock size={24} aria-hidden />} />
        <p className="type-small text-muted-foreground">{t.settings.offlineNote}</p>
      </Sheet>
    </AppScreen>
  );
}
