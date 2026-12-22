import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { MockBackend, type MockBackendOptions } from '../services/mock/MockBackend';
import { createMockMedia } from '../services/media/mockMedia';
import { ServicesProvider } from '../services';

export const FRIDAY = { token: 'fq8Zr2LkP0xa', password: 'friday', roomId: 'room_friday' };
export const QUICK_CALL_TOKEN = 'Qc4nB8yUe1Ko';

/** Renders the app's routes at `path` against a fresh mock backend and fake devices. */
export function renderAt(path: string, routes: ReactElement, options: MockBackendOptions = {}) {
  const backend = new MockBackend({ origin: 'http://host.test', ...options });
  const user = userEvent.setup();
  const utils = render(
    <ServicesProvider services={{ backend: backend.services, media: createMockMedia() }}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>{routes}</Routes>
      </MemoryRouter>
    </ServicesProvider>,
  );
  return { backend, user, ...utils };
}

export { Route };
