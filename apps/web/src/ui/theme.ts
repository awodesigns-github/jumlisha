/**
 * Light or dark. Follows the device until "How it looks" (phase 2) lets a person choose;
 * a choice kept under jumlisha.theme wins.
 */
export function followTheme(): void {
  const query = matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    const kept = localStorage.getItem('jumlisha.theme');
    const dark = kept ? kept === 'dark' : query.matches;
    document.documentElement.classList.toggle('dark', dark);
  };
  apply();
  query.addEventListener('change', apply);
}
