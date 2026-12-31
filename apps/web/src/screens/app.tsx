import { Outlet, createBrowserRouter, RouterProvider } from 'react-router';
import { TextProvider } from '../ui/text';
import { Toaster } from '../ui/toast';
import { BarcodeScreen } from './barcode';
import { CategoriesScreen } from './categories';
import { ForgotScreen } from './forgot';
import { HomeScreen } from './home';
import { InviteScreen } from './invite';
import { LockedScreen } from './locked';
import { PeopleScreen } from './people';
import { PayScreen } from './pay';
import { NewProductScreen } from './product-new';
import { ProductScreen, ProductsScreen } from './products';
import { RegisterScreen, SetupScreen } from './register';
import { RolesScreen } from './roles';
import { SellScreen } from './sell';
import { SessionProvider } from './session';
import { SettingsScreen } from './settings';
import { SignInScreen } from './sign-in';

function Root() {
  return (
    <SessionProvider>
      <Outlet />
      <Toaster />
    </SessionProvider>
  );
}

/** The addresses from docs/flows.md built so far, and a simple start screen. */
const router = createBrowserRouter(
  [
    {
      element: <Root />,
      children: [
        { path: '/', element: <HomeScreen /> },
        { path: '/register', element: <RegisterScreen /> },
        { path: '/setup', element: <SetupScreen /> },
        { path: '/sign-in', element: <SignInScreen /> },
        { path: '/locked', element: <LockedScreen /> },
        { path: '/forgot', element: <ForgotScreen /> },
        { path: '/settings', element: <SettingsScreen /> },
        { path: '/invite/:token', element: <InviteScreen /> },
        { path: '/people', element: <PeopleScreen /> },
        { path: '/roles', element: <RolesScreen /> },
        { path: '/products', element: <ProductsScreen /> },
        { path: '/products/new', element: <NewProductScreen /> },
        { path: '/products/:id', element: <ProductScreen /> },
        { path: '/products/:id/barcode', element: <BarcodeScreen /> },
        { path: '/categories', element: <CategoriesScreen /> },
        { path: '/sell', element: <SellScreen /> },
        { path: '/pay', element: <PayScreen /> },
        { path: '*', element: <HomeScreen /> },
      ],
    },
  ],
  { basename: import.meta.env.BASE_URL.replace(/\/$/, '') || '/' },
);

export function App() {
  return (
    <TextProvider>
      <RouterProvider router={router} />
    </TextProvider>
  );
}
