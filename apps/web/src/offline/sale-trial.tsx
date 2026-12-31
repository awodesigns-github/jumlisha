import { useEffect, useState } from 'react';
import { chooseProductCopy, productOnDevice } from './products-copy';
import { openMe } from './offline-sign-in';
import { addItem, addPayment, chooseSaleStore, counts, finishSale, openShift, openTill, saleSnapshot, saleStoreReady, startSale } from './sale-store';
import { totalsOf } from './sale-math';

/**
 * The offline trial of phase 0, on the real sale store: real sales, lines, payments and stock
 * movements. A bare page that tests drive; never part of the real app. It needs a session of a
 * manager or owner on this browser, and `?product=<id>` of a product with a price.
 * Same labels as the phase 0 page: a Sell button, Saved, Waiting and Refused, and data-last-number.
 */
export function SaleTrial() {
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState('');
  const [shown, setShown] = useState({ sales: 0, waiting: 0, aside: 0 });
  const productId = new URLSearchParams(location.search).get('product') ?? '';

  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    void (async () => {
      const { me } = await openMe();
      if (!me?.current) {
        setProblem('Not signed in');
        return;
      }
      chooseProductCopy(me.current.id);
      chooseSaleStore(me);
      await saleStoreReady();
      await openTill();
      if (!saleSnapshot().shift) await openShift(0);
      while (!productOnDevice(productId) && !closed) await new Promise((resolve) => setTimeout(resolve, 50));
      setReady(true);
      const again = async () => {
        const next = await counts();
        if (closed) return;
        setShown(next);
        timer = setTimeout(() => void again(), 100);
      };
      void again();
    })().catch((error: unknown) => setProblem(String(error)));
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [productId]);

  const sell = async () => {
    const product = productOnDevice(productId)!;
    startSale();
    const draft = addItem({ product, variant: product.variants[0]! });
    await addPayment('cash', totalsOf(draft).total);
    const { sale } = await finishSale();
    document.body.dataset.lastNumber = String(sale.number);
  };

  return (
    <main>
      {problem && <p role="alert">{problem}</p>}
      <button disabled={!ready} onClick={() => void sell()}>Sell</button>
      <p>Saved <output aria-label="Saved">{shown.sales}</output></p>
      <p>Waiting <output aria-label="Waiting">{shown.waiting}</output></p>
      <p>Refused <output aria-label="Refused">{shown.aside}</output></p>
    </main>
  );
}
