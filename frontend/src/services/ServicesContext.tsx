import { createContext, useContext, type ReactNode } from 'react';
import type { MeetingServices } from './MeetingServices';
import type { MediaService } from './media/MediaService';

export interface AppServices {
  backend: MeetingServices;
  media: MediaService;
}

const ServicesContext = createContext<AppServices | null>(null);

export function ServicesProvider({ services, children }: { services: AppServices; children: ReactNode }) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

/** The services the app talks to. Components use this instead of calling the network. */
export function useServices(): AppServices {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useServices() must be used inside <ServicesProvider>.');
  return services;
}
