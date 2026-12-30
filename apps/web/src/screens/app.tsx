import { Outlet, createBrowserRouter, RouterProvider } from 'react-router';
import { TextProvider } from '../ui/text';
import { Toaster } from '../ui/toast';
import { HomeScreen } from './home';
import { InviteScreen } from './invite';
import { LockedScreen } from './locked';
import { PeopleScreen } from './people';
import { RegisterScreen, SetupScreen } from './register';
import { RolesScreen } from './roles';
import { SessionProvider } from './session';
import { SignInScreen } from './sign-in';

function Root() {
  return (
    <SessionProvider>
      <Outlet />
      <Toaster />
    </SessionProvider>
  );
}

/** The phase 1 addresses from docs/flows.md, and a simple start screen. */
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
        { path: '/invite/:token', element: <InviteScreen /> },
        { path: '/people', element: <PeopleScreen /> },
        { path: '/roles', element: <RolesScreen /> },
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
