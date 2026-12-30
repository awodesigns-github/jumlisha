import { can, readBarcode, type CurrentBusiness, type Me, type Product } from '@jumlisha/shared';
import { CircleCheck, NotebookPen, Package, ScanBarcode, Settings, Smartphone } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Button } from '../ui/button';
import { Chips } from '../ui/chips';
import { useWide } from '../ui/dialog';
import { TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, RowArrow } from '../ui/screen';
import { fill, useText } from '../ui/text';
import { say } from '../ui/toast';
import { ApiFailure, api, asFailure } from './api';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, useAction } from './parts';
import { optionText, panelFrame, phoneFrame, priceText, shellOf, spacedCode, type Frame } from './product-parts';
import { findBarcode, keepProduct } from './products-data';
import { ScanProblem, closeCamera, showPreviewIn, startScan, type ScanProblemKind } from './scan';

type Step =
  | { name: 'ways' }
  | { name: 'camera' }
  | { name: 'scanner' }
  | { name: 'type'; typed?: string }
  | { name: 'problem'; kind: ScanProblemKind }
  | { name: 'found'; code: string }
  | { name: 'in_use'; code: string; productId?: string; productName: string };

interface CaptureProps {
  frame: Frame;
  /** The product the barcode is for, for "scanning this barcode adds Mango juice 1 L". */
  productName: string;
  /** The product being changed, if it is saved already. */
  productId?: string;
  /** Codes already given to something on this screen, before saving. */
  taken?: readonly { code: string; name: string }[];
  /** Saves the code. A refusal with barcode_in_use shows who has it. */
  onUse: (code: string) => Promise<unknown> | void;
  onBack: () => void;
  /** Shown above the ways, as "For which option?". */
  extra?: ReactNode;
}

/** E2: screens 7.9 to 7.15 on a phone, and the side panel of 7.31 to 7.33 on a laptop. */
export function BarcodeCapture({ frame, productName, productId, taken = [], onUse, onBack, extra }: CaptureProps) {
  const { t } = useText();
  const wide = useWide();
  const first: Step = wide ? { name: 'scanner' } : { name: 'ways' };
  const [step, setStep] = useState<Step>(first);
  const [checking, setChecking] = useState(false);
  const { busy, failure, run, setFailure } = useAction();

  useEffect(() => () => closeCamera(), []);

  /** Checks the code on this screen first, then with the server. */
  const check = async (raw: string, from: Step) => {
    const code = readBarcode(raw);
    if (!code) {
      setStep({ name: 'type', typed: raw });
      return;
    }
    const here = taken.find((item) => item.code === code);
    if (here) {
      setStep({ name: 'in_use', code, productName: here.name });
      return;
    }
    setChecking(true);
    setFailure(null);
    try {
      const found = await findBarcode(code);
      if (!found) {
        setStep({ name: 'found', code });
        return;
      }
      let name = t.barcode.someProduct;
      try {
        name = (await api.product(found.productId)).name;
      } catch {
        // The name is a help, not a need. The code is still refused.
      }
      setStep({ name: 'in_use', code, productId: found.productId === productId ? undefined : found.productId, productName: name });
    } catch (error) {
      setFailure(asFailure(error));
      setStep(from);
    } finally {
      setChecking(false);
    }
  };

  const use = (code: string) =>
    void run(async () => {
      try {
        await onUse(code);
      } catch (error) {
        if (error instanceof ApiFailure && error.code === 'barcode_in_use') {
          setStep({ name: 'in_use', code, productId: error.productId, productName: error.productName ?? t.barcode.someProduct });
          return;
        }
        throw error;
      }
    });

  const back = () => (step.name === first.name ? onBack() : setStep(first));
  const errors = <ErrorNotice failure={failure} />;

  if (step.name === 'camera') {
    return frame({
      title: t.barcode.scanTitle,
      onBack: back,
      body: (
        <>
          {errors}
          <CameraView onCode={(code) => void check(code, { name: 'camera' })} onProblem={(kind) => setStep({ name: 'problem', kind })} paused={checking} />
          <p className="type-body text-muted-foreground">{t.barcode.hold}</p>
        </>
      ),
      actions: (
        <Button variant="secondary" wide onClick={() => setStep({ name: 'type' })}>
          {t.barcode.typeInstead}
        </Button>
      ),
    });
  }

  if (step.name === 'problem') {
    const notice = problemText(t, step.kind);
    return frame({
      title: t.barcode.scanTitle,
      onBack: back,
      body: (
        <>
          <Notice tone="attention" title={notice.title} detail={notice.detail} />
          <p className="type-body text-muted-foreground">{t.barcode.another}</p>
          <CardList>
            <CardRow icon={<Smartphone size={24} aria-hidden />} title={t.barcode.scanner} detail={t.barcode.scannerOther} end={<RowArrow />} onClick={() => setStep({ name: 'scanner' })} />
            <CardRow icon={<NotebookPen size={24} aria-hidden />} title={t.barcode.type} detail={t.barcode.typeOther} end={<RowArrow />} onClick={() => setStep({ name: 'type' })} />
          </CardList>
        </>
      ),
    });
  }

  if (step.name === 'scanner') {
    return frame({
      title: wide ? t.barcode.title : t.barcode.scanner,
      intro: wide ? productName : undefined,
      onBack: back,
      body: (
        <>
          {extra}
          {errors}
          <Notice title={t.barcode.readyTitle} detail={t.barcode.readyDetail} icon={<ScanBarcode size={24} aria-hidden />} />
          <TypedCode label={t.barcode.orType} busy={checking} onCheck={(raw) => void check(raw, { name: 'scanner' })} autoFocus />
          {wide ? (
            <p className="type-small text-muted-foreground">{t.barcode.scannerNothing}</p>
          ) : (
            <>
              <p className="type-body text-muted-foreground">{t.barcode.nothing}</p>
              <CardList>
                <CardRow icon={<Settings size={24} aria-hidden />} title={t.barcode.connection} detail={t.barcode.connectionDetail} />
              </CardList>
            </>
          )}
        </>
      ),
      actions: (
        <Button variant="secondary" wide onClick={() => setStep({ name: 'camera' })}>
          {wide ? t.barcode.laptopCamera : t.barcode.cameraInstead}
        </Button>
      ),
    });
  }

  if (step.name === 'type') {
    return (
      <TypeStep
        frame={frame}
        typed={step.typed}
        busy={checking}
        errors={errors}
        onBack={back}
        onCheck={(raw) => void check(raw, { name: 'type', typed: raw })}
        onCamera={() => setStep({ name: 'camera' })}
      />
    );
  }

  if (step.name === 'found') {
    return frame({
      title: t.barcode.foundTitle,
      intro: wide ? productName : undefined,
      onBack: back,
      body: (
        <>
          {errors}
          <Notice tone="paid" title={spacedCode(step.code)} detail={t.barcode.free} icon={<CircleCheck size={24} aria-hidden />} />
          {!wide && <p className="type-card text-foreground">{productName}</p>}
          <p className="type-small text-muted-foreground">{fill(t.barcode.fromNow, { name: productName })}</p>
        </>
      ),
      actions: (
        <>
          <Button variant="primary" wide disabled={busy} onClick={() => use(step.code)}>
            {t.barcode.use}
          </Button>
          <Button variant="quiet" wide onClick={() => setStep(wide ? { name: 'scanner' } : { name: 'camera' })}>
            {t.barcode.scanAgain}
          </Button>
        </>
      ),
    });
  }

  if (step.name === 'in_use') {
    return <InUse frame={frame} step={step} onBack={back} onAnother={() => setStep(first)} />;
  }

  return frame({
    title: t.barcode.title,
    intro: t.barcode.how,
    onBack: back,
    body: (
      <>
        {extra}
        {errors}
        <CardList>
          <CardRow icon={<ScanBarcode size={24} aria-hidden />} title={t.barcode.camera} detail={t.barcode.cameraDetail} end={<RowArrow />} onClick={() => setStep({ name: 'camera' })} />
          <CardRow icon={<Smartphone size={24} aria-hidden />} title={t.barcode.scanner} detail={t.barcode.scannerDetail} end={<RowArrow />} onClick={() => setStep({ name: 'scanner' })} />
          <CardRow icon={<NotebookPen size={24} aria-hidden />} title={t.barcode.type} detail={t.barcode.typeDetail} end={<RowArrow />} onClick={() => setStep({ name: 'type' })} />
        </CardList>
      </>
    ),
  });
}

export function problemText(t: ReturnType<typeof useText>['t'], kind: ScanProblemKind): { title: string; detail: string } {
  if (kind === 'denied') return { title: t.barcode.cameraOffTitle, detail: t.barcode.cameraOffDetail };
  if (kind === 'no_camera') return { title: t.barcode.noCameraTitle, detail: t.barcode.noCameraDetail };
  if (kind === 'busy') return { title: t.barcode.busyTitle, detail: t.barcode.busyDetail };
  if (kind === 'insecure') return { title: t.barcode.insecureTitle, detail: t.barcode.noCameraDetail };
  return { title: t.barcode.failedTitle, detail: t.barcode.failedDetail };
}

/** Screen 7.10: the camera picture inside the corners. The camera opens only after Scan was tapped. */
export function CameraView({ onCode, onProblem, paused }: { onCode: (code: string) => void; onProblem: (kind: ScanProblemKind) => void; paused: boolean }) {
  const { t } = useText();
  const video = useRef<HTMLVideoElement>(null);
  const handlers = useRef({ onCode, onProblem });
  handlers.current = { onCode, onProblem };

  useEffect(() => {
    if (paused) return;
    showPreviewIn(video.current);
    let live = true;
    startScan()
      .then((code) => {
        if (live && code) handlers.current.onCode(code);
      })
      .catch((error: unknown) => {
        if (live) handlers.current.onProblem(error instanceof ScanProblem ? error.kind : 'failed');
      });
    return () => {
      live = false;
      showPreviewIn(null);
    };
  }, [paused]);

  const corner = 'absolute size-32 border-primary';
  return (
    <div className="shape relative aspect-square w-full overflow-hidden bg-panel lg:aspect-video">
      <video ref={video} muted playsInline aria-label={t.barcode.scanTitle} className="absolute inset-0 size-full object-cover" />
      <div aria-hidden className="absolute inset-x-24 top-1/2 h-1/3 -translate-y-1/2">
        <span className={`${corner} top-0 left-0 border-t-3 border-l-3`} />
        <span className={`${corner} top-0 right-0 border-t-3 border-r-3`} />
        <span className={`${corner} bottom-0 left-0 border-b-3 border-l-3`} />
        <span className={`${corner} right-0 bottom-0 border-r-3 border-b-3`} />
      </div>
    </div>
  );
}

/** The numbers field. Enter checks, so a scanner that types and presses Enter works here too. */
function TypedCode({ label, busy, onCheck, autoFocus }: { label: string; busy: boolean; onCheck: (raw: string) => void; autoFocus?: boolean }) {
  const [value, setValue] = useState('');
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim() && !busy) onCheck(value.replace(/\s/g, ''));
      }}
    >
      <TextField
        label={label}
        inputMode="numeric"
        autoComplete="off"
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
    </form>
  );
}

/** Screen 7.15. */
function TypeStep({ frame, typed, busy, errors, onBack, onCheck, onCamera }: { frame: Frame; typed?: string; busy: boolean; errors: ReactNode; onBack: () => void; onCheck: (raw: string) => void; onCamera: () => void }) {
  const { t } = useText();
  const [value, setValue] = useState(typed ?? '');
  const digits = (typed ?? '').replace(/\s/g, '');
  const error = typed === undefined ? undefined : /^(\d{8}|\d{12}|\d{13})$/.test(digits) ? t.barcode.typedWrong : t.barcode.typedLength;
  const submit = () => {
    if (value.trim() && !busy) onCheck(value.replace(/\s/g, ''));
  };
  return frame({
    title: t.barcode.type,
    onBack,
    body: (
      <>
        {errors}
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <TextField label={t.barcode.typedLabel} inputMode="numeric" autoComplete="off" autoFocus value={value} onChange={(event) => setValue(event.target.value)} error={error} />
        </form>
        <p className="type-small text-muted-foreground">{t.barcode.typedHint}</p>
      </>
    ),
    actions: (
      <>
        <Button variant="primary" wide disabled={busy || !value.trim()} onClick={submit}>
          {typed === undefined ? t.barcode.check : t.barcode.checkAgain}
        </Button>
        <Button variant="quiet" wide onClick={onCamera}>
          {t.barcode.cameraInstead}
        </Button>
      </>
    ),
  });
}

/** Screen 7.13. Names the product that has the code. */
function InUse({ frame, step, onBack, onAnother }: { frame: Frame; step: Extract<Step, { name: 'in_use' }>; onBack: () => void; onAnother: () => void }) {
  const { t } = useText();
  const navigate = useNavigate();
  const [other, setOther] = useState<Product | null>(null);
  useEffect(() => {
    if (!step.productId) return;
    let live = true;
    api
      .product(step.productId)
      .then((product) => live && setOther(product))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [step.productId]);
  const open = step.productId ? () => void navigate(`/products/${step.productId}`) : undefined;
  return frame({
    title: t.barcode.inUseTitle,
    onBack,
    body: (
      <>
        <Notice tone="problem" title={t.barcode.inUseNotice} detail={fill(t.barcode.inUseDetail, { code: spacedCode(step.code), name: step.productName })} />
        {open && (
          <CardList>
            <CardRow icon={<Package size={24} aria-hidden />} title={step.productName} detail={other ? priceText(other) : undefined} end={<RowArrow />} onClick={open} />
          </CardList>
        )}
        <p className="type-small text-muted-foreground">{t.barcode.inUseSame}</p>
      </>
    ),
    actions: (
      <>
        <Button variant="primary" wide onClick={onAnother}>
          {t.barcode.scanAnother}
        </Button>
        {open && (
          <Button variant="secondary" wide onClick={open}>
            {fill(t.barcode.openProduct, { name: step.productName })}
          </Button>
        )}
      </>
    ),
  });
}

/** E2 by address: /products/:id/barcode. For people who may add products, the onboarding helper too. */
export function BarcodeScreen() {
  return (
    <SignedIn>
      {(me, current) => (can(current.roles, 'add_products') ? <AddBarcode me={me} current={current} /> : <NotAllowed me={me} current={current} />)}
    </SignedIn>
  );
}

function AddBarcode({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const wide = useWide();
  const shell = shellOf(me, current);
  const [product, setProduct] = useState<Product | null>(null);
  const [variantId, setVariantId] = useState('');
  const { failure, run } = useAction();

  useEffect(() => {
    void run(async () => {
      const found = await api.product(id);
      setProduct(found);
      setVariantId(found.variants[0]?.id ?? '');
    });
    // Once for each product.
  }, [id]);

  const done = `/products/${id}`;
  if (!product) {
    return (
      <AppScreen title={t.barcode.title} back={done} {...shell}>
        <ErrorNotice failure={failure} />
      </AppScreen>
    );
  }

  const several = product.variants.length > 1;
  const variant = product.variants.find((one) => one.id === variantId);
  const name = several && variant ? `${product.name}, ${optionText(variant)}` : product.name;
  const extra = several ? (
    <Chips label={t.barcode.forWhich} options={product.variants.map((one) => ({ value: one.id, label: optionText(one) }))} value={variantId} onChange={setVariantId} />
  ) : undefined;

  const capture = (
    <BarcodeCapture
      frame={wide ? panelFrame : phoneFrame(shell)}
      productName={name}
      productId={product.id}
      extra={extra}
      onBack={() => void navigate(done)}
      onUse={async (code) => {
        const saved = await api.addBarcode(product.id, { code, variantId });
        keepProduct(saved);
        say(fill(t.barcode.addedToast, { name: product.name }));
        await navigate(done);
      }}
    />
  );
  if (!wide) return capture;
  return (
    <AppScreen title={product.name} back={done} panel={capture} {...shell}>
      <p className="type-body text-muted-foreground">{priceText(product)}</p>
      {product.variants.every((one) => one.barcodes.length === 0) && <p className="type-body text-muted-foreground">{t.product.noBarcode}</p>}
      <CardList label={t.product.barcodes}>
        {product.variants.flatMap((one) =>
          one.barcodes.map((barcode) => <CardRow key={barcode.code} title={spacedCode(barcode.code)} detail={several ? optionText(one) : undefined} />),
        )}
      </CardList>
    </AppScreen>
  );
}
