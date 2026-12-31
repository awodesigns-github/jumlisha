import { Outlet, createBrowserRouter, RouterProvider } from 'react-router';
import { TextProvider } from '../ui/text';
import { Toaster } from '../ui/toast';
import { BarcodeScreen } from './barcode';
import { CategoriesScreen } from './categories';
import { CloseScreen, StrandedCloseScreen } from './close';
import { CountScreen } from './count';
import { DeliveryScreen } from './delivery';
import { ForgotScreen } from './forgot';
import { HomeScreen } from './home';
import { ImportScreen } from './import';
import { InviteScreen } from './invite';
import { LockedScreen } from './locked';
import { BusinessScreen, DevicesScreen, DownloadScreen, LookScreen, MoreScreen } from './more';
import { PricesScreen, SwitchScreen } from './onboarding';
import { PeopleScreen } from './people';
import { PayScreen } from './pay';
import { NewProductScreen } from './product-new';
import { ProductScreen, ProductsScreen } from './products';
import { RegisterScreen, SetupScreen } from './register';
import { ReturnsScreen } from './returns';
import { RolesScreen } from './roles';
import { SellScreen } from './sell';
import { SessionProvider } from './session';
import { SettingsScreen } from './settings';
import { ShelfCheckScreen } from './shelf-check';
import { SignInScreen } from './sign-in';
import { StockScreen } from './stock';
import { SaleDetailScreen, SalesScreen, TodayScreen } from './today';
import { UpdatePrompt } from './update';

function Root() {
  return (
    <SessionProvider>
      <Outlet />
      <Toaster />
      <UpdatePrompt />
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
        { path: '/stock', element: <StockScreen /> },
        { path: '/deliveries/new', element: <DeliveryScreen /> },
        { path: '/counts/:id', element: <CountScreen /> },
        { path: '/import', element: <ImportScreen /> },
        { path: '/shelf-check', element: <ShelfCheckScreen /> },
        { path: '/shelf-check/prices', element: <PricesScreen /> },
        { path: '/switch', element: <SwitchScreen /> },
        { path: '/returns/new', element: <ReturnsScreen /> },
        { path: '/shift/close', element: <CloseScreen /> },
        { path: '/today/till/:shiftId', element: <StrandedCloseScreen /> },
        { path: '/today', element: <TodayScreen /> },
        { path: '/sales', element: <SalesScreen /> },
        { path: '/sales/:id', element: <SaleDetailScreen /> },
        { path: '/more', element: <MoreScreen /> },
        { path: '/more/business', element: <BusinessScreen /> },
        { path: '/more/devices', element: <DevicesScreen /> },
        { path: '/more/download', element: <DownloadScreen /> },
        { path: '/more/look', element: <LookScreen /> },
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
