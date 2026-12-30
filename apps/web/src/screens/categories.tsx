import type { Category, CurrentBusiness, Me, Product } from '@jumlisha/shared';
import { CircleCheck, Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Virtuoso } from 'react-virtuoso';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Sheet, useWide } from '../ui/dialog';
import { TextField } from '../ui/field';
import { Notice } from '../ui/notice';
import { AppScreen, CardList, CardRow, PanelBody, RowAction, RowArrow, SectionTitle } from '../ui/screen';
import { fill, useText } from '../ui/text';
import type { Text } from '../ui/text/en';
import { say } from '../ui/toast';
import { api } from './api';
import { SignedIn } from './home';
import { NotAllowed } from './not-allowed';
import { ErrorNotice, useAction } from './parts';
import { mayArrangeCategories, newId, panelFrame, phoneFrame, priceText, shellOf, type Frame, type Shell } from './product-parts';
import { useCategories, useProducts } from './products-data';

export function countText(t: Text, count: number): string {
  if (count === 0) return t.categories.countNone;
  return count === 1 ? t.categories.countOne : fill(t.categories.count, { count });
}

/** Screen 7.24: choose the category of one product. */
export function CategoryPicker({ frame, value, onUse, onBack, mayAdd }: { frame: Frame; value: string | undefined; onUse: (category: Category) => void; onBack: () => void; mayAdd: boolean }) {
  const { t } = useText();
  const { categories, failure, load } = useCategories();
  const [chosen, setChosen] = useState(value);
  const [adding, setAdding] = useState(false);
  const picked = categories?.find((category) => category.id === chosen) ?? categories?.find((category) => category.isDefault);
  return (
    <>
      {frame({
        title: t.categories.chooseTitle,
        onBack,
        body: (
          <>
            <ErrorNotice failure={categories ? null : failure} />
            {categories && (
              <CardList label={t.categories.chooseTitle}>
                {categories.map((category) => (
                  <CardRow
                    key={category.id}
                    title={category.name}
                    detail={category.isDefault ? t.categories.otherDetail : countText(t, category.productCount)}
                    end={category.id === picked?.id ? <RowAction>{t.common.chosen}</RowAction> : undefined}
                    onClick={() => setChosen(category.id)}
                  />
                ))}
              </CardList>
            )}
            {mayAdd && (
              <Button variant="secondary" wide onClick={() => setAdding(true)}>
                {t.categories.new}
              </Button>
            )}
          </>
        ),
        actions: picked && (
          <Button variant="primary" wide onClick={() => onUse(picked)}>
            {fill(t.categories.use, { name: picked.name })}
          </Button>
        ),
      })}
      <NewCategorySheet
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(category) => {
          setChosen(category.id);
          void load();
        }}
      />
    </>
  );
}

/** A name, then save. Used inside the category picker. */
function NewCategorySheet({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (category: Category) => void }) {
  const { t } = useText();
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const save = () => {
    setTried(true);
    if (!name.trim() || busy) return;
    void run(async () => {
      const category = await api.addCategory({ id: newId(), name: name.trim() });
      say(fill(t.categories.addedToast, { name: category.name }));
      setName('');
      setTried(false);
      onAdded(category);
      onClose();
    });
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t.categories.new}
      intro={t.categories.becomesTab}
      actions={
        <>
          <Button variant="primary" wide disabled={busy} onClick={save}>
            {t.categories.saveNew}
          </Button>
          <Button variant="quiet" wide onClick={onClose}>
            {t.common.cancel}
          </Button>
        </>
      }
    >
      <ErrorNotice failure={failure} />
      <TextField label={t.categories.name} value={name} onChange={(event) => setName(event.target.value)} error={tried && !name.trim() ? t.fields.required : undefined} />
    </Sheet>
  );
}

/** E3: screens 7.25 to 7.29 on a phone, 7.38 and 7.39 on a laptop. */
export function CategoriesScreen() {
  return (
    <SignedIn>
      {(me, current) => (mayArrangeCategories(current.roles) ? <Categories me={me} current={current} /> : <NotAllowed me={me} current={current} />)}
    </SignedIn>
  );
}

type Sub = { kind: 'move'; category: Category } | { kind: 'delete'; category: Category } | null;

function Categories({ me, current }: { me: Me; current: CurrentBusiness }) {
  const { t } = useText();
  const wide = useWide();
  const shell = shellOf(me, current);
  const [params, setParams] = useSearchParams();
  const { categories, failure, load } = useCategories();
  const products = useProducts();
  const [sub, setSub] = useState<Sub>(null);
  const selectedId = params.get('category');
  const adding = params.get('new') === '1';
  const selected = categories?.find((category) => category.id === selectedId) ?? null;
  const choose = (id: string | null) => {
    setSub(null);
    setParams(id ? { category: id } : {});
  };
  const reload = async () => {
    await Promise.all([load(), products.load()]);
  };

  if (sub?.kind === 'move') {
    return <MoveProducts shell={shell} wide={wide} category={sub.category} products={products.products ?? []} categories={categories ?? []} onDone={() => void reload().then(() => setSub(null))} onBack={() => setSub(null)} />;
  }

  const frame = wide ? panelFrame : phoneFrame(shell);
  let detail = null;
  if (sub?.kind === 'delete') {
    detail = (
      <DeleteCategory
        frame={frame}
        category={sub.category}
        other={categories?.find((category) => category.isDefault)?.name ?? ''}
        onBack={() => setSub(null)}
        onDeleted={() => void reload().then(() => choose(null))}
      />
    );
  } else if (adding) {
    detail = (
      <NewCategory
        frame={frame}
        onBack={() => choose(null)}
        onSaved={(category, thenMove) => {
          void reload().then(() => {
            setParams({ category: category.id });
            if (thenMove) setSub({ kind: 'move', category });
          });
        }}
      />
    );
  } else if (selected && categories) {
    detail = (
      <OneCategory
        key={selected.id}
        frame={frame}
        category={selected}
        categories={categories}
        products={(products.products ?? []).filter((product) => product.categoryId === selected.id)}
        onBack={() => choose(null)}
        onChanged={() => void reload()}
        onMove={() => setSub({ kind: 'move', category: selected })}
        onDelete={() => setSub({ kind: 'delete', category: selected })}
      />
    );
  }

  if (detail && !wide) return detail;

  const sorted = categories?.filter((category) => !category.isDefault) ?? [];
  const fallback = categories?.find((category) => category.isDefault);
  const newButton = (
    <Button variant="primary" onClick={() => setParams({ new: '1' })} className="w-full lg:w-auto">
      {t.categories.new}
    </Button>
  );

  return (
    <AppScreen
      title={t.categories.title}
      back="/products"
      actions={newButton}
      panel={detail ?? <PanelBody title={t.categories.title}><p className="type-body text-muted-foreground">{t.categories.chooseOne}</p></PanelBody>}
      {...shell}
    >
      <p className="type-body text-muted-foreground">{t.categories.intro}</p>
      {failure && !categories && (
        <>
          <ErrorNotice failure={failure} />
          <Button variant="secondary" onClick={() => void load()}>
            {t.common.tryAgain}
          </Button>
        </>
      )}
      {categories && (
        <>
          <div className="flex flex-col gap-16 lg:hidden">
            {sorted.length > 0 && (
              <CardList label={t.categories.title}>
                {sorted.map((category) => (
                  <CardRow key={category.id} title={category.name} end={<CountEnd count={category.productCount} />} onClick={() => choose(category.id)} />
                ))}
              </CardList>
            )}
            {fallback && (
              <>
                <SectionTitle>{t.categories.notSortedTitle}</SectionTitle>
                <CardList>
                  <CardRow title={fallback.name} detail={t.categories.otherDetail} end={<CountEnd count={fallback.productCount} />} onClick={() => choose(fallback.id)} />
                </CardList>
              </>
            )}
          </div>
          <table className="shape hidden w-full overflow-hidden bg-card text-left lg:table">
            <thead>
              <tr className="type-small border-b-[1.5px] border-border-strong text-muted-foreground">
                <th className="px-12 py-12 font-normal">{t.categories.column}</th>
                <th className="px-12 py-12 text-right font-normal">{t.categories.columnProducts}</th>
                <th className="px-12 py-12 font-normal">{t.categories.columnNote}</th>
              </tr>
            </thead>
            <tbody>
              {[...sorted, ...(fallback ? [fallback] : [])].map((category) => {
                const on = category.id === selectedId;
                return (
                  <tr key={category.id} onClick={() => choose(category.id)} aria-selected={on} className={cn('h-row cursor-pointer border-t border-border', on ? 'bg-accent text-on-selected' : 'text-foreground')}>
                    <td className="type-strong px-12">
                      <button type="button" onClick={() => choose(category.id)} className="text-left">
                        {category.name}
                      </button>
                    </td>
                    <td className="type-body px-12 text-right">{category.productCount}</td>
                    <td className="type-body px-12">{category.isDefault ? t.categories.notSorted : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </AppScreen>
  );
}

function CountEnd({ count }: { count: number }) {
  return (
    <>
      <span className="type-amount-row shrink-0 text-foreground">{count}</span>
      <RowArrow />
    </>
  );
}

/** Screen 7.26. */
function NewCategory({ frame, onBack, onSaved }: { frame: Frame; onBack: () => void; onSaved: (category: Category, thenMove: boolean) => void }) {
  const { t } = useText();
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const save = (thenMove: boolean) => {
    setTried(true);
    if (!name.trim() || busy) return;
    void run(async () => {
      const category = await api.addCategory({ id: newId(), name: name.trim() });
      say(fill(t.categories.addedToast, { name: category.name }));
      onSaved(category, thenMove);
    });
  };
  const nameError = tried && !name.trim() ? t.fields.required : failure?.code === 'category_name_in_use' ? t.errors.category_name_in_use.detail : undefined;
  return frame({
    title: t.categories.new,
    onBack,
    body: (
      <form
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          save(false);
        }}
      >
        <ErrorNotice failure={failure} />
        <TextField label={t.categories.name} value={name} onChange={(event) => setName(event.target.value)} error={nameError} autoFocus />
        <Button variant="secondary" wide disabled={busy} onClick={() => save(true)}>
          {t.categories.chooseProducts}
        </Button>
        <p className="type-small text-muted-foreground">{t.categories.becomesTab}</p>
      </form>
    ),
    actions: (
      <Button variant="primary" wide disabled={busy} onClick={() => save(false)}>
        {t.categories.saveNew}
      </Button>
    ),
  });
}

/** Screen 7.28, and the side panel of 7.38. Rename, place on the selling screen, products in it. */
function OneCategory({
  frame,
  category,
  categories,
  products,
  onBack,
  onChanged,
  onMove,
  onDelete,
}: {
  frame: Frame;
  category: Category;
  categories: readonly Category[];
  products: Product[];
  onBack: () => void;
  onChanged: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const { t } = useText();
  const navigate = useNavigate();
  const [name, setName] = useState(category.name);
  const [tried, setTried] = useState(false);
  const { busy, failure, run } = useAction();
  const save = () => {
    setTried(true);
    if (!name.trim() || busy) return;
    void run(async () => {
      await api.changeCategory(category.id, { name: name.trim() });
      say(t.categories.savedToast);
      onChanged();
    });
  };
  // Places count among the shop's own categories; "Other" stays last, under "Not sorted yet".
  const sorted = categories.filter((other) => !other.isDefault);
  const index = sorted.findIndex((other) => other.id === category.id);
  const swap = (by: -1 | 1) => {
    const neighbour = sorted[index + by];
    if (!neighbour || busy) return;
    void run(async () => {
      await api.changeCategory(category.id, { position: neighbour.position });
      await api.changeCategory(neighbour.id, { position: category.position });
      onChanged();
    });
  };
  const nameError = tried && !name.trim() ? t.fields.required : failure?.code === 'category_name_in_use' ? t.errors.category_name_in_use.detail : undefined;

  return frame({
    title: category.name,
    intro: countText(t, category.productCount),
    onBack,
    body: (
      <form
        noValidate
        className="flex flex-col gap-16"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <ErrorNotice failure={failure} />
        <TextField label={t.categories.name} value={name} onChange={(event) => setName(event.target.value)} error={nameError} />
        {!category.isDefault && sorted.length > 1 && (
          <div className="flex gap-12">
            <Button variant="secondary" className="flex-1" disabled={busy || index <= 0} onClick={() => swap(-1)}>
              {t.categories.up}
            </Button>
            <Button variant="secondary" className="flex-1" disabled={busy || index >= sorted.length - 1} onClick={() => swap(1)}>
              {t.categories.down}
            </Button>
          </div>
        )}
        {products.length > 0 && (
          <CardList label={t.categories.columnProducts}>
            {products.map((product) => (
              <CardRow
                key={product.id}
                title={product.name}
                detail={product.variants.length > 1 ? fill(t.products.sizes, { count: product.variants.length }) : undefined}
                end={
                  <>
                    <span className="type-amount-row shrink-0 text-foreground">{priceText(product)}</span>
                    <RowArrow />
                  </>
                }
                onClick={() => void navigate(`/products/${product.id}`)}
              />
            ))}
          </CardList>
        )}
        {!category.isDefault && (
          <Button variant="secondary" wide onClick={onMove}>
            {t.categories.addProducts}
          </Button>
        )}
        {category.isDefault && <p className="type-small text-muted-foreground">{t.categories.otherCannot}</p>}
      </form>
    ),
    actions: (
      <>
        <Button variant="primary" wide disabled={busy || name.trim() === category.name} onClick={save}>
          {t.common.save}
        </Button>
        {!category.isDefault && (
          <Button variant="danger" wide onClick={onDelete}>
            {t.categories.delete}
          </Button>
        )}
      </>
    ),
  });
}

/** Screen 7.29. Says what happens to the products first. */
function DeleteCategory({ frame, category, other, onBack, onDeleted }: { frame: Frame; category: Category; other: string; onBack: () => void; onDeleted: () => void }) {
  const { t } = useText();
  const { busy, failure, run } = useAction();
  return frame({
    title: fill(t.categories.deleteTitle, { name: category.name }),
    onBack,
    body: (
      <>
        <ErrorNotice failure={failure} />
        <Notice tone="attention" title={fill(t.categories.deleteNotice, { count: countText(t, category.productCount), other })} detail={t.categories.deleteNoticeDetail} />
        <p className="type-small text-muted-foreground">{fill(t.categories.deleteNote, { other })}</p>
      </>
    ),
    actions: (
      <>
        <Button
          variant="danger"
          wide
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await api.deleteCategory(category.id);
              say(fill(t.categories.deletedToast, { name: category.name }));
              onDeleted();
            })
          }
        >
          {fill(t.categories.deleteConfirm, { name: category.name })}
        </Button>
        <Button variant="secondary" wide onClick={onBack}>
          {t.categories.keep}
        </Button>
      </>
    ),
  });
}

/** Screens 7.27 and 7.39: tap the products that belong in the category, then move them together. */
function MoveProducts({
  shell,
  wide,
  category,
  products,
  categories,
  onDone,
  onBack,
}: {
  shell: Shell;
  wide: boolean;
  category: Category;
  products: readonly Product[];
  categories: readonly Category[];
  onDone: () => void;
  onBack: () => void;
}) {
  const { t } = useText();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const { busy, failure, run } = useAction();
  const others = products.filter((product) => product.categoryId !== category.id);
  const nameOf = (id: string) => categories.find((one) => one.id === id)?.name ?? '';
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChosen(next);
  };
  const move = () =>
    void run(async () => {
      for (const id of chosen) await api.changeProduct(id, { categoryId: category.id });
      say(fill(t.categories.movedToast, { count: chosen.size, name: category.name }));
      onDone();
    });
  const buttons = (
    <>
      <Button variant="primary" wide disabled={busy || chosen.size === 0} onClick={move}>
        {fill(t.categories.move, { count: chosen.size, name: category.name })}
      </Button>
      <Button variant="quiet" wide disabled={chosen.size === 0} onClick={() => setChosen(new Set())}>
        {t.categories.clear}
      </Button>
    </>
  );
  const list = (
    <Virtuoso
      useWindowScroll
      data={others}
      computeItemKey={(_, product) => product.id}
      className="shape overflow-hidden bg-card"
      itemContent={(index, product) => {
        const on = chosen.has(product.id);
        return (
          <button
            type="button"
            role="checkbox"
            aria-checked={on}
            onClick={() => toggle(product.id)}
            className={cn('flex min-h-row w-full items-center gap-12 bg-card px-16 py-12 text-left active:bg-muted', index > 0 && 'border-t border-border')}
          >
            {on ? <CircleCheck size={24} aria-hidden className="shrink-0 text-foreground" /> : <Plus size={24} aria-hidden className="shrink-0 text-foreground" />}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="type-strong break-words text-foreground">{product.name}</span>
              <span className="type-small text-muted-foreground">{wide ? priceText(product) : nameOf(product.categoryId)}</span>
            </span>
          </button>
        );
      }}
    />
  );
  return (
    <AppScreen
      title={wide ? category.name : t.categories.moveTitle}
      back={onBack}
      actions={
        wide ? (
          <>
            <Button variant="secondary" onClick={onBack}>
              {t.common.cancel}
            </Button>
            <Button variant="secondary" disabled={others.length === 0} onClick={() => setChosen(new Set(others.map((product) => product.id)))}>
              {fill(t.categories.chooseAll, { count: others.length })}
            </Button>
          </>
        ) : (
          buttons
        )
      }
      panel={
        <PanelBody title={fill(t.categories.moveCount, { count: chosen.size })} intro={category.name} actions={buttons}>
          <ErrorNotice failure={failure} />
        </PanelBody>
      }
      {...shell}
    >
      <p className="type-body text-muted-foreground">{t.categories.moveIntro}</p>
      {!wide && <ErrorNotice failure={failure} />}
      {list}
    </AppScreen>
  );
}
