/**
 * A2: /import, screens 11.1 to 11.4. The file is read on the device (offline/import-file.ts); the
 * person matches the columns, sees the rows that need a look, and brings the list in (needs internet).
 * Rows with a problem wait in "Needs a look" and can be fixed one by one. Undo takes the whole list
 * out until the first real sale; the server refuses it after, and the screen says why.
 */
import { can, formatShillings, readBarcode, type CurrentBusiness, type ImportBatch, type ImportNew, type ImportProblem, type ImportResult, type ImportRow, type Me } from '@jumlisha/shared';
import { CircleCheck, Package, Plus, ScanBarcode, Smartphone, Users } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Button, TextButton } from '../ui/button';
import { Chips } from '../ui/chips';
import { cn } from '../ui/cn';
import { Sheet, useWide } from '../ui/dialog';
import { TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, PanelBody, RowAction, RowArrow, SectionTitle } from '../ui/screen';
import { clock, fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import {
  IMPORT_FIELDS, ImportFileError, buildImport, mappingReady, readImportFile,
  type ImportField, type ImportFile, type ImportFileProblem, type ImportMapping,
} from '../offline/import-file';
import { refreshProductCopy } from '../offline/products-copy';
import { api, asFailure, type ApiFailure } from './api';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, useAction } from './parts';
import { shellOf } from './product-parts';

export function ImportScreen() {
  return <SignedIn>{(me, current) => (can(current.roles, 'import_list') ? <Import me={me} current={current} /> : <NotAllowed me={me} current={current} />)}</SignedIn>;
}

type Step =
  | { name: 'start' }
  | { name: 'match'; file: ImportFile }
  | { name: 'check'; file: ImportFile; mapping: ImportMapping }
  | { name: 'done'; fileName: string; result: ImportResult };

/** The last answer for each list, so "Needs a look" can be opened again in this tab. */
const KEPT = 'jumlisha.import.';
function keep(fileName: string, result: ImportResult) {
  try {
    sessionStorage.setItem(KEPT + result.id, JSON.stringify({ fileName, result }));
  } catch {
    // Too big for the tab's storage: it is only kept on screen.
  }
}
function kept(id: string): { fileName: string; result: ImportResult } | null {
  try {
    const text = sessionStorage.getItem(KEPT + id);
    return text ? (JSON.parse(text) as { fileName: string; result: ImportResult }) : null;
  } catch {
    return null;
  }
}

function Import({ me, current }: { me: Me; current: CurrentBusiness }) {
  const shell = shellOf(me, current);
  const [step, setStep] = useState<Step>({ name: 'start' });
  if (step.name === 'match') return <Match shell={shell} file={step.file} onBack={() => setStep({ name: 'start' })} onNext={(mapping) => setStep({ name: 'check', file: step.file, mapping })} />;
  if (step.name === 'check') {
    return (
      <Check
        shell={shell}
        file={step.file}
        mapping={step.mapping}
        onBack={() => setStep({ name: 'match', file: step.file })}
        onDone={(result) => {
          keep(step.file.fileName, result);
          setStep({ name: 'done', fileName: step.file.fileName, result });
        }}
      />
    );
  }
  if (step.name === 'done') return <Done shell={shell} fileName={step.fileName} result={step.result} onChange={(result) => { keep(step.fileName, result); setStep({ ...step, result }); }} onUndone={() => setStep({ name: 'start' })} />;
  return <Start shell={shell} isOwner={can(current.roles, 'run_business')} onFile={(file) => setStep({ name: 'match', file })} onOpen={(fileName, result) => setStep({ name: 'done', fileName, result })} />;
}

type Shell = ReturnType<typeof shellOf>;

/** The panel on a laptop; under the main part on a phone. */
function Side({ wide, children }: { wide: boolean; children: ReactNode }) {
  return wide ? null : <div className="shape flex flex-col overflow-hidden bg-card">{children}</div>;
}

// ---- 11.1 ----

function Start({ shell, isOwner, onFile, onOpen }: { shell: Shell; isOwner: boolean; onFile: (file: ImportFile) => void; onOpen: (fileName: string, result: ImportResult) => void }) {
  const { t, language } = useText();
  const navigate = useNavigate();
  const wide = useWide();
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<ImportFileProblem | null>(null);
  const [batches, setBatches] = useState<ImportBatch[] | null>(null);
  const [undoing, setUndoing] = useState<ImportBatch | null>(null);
  const list = useAction();

  const load = () => void list.run(async () => setBatches(await api.imports()));
  useEffect(load, []);

  const choose = () => input.current?.click();
  const read = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    setProblem(null);
    try {
      onFile(await readImportFile(file));
    } catch (error) {
      setProblem(error instanceof ImportFileError ? error.problem : 'unreadable');
    } finally {
      setReading(false);
      if (input.current) input.current.value = '';
    }
  };

  const ask = (
    <PanelBody
      title={t.importList.askTitle}
      intro={t.importList.askIntro}
      actions={
        <Button variant="primary" wide disabled={reading} onClick={choose}>
          {t.importList.choose}
        </Button>
      }
    >
      <p className="type-body text-muted-foreground">{t.importList.askLead}</p>
      <CardList>
        <CardRow title={t.importList.askName} detail={t.importList.askNameDetail} />
        <CardRow title={t.importList.askBarcode} detail={t.importList.askBarcodeDetail} />
        <CardRow title={t.importList.askMore} detail={t.importList.askMoreDetail} />
      </CardList>
      <p className="type-small text-muted-foreground">{t.importList.askPrinted}</p>
    </PanelBody>
  );
  const shown = problem ? t.importList.fileProblems[problem] : null;

  return (
    <AppScreen title={t.importList.title} back="/stock" panel={ask} {...shell}>
      <p className="type-body text-muted-foreground">{t.importList.intro}</p>
      <input ref={input} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" tabIndex={-1} aria-hidden onChange={(event) => void read(event.target.files?.[0])} />
      {shown && <Notice tone="problem" title={shown.title} detail={shown.detail} />}
      {reading && <p className="type-body text-muted-foreground">{t.importList.reading}</p>}
      <CardList>
        <CardRow icon={<Package size={24} aria-hidden />} title={t.importList.file} detail={t.importList.fileDetail} end={<><RowAction>{t.importList.fastest}</RowAction><RowArrow /></>} onClick={reading ? undefined : choose} />
        <CardRow icon={<ScanBarcode size={24} aria-hidden />} title={t.importList.shelves} detail={t.importList.shelvesDetail} end={<RowArrow />} onClick={() => void navigate('/shelf-check')} />
        <CardRow icon={<Plus size={24} aria-hidden />} title={t.importList.oneByOne} detail={t.importList.oneByOneDetail} end={<RowArrow />} onClick={() => void navigate('/products/new')} />
      </CardList>
      {!wide && (
        <div className="flex flex-col gap-12">
          <SectionTitle>{t.importList.askTitle}</SectionTitle>
          <p className="type-body text-muted-foreground">{t.importList.askLead}</p>
          <CardList>
            <CardRow title={t.importList.askName} detail={t.importList.askNameDetail} />
            <CardRow title={t.importList.askBarcode} detail={t.importList.askBarcodeDetail} />
            <CardRow title={t.importList.askMore} detail={t.importList.askMoreDetail} />
          </CardList>
          <p className="type-small text-muted-foreground">{t.importList.askPrinted}</p>
        </div>
      )}
      {batches && batches.length > 0 && (
        <>
          <SectionTitle>{t.importList.earlier}</SectionTitle>
          <CardList label={t.importList.earlier}>
            {batches.map((batch) => {
              const again = kept(batch.id);
              return (
                <CardRow
                  key={batch.id}
                  title={batch.fileName}
                  detail={
                    batch.undoneAt
                      ? fill(t.importList.undone, { time: `${new Date(batch.undoneAt).toLocaleDateString(language === 'sw' ? 'sw-TZ' : 'en-GB')} ${clock(batch.undoneAt)}` })
                      : fill(t.importList.earlierDetail, { added: formatShillings(batch.added), waiting: formatShillings(batch.waiting), time: `${new Date(batch.createdAt).toLocaleDateString(language === 'sw' ? 'sw-TZ' : 'en-GB')} ${clock(batch.createdAt)}` })
                  }
                  end={
                    batch.undoneAt ? undefined : (
                      <TextButton className="shrink-0 self-center" onClick={() => setUndoing(batch)}>
                        {t.importList.undo}
                      </TextButton>
                    )
                  }
                  onClick={again && !batch.undoneAt ? () => onOpen(again.fileName, again.result) : undefined}
                />
              );
            })}
          </CardList>
        </>
      )}
      {list.failure && list.failure.code !== 'offline' && <ErrorNotice failure={list.failure} />}
      {isOwner && (
        <CardList>
          <li>
            <a href={api.exportAddress} download="products.csv" className="flex min-h-row w-full items-center gap-12 px-16 py-12 text-left active:bg-muted">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="type-strong text-foreground">{t.importList.download}</span>
                <span className="type-small text-muted-foreground">{t.importList.downloadDetail}</span>
              </span>
              <RowArrow />
            </a>
          </li>
        </CardList>
      )}
      {!wide && (
        <Button variant="primary" wide disabled={reading} onClick={choose}>
          {t.importList.choose}
        </Button>
      )}
      {undoing && (
        <UndoSheet
          batch={undoing}
          onClose={() => setUndoing(null)}
          onUndone={() => {
            setUndoing(null);
            load();
          }}
        />
      )}
    </AppScreen>
  );
}

function UndoSheet({ batch, onClose, onUndone }: { batch: { id: string; fileName: string }; onClose: () => void; onUndone: () => void }) {
  const { t } = useText();
  const { busy, failure, run } = useAction();
  const undo = () =>
    void run(async () => {
      await api.undoImport(batch.id);
      refreshProductCopy();
      say(fill(t.importList.undoneToast, { name: batch.fileName }));
      onUndone();
    });
  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={t.importList.undoTitle}
      intro={t.importList.undoIntro}
      actions={
        <>
          <Button variant="danger" wide disabled={busy || failure?.reason === 'real_sale' || failure?.reason === 'in_use' || failure?.reason === 'import_undone'} onClick={undo}>
            {t.importList.undoButton}
          </Button>
          <Button variant="quiet" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <p className="type-body text-foreground">{t.importList.undoDetail}</p>
    </Sheet>
  );
}

// ---- 11.2 ----

function headerOf(t: Text, file: ImportFile, column: number): string {
  return file.headers[column]?.trim() || fill(t.importList.noHeader, { n: column + 1 });
}

function fieldOf(mapping: ImportMapping, column: number): ImportField | null {
  return IMPORT_FIELDS.find((field) => mapping[field] === column) ?? null;
}

function Match({ shell, file, onBack, onNext }: { shell: Shell; file: ImportFile; onBack: () => void; onNext: (mapping: ImportMapping) => void }) {
  const { t } = useText();
  const wide = useWide();
  const [mapping, setMapping] = useState<ImportMapping>(file.guess);
  const [open, setOpen] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const ready = mappingReady(mapping);
  const columns = file.headers.map((_, column) => column);

  const set = (column: number, field: ImportField | null) => {
    const next: ImportMapping = {};
    for (const one of IMPORT_FIELDS) if (mapping[one] !== undefined && mapping[one] !== column && one !== field) next[one] = mapping[one];
    if (field) next[field] = column;
    setMapping(next);
  };

  const chooser = open !== null && (
    <ColumnChoice
      key={open}
      file={file}
      column={open}
      field={fieldOf(mapping, open)}
      onUse={(field) => {
        set(open, field);
        setOpen(null);
      }}
    />
  );
  const next = () => {
    setTried(true);
    if (ready) onNext(mapping);
  };
  const actions = (
    <>
      <Button variant="secondary" onClick={onBack}>
        {t.importList.back}
      </Button>
      <Button variant="primary" onClick={next}>
        {t.importList.checkList}
      </Button>
    </>
  );

  return (
    <AppScreen
      title={t.importList.matchTitle}
      back={onBack}
      actions={actions}
      panel={wide && chooser ? <PanelBody title={headerOf(t, file, open!)} intro={t.importList.firstRows}>{chooser}</PanelBody> : undefined}
      {...shell}
    >
      <p className="type-body text-muted-foreground">{fill(t.importList.matchIntro, { name: file.fileName, count: formatShillings(file.rows.length) })}</p>
      {tried && !ready && <Notice tone="problem" title={t.importList.needNamePrice} detail={t.importList.usedTwice} />}
      <div className="shape overflow-hidden bg-card">
        <div className="type-small grid grid-cols-2 gap-12 border-b-[1.5px] border-border-strong px-16 py-12 text-muted-foreground">
          <span>{t.importList.columnFile}</span>
          <span>{t.importList.columnHere}</span>
        </div>
        {columns.map((column) => {
          const field = fieldOf(mapping, column);
          const on = open === column;
          return (
            <button
              key={column}
              type="button"
              onClick={() => setOpen(column)}
              className={cn('grid min-h-row w-full grid-cols-2 items-center gap-12 border-t border-border px-16 py-12 text-left first-of-type:border-t-0', on && wide ? 'bg-accent text-on-selected' : 'text-foreground active:bg-muted')}
            >
              <span className="type-strong break-words">{headerOf(t, file, column)}</span>
              <span className={cn('type-body', !field && !(on && wide) && 'text-muted-foreground')}>{field ? t.importList.fields[field] : t.importList.skip}</span>
            </button>
          );
        })}
      </div>
      {!wide && (
        <Sheet open={open !== null} onOpenChange={(next) => !next && setOpen(null)} title={open !== null ? headerOf(t, file, open) : ''} intro={t.importList.firstRows} actions={null}>
          {chooser}
        </Sheet>
      )}
    </AppScreen>
  );
}

/** The first rows of one column, and what it is in Jumlisha. */
function ColumnChoice({ file, column, field, onUse }: { file: ImportFile; column: number; field: ImportField | null; onUse: (field: ImportField | null) => void }) {
  const { t } = useText();
  const [value, setValue] = useState<ImportField | 'skip'>(field ?? 'skip');
  const nameColumn = file.guess.name;
  const samples = file.rows.slice(0, 3);
  return (
    <div className="flex flex-col gap-16">
      <CardList>
        {samples.map((row, k) => (
          <CardRow
            key={k}
            title={nameColumn !== undefined && nameColumn !== column ? (row[nameColumn] ?? '') : (row[column] ?? '')}
            end={nameColumn !== undefined && nameColumn !== column ? <span className="type-amount-row shrink-0 text-foreground">{row[column] ?? ''}</span> : undefined}
          />
        ))}
      </CardList>
      <p className="type-card text-foreground">{t.importList.thisIs}</p>
      <Chips
        label={t.importList.thisIs}
        value={value}
        onChange={setValue}
        options={[...IMPORT_FIELDS.map((one) => ({ value: one as ImportField | 'skip', label: t.importList.fields[one] })), { value: 'skip', label: t.importList.skip }]}
      />
      <Button variant="primary" wide onClick={() => onUse(value === 'skip' ? null : value)}>
        {t.importList.thatsRight}
      </Button>
    </div>
  );
}

// ---- 11.3 ----

/** A first look on the device. The server checks again and decides; its answer fills "Needs a look". */
function problemsOf(rows: ImportRow[]): Map<number, ImportProblem> {
  const found = new Map<number, ImportProblem>();
  const codes = new Map<string, number[]>();
  for (const row of rows) {
    const price = row.price.replace(/tsh|\s|,/gi, '');
    if (!row.name.trim()) found.set(row.row, 'name_missing');
    else if (!price) found.set(row.row, 'price_missing');
    else if (!/^\d{1,12}(\.0+)?$/.test(price)) found.set(row.row, 'price_not_whole');
    else if (row.barcode && !readBarcode(row.barcode)) found.set(row.row, 'barcode_invalid');
    else if (row.stock && !/^-?\d{1,9}$/.test(row.stock.replace(/[\s,]/g, ''))) found.set(row.row, 'stock_not_whole');
    const code = row.barcode ? readBarcode(row.barcode) : null;
    if (code) codes.set(code, [...(codes.get(code) ?? []), row.row]);
  }
  for (const list of codes.values()) if (list.length > 1) for (const row of list) if (!found.has(row)) found.set(row, 'barcode_twice_in_file');
  return found;
}

const SHOWN_ROWS = 200;

function Check({ shell, file, mapping, onBack, onDone }: { shell: Shell; file: ImportFile; mapping: ImportMapping; onBack: () => void; onDone: (result: ImportResult) => void }) {
  const { t } = useText();
  const [body] = useState<ImportNew>(() => buildImport(file, mapping));
  const problems = useMemo(() => problemsOf(body.rows), [body]);
  const [filter, setFilter] = useState<ImportProblem | 'all'>('all');
  const { busy, failure, run } = useAction();
  const ready = body.rows.length - problems.size;
  const kinds = useMemo(() => {
    const counted = new Map<ImportProblem, number>();
    for (const one of problems.values()) counted.set(one, (counted.get(one) ?? 0) + 1);
    return [...counted.entries()];
  }, [problems]);
  const rows = body.rows.filter((row) => problems.has(row.row) && (filter === 'all' || problems.get(row.row) === filter)).slice(0, SHOWN_ROWS);

  const bring = () =>
    void run(async () => {
      const result = await api.importList(body);
      refreshProductCopy();
      onDone(result);
    });
  const actions = (
    <>
      <Button variant="secondary" onClick={onBack}>
        {t.importList.back}
      </Button>
      <Button variant="primary" disabled={busy || ready === 0} onClick={bring}>
        {fill(t.importList.bring, { count: formatShillings(ready) })}
      </Button>
    </>
  );
  return (
    <AppScreen title={t.importList.checkTitle} back={onBack} actions={actions} {...shell}>
      <p className="type-body text-muted-foreground">
        {problems.size ? fill(t.importList.checkIntro, { ready: formatShillings(ready), problems: formatShillings(problems.size) }) : fill(t.importList.checkIntroNone, { ready: formatShillings(ready) })}
      </p>
      {failure?.code === 'offline' ? <Notice tone="attention" title={t.errors.offline.title} detail={t.importList.needsInternet} /> : <ErrorNotice failure={failure} />}
      {busy && <p className="type-body text-muted-foreground">{t.importList.sending}</p>}
      {problems.size > 0 && (
        <>
          <Chips
            label={t.importList.needsLook}
            className="flex-nowrap overflow-x-auto"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all' as const, label: fill(t.importList.allProblems, { count: problems.size }) },
              ...kinds.map(([kind, count]) => ({ value: kind, label: fill(t.importList.problemCount, { problem: t.importList.problems[kind], count }) })),
            ]}
          />
          <RowTable t={t} rows={rows.map((row) => ({ values: row, problem: problems.get(row.row)! }))} />
        </>
      )}
      <p className="type-small text-muted-foreground">{t.importList.bringNote}</p>
    </AppScreen>
  );
}

function RowTable({ t, rows, onOpen }: { t: Text; rows: { values: ImportRow; problem: ImportProblem }[]; onOpen?: (row: number) => void }) {
  return (
    <div className="shape overflow-hidden bg-card">
      <div className="type-small hidden grid-cols-[1fr_120px_64px_1fr] gap-12 border-b-[1.5px] border-border-strong px-16 py-12 text-muted-foreground lg:grid">
        <span>{t.stock.columnItem}</span>
        <span className="text-right">{t.stock.columnPrice}</span>
        <span className="text-right">{t.importList.columnRow}</span>
        <span>{t.importList.columnWrong}</span>
      </div>
      {rows.map(({ values, problem }, k) => {
        const inside = (
          <>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="type-strong break-words text-foreground">{values.name || '–'}</span>
              <span className="type-small text-muted-foreground lg:hidden">{`${t.importList.columnRow} ${values.row}. ${t.importList.problems[problem]}`}</span>
            </span>
            <span className="type-amount-row shrink-0 text-right text-foreground">{values.price || '–'}</span>
            <span className="type-body hidden text-right text-foreground lg:block">{values.row}</span>
            <span className="type-body hidden text-foreground lg:block">{t.importList.problems[problem]}</span>
          </>
        );
        const style = cn('flex min-h-row w-full items-center gap-12 px-16 py-12 text-left lg:grid lg:grid-cols-[1fr_120px_64px_1fr]', k > 0 && 'border-t border-border');
        return onOpen ? (
          <button key={values.row} type="button" className={cn(style, 'active:bg-muted')} onClick={() => onOpen(values.row)}>
            {inside}
          </button>
        ) : (
          <div key={values.row} className={style}>
            {inside}
          </div>
        );
      })}
    </div>
  );
}

// ---- 11.4 ----

function Done({ shell, fileName, result, onChange, onUndone }: { shell: Shell; fileName: string; result: ImportResult; onChange: (result: ImportResult) => void; onUndone: () => void }) {
  const { t } = useText();
  const navigate = useNavigate();
  const wide = useWide();
  const [fixing, setFixing] = useState<number | null>(null);
  const [undoing, setUndoing] = useState(false);
  const waiting = result.waiting.find((one) => one.row === fixing);

  const undo = (
    <PanelBody
      title={t.importList.undoTitle}
      intro={t.importList.undoIntro}
      actions={
        <Button variant="danger" wide onClick={() => setUndoing(true)}>
          {t.importList.undoButton}
        </Button>
      }
    >
      <p className="type-body text-foreground">{t.importList.undoDetail}</p>
    </PanelBody>
  );

  return (
    <AppScreen
      title={t.importList.doneTitle}
      back={() => void navigate('/stock')}
      actions={
        <Button variant="primary" onClick={() => void navigate('/people?helper=1')}>
          {t.importList.inviteHelpers}
        </Button>
      }
      panel={undo}
      {...shell}
    >
      <Notice
        tone="paid"
        icon={<CircleCheck size={24} aria-hidden />}
        title={result.added === 1 ? t.importList.doneCountOne : fill(t.importList.doneCount, { count: formatShillings(result.added) })}
        detail={result.waiting.length ? fill(t.importList.doneWaiting, { count: formatShillings(result.waiting.length) }) : undefined}
      />
      <SectionTitle>{t.importList.nextTitle}</SectionTitle>
      <p className="type-body text-muted-foreground">{t.importList.nextDetail}</p>
      <CardList>
        <CardRow icon={<Users size={24} aria-hidden />} title={t.importList.inviteHelpers} detail={t.importList.inviteHelpersDetail} end={<RowArrow />} onClick={() => void navigate('/people?helper=1')} />
        <CardRow icon={<Smartphone size={24} aria-hidden />} title={t.importList.scanYourself} detail={t.importList.scanYourselfDetail} end={<RowArrow />} onClick={() => void navigate('/shelf-check')} />
      </CardList>
      <SectionTitle>{t.importList.needsLook}</SectionTitle>
      {result.waiting.length === 0 ? (
        <p className="type-body text-muted-foreground">{t.importList.needsLookEmpty}</p>
      ) : (
        <RowTable t={t} rows={result.waiting.slice(0, SHOWN_ROWS).map((one) => ({ values: one.values, problem: one.problem }))} onOpen={setFixing} />
      )}
      <Side wide={wide}>{undo}</Side>
      {waiting && <FixSheet key={waiting.row} batchId={result.id} waiting={waiting} onClose={() => setFixing(null)} onChange={onChange} />}
      {undoing && (
        <UndoSheet
          batch={{ id: result.id, fileName }}
          onClose={() => setUndoing(false)}
          onUndone={() => {
            setUndoing(false);
            onUndone();
          }}
        />
      )}
    </AppScreen>
  );
}

/** Fix one waiting row and bring it in. The server answers with the whole list again. */
function FixSheet({ batchId, waiting, onClose, onChange }: { batchId: string; waiting: ImportResult['waiting'][number]; onClose: () => void; onChange: (result: ImportResult) => void }) {
  const { t } = useText();
  const [values, setValues] = useState<ImportRow>(waiting.values);
  const [still, setStill] = useState<ImportProblem | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (field: keyof Omit<ImportRow, 'row'>, value: string) => setValues((before) => ({ ...before, [field]: value }));

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const body: ImportRow = { row: waiting.row, name: values.name.trim(), price: values.price.trim() };
      for (const field of ['cost', 'barcode', 'category', 'stock'] as const) if (values[field]?.trim()) body[field] = values[field]!.trim();
      const next = await api.fixImportRow(batchId, waiting.row, body);
      refreshProductCopy();
      onChange(next);
      const left = next.waiting.find((one) => one.row === waiting.row);
      if (left) setStill(left.problem);
      else {
        say(fill(t.importList.fixedToast, { row: waiting.row }));
        onClose();
      }
    } catch (error) {
      setFailure(asFailure(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={fill(t.importList.fixTitle, { row: waiting.row })}
      intro={fill(t.importList.fixIntro, { problem: t.importList.problems[waiting.problem] })}
      actions={
        <>
          <Button variant="primary" wide type="submit" form="fix-row" disabled={busy}>
            {t.importList.fix}
          </Button>
          <Button variant="quiet" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <form
        id="fix-row"
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ErrorNotice failure={failure} />
        {still && <Notice tone="problem" title={fill(t.importList.stillWrong, { problem: t.importList.problems[still] })} />}
        <TextField label={t.importList.fields.name} value={values.name} onChange={(event) => set('name', event.target.value)} />
        <TextField label={t.importList.fields.price} inputMode="numeric" value={values.price} onChange={(event) => set('price', event.target.value)} />
        <TextField label={t.importList.fields.barcode} inputMode="numeric" value={values.barcode ?? ''} onChange={(event) => set('barcode', event.target.value)} />
        <TextField label={t.importList.fields.cost} inputMode="numeric" value={values.cost ?? ''} onChange={(event) => set('cost', event.target.value)} />
        <TextField label={t.importList.fields.category} value={values.category ?? ''} onChange={(event) => set('category', event.target.value)} />
        <TextField label={t.importList.fields.stock} inputMode="numeric" value={values.stock ?? ''} onChange={(event) => set('stock', event.target.value)} />
      </form>
    </Sheet>
  );
}
