import { createContext, useContext } from 'react';

/**
 * Whether the email sign-in is a platform admin. It only decides if the Admin link shows;
 * the API checks every console request itself.
 */
export const PlatformAdminContext = createContext(false);
export const useIsPlatformAdmin = () => useContext(PlatformAdminContext);
