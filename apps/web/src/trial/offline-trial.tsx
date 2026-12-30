import { useEffect, useState } from 'react';
import { sendSale } from '../offline/send-sale';
import { TillStore } from '../offline/till-store';

/** A bare page for the offline trial. Tests drive it. It is never part of the real app. */
export function OfflineTrial() {
  const [store, setStore] = useState<TillStore>();
  const [counts, setCounts] = useState({ sale: 0, waiting: 0, refused: 0 });

  useEffect(() => {
    const till = new URLSearchParams(location.search).get('till') ?? '1';
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;
    void TillStore.open(till).then((opened) => {
      setStore(opened);
      const again = async () => {
        await opened.sendWaiting(sendSale);
        const [sale, waiting, refused] = await Promise.all([opened.count('sale'), opened.count('waiting'), opened.count('refused')]);
        if (closed) return;
        setCounts({ sale, waiting, refused });
        timer = setTimeout(() => void again(), 100);
      };
      void again();
    });
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, []);

  const sell = async () => {
    const sale = await store?.save(2500);
    if (sale) document.body.dataset.lastNumber = String(sale.number);
  };

  return (
    <main>
      <button disabled={!store} onClick={() => void sell()}>Sell</button>
      <p>Saved <output aria-label="Saved">{counts.sale}</output></p>
      <p>Waiting <output aria-label="Waiting">{counts.waiting}</output></p>
      <p>Refused <output aria-label="Refused">{counts.refused}</output></p>
    </main>
  );
}
